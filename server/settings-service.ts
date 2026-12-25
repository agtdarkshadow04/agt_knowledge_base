import { EDITABLE_SETTINGS, isSettingKey, validSetting, type SettingKey, type SettingValues } from './config.js';
import {
  lockedSettingKeys,
  settingStates,
  settingValues,
  type AppContext,
  type SettingState,
} from './context.js';
import type { ArticleVisibility } from './domain.js';
import { withTransaction } from './db.js';
import { HttpError } from './http.js';
import { readStoredSettings, writeSettings } from './repository/settings.js';
import { capRememberedSessions, deleteIamMemberSessions, endRememberedSessions, type Sql } from './repository/sessions.js';
import { iamStatus, type IamStatus } from './iam.js';

/** The settings the public UI needs, from `GET /api/settings/public` (CFG-10). */
export interface PublicSettings {
  site: { title: string; subtitle: string; supportUrl: string };
  articles: { defaultVisibility: ArticleVisibility };
  access: { allowPublicBrowsing: boolean };
  /**
   * `signIn`: members can sign in with their AGT account (on and configured);
   * `url`: `iam.baseUrl` while `signIn` is true, for the links to AGT IAM (IAM-1, IAM-10).
   */
  iam: { signIn: boolean; url?: string };
  /** `maxImageBytes`: the largest image a member may upload into an article (#74). */
  uploads: { maxImageBytes: number; membersManage: boolean };
  /** Remember me (MEM-11): whether the sign-in page offers Keep me signed in on this device, and for how many days. */
  rememberMe: { enabled: boolean; days: number };
}

/** `GET`/`PUT /api/admin/settings`: `states` (CFG-7) and the AGT sign-in status. */
export interface AdminSettingsView {
  states: SettingState[];
  /** Whether AGT IAM sign-in is on, and what it is missing. */
  iam: IamStatus;
}

/** `PUT /api/admin/settings` (CFG-8). */
export interface SettingsWrite {
  values: Record<string, unknown>;
}

function toView(states: SettingState[], iam: IamStatus): AdminSettingsView {
  return { states, iam };
}

/**
 * MEM-11's turning-down rules for the effective Remember me values, when they change (or at startup, without
 * `before`): once it is off, no session stays remembered (local ones end within `session.ttlHours`, AGT ones end);
 * once the days are lower, no remembered session lasts longer than the new number of days from now.
 */
async function applyRememberMeLimits(sql: Sql, ttlHours: number, values: SettingValues, before?: SettingValues) {
  if (!values['session.rememberMe']) {
    if (!before || before['session.rememberMe']) await endRememberedSessions(sql, ttlHours);
  } else if (!before || values['session.rememberMeDays'] < before['session.rememberMeDays']) {
    await capRememberedSessions(sql, values['session.rememberMeDays']);
  }
}

export class SettingsService {
  constructor(private readonly context: Pick<AppContext, 'config' | 'db' | 'iamApiKey'>) {}

  async states(): Promise<SettingState[]> {
    return settingStates(this.context.config, await readStoredSettings(await this.context.db.pool()));
  }

  /** The effective value of every setting, by key. */
  async values(): Promise<SettingValues> {
    return settingValues(this.context.config, await readStoredSettings(await this.context.db.pool()));
  }

  /** At startup (MEM-11): applies the turning-down rules for the effective values, which covers config.yaml. */
  async applySessionLimits() {
    await applyRememberMeLimits(await this.context.db.pool(), this.context.config.session.ttlHours, await this.values());
  }

  async getAdminView(): Promise<AdminSettingsView> {
    const states = await this.states();
    return toView(states, this.iam(states));
  }

  private iam(states: SettingState[]) {
    return iamStatus(this.context, { 'iam.enabled': states.find((state) => state.key === 'iam.enabled')!.value as boolean });
  }

  async getPublic(): Promise<PublicSettings> {
    const values = await this.values();
    const signIn = iamStatus(this.context, values).available;
    return {
      site: { title: values['site.title'], subtitle: values['site.subtitle'], supportUrl: values['site.supportUrl'] },
      articles: { defaultVisibility: values['articles.defaultVisibility'] },
      access: { allowPublicBrowsing: values['access.allowPublicBrowsing'] },
      iam: signIn ? { signIn, url: this.context.config.iam.baseUrl! } : { signIn },
      uploads: { maxImageBytes: values['uploads.maxImageBytes'], membersManage: values['uploads.membersManage'] },
      rememberMe: { enabled: values['session.rememberMe'], days: values['session.rememberMeDays'] },
    };
  }

  /**
   * Applies `{ values: { key: value | null } }` (CFG-8): `null` resets a key to
   * its default. The whole request is refused when any key is unknown
   * (`400 unknown_setting`), set in config.yaml (`409 defined_in_config`) or
   * not allowed by its schema (`400 invalid_setting`).
   */
  async update(input: SettingsWrite): Promise<AdminSettingsView> {
    return (await this.updateWithChanges(input)).view;
  }

  /** `update()`, also returning each changed key's old and new effective value, for the audit log (LOG-14). */
  async updateWithChanges(input: SettingsWrite): Promise<{ view: AdminSettingsView; changes: Record<string, { old: unknown; new: unknown }> }> {
    const { values } = input;
    const keys = Object.keys(values);

    const unknown = keys.find((key) => !isSettingKey(key));
    if (unknown !== undefined) {
      throw new HttpError(400, 'unknown_setting', `${unknown} is not a dashboard setting.`, { params: { key: unknown } });
    }
    const locked = new Set<string>(lockedSettingKeys(this.context.config));
    const lockedKey = keys.find((key) => locked.has(key));
    if (lockedKey !== undefined) {
      throw new HttpError(409, 'defined_in_config', `${lockedKey} is defined in the configuration file and cannot be changed from the dashboard.`, {
        params: { key: lockedKey },
      });
    }
    const invalid = (keys as SettingKey[]).find((key) => values[key] !== null && !validSetting(key, values[key]));
    if (invalid !== undefined) {
      throw new HttpError(400, 'invalid_setting', `${invalid}: ${EDITABLE_SETTINGS[invalid].description}`, { params: { key: invalid } });
    }

    const { before, stored } = await withTransaction(await this.context.db.pool(), async (client) => {
      const previous = await readStoredSettings(client);
      await writeSettings(client, values);
      const current = await readStoredSettings(client);
      const effective = settingValues(this.context.config, current);
      // Switching AGT sign-in off ends every AGT member's session at once (AUTH-4).
      if (!effective['iam.enabled']) await deleteIamMemberSessions(client);
      // MEM-11: turning Remember me down applies in the same write.
      await applyRememberMeLimits(client, this.context.config.session.ttlHours, effective, settingValues(this.context.config, previous));
      return { before: previous, stored: current };
    });
    const oldValues = settingValues(this.context.config, before);
    const newValues = settingValues(this.context.config, stored);
    const changes = Object.fromEntries((Object.keys(newValues) as SettingKey[])
      .filter((key) => JSON.stringify(oldValues[key]) !== JSON.stringify(newValues[key]))
      .map((key) => [key, { old: oldValues[key], new: newValues[key] }]));
    const states = settingStates(this.context.config, stored);
    return { view: toView(states, this.iam(states)), changes };
  }
}
