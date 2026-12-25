import { type FormEvent, useId, useState } from 'react';
import type { SessionUser } from '../lib/api';
import { parseMemberPasswordChange, validate } from '../lib/validation';
import { routeHref } from '../lib/routes';
import { agtVisibilityOptions } from '../lib/visibility';
import { formatTranslation } from '../translations';
import { useAppSettings } from './AppSettingsContext';
import { useAuth } from './AuthContext';
import { Dialog } from './Dialog';
import { formErrors, noFormErrors, TextField } from './Field';
import { useI18n } from './I18n';
import { ImageIcon, LogOutIcon } from './Icons';
import { Link } from './Navigation';
import { IamLink } from './LoginPage';

/**
 * The signed-in member's account (spec MEM-8): who they are, Sign out, and Change password for a local member. An
 * AGT member's password belongs to their AGT account, so there is no form, only a note and a link to AGT IAM (IAM-10). Passwords are never
 * kept anywhere in the browser (IAM-9).
 */
export function AccountDialog({ user, onSignOut, onSignOutEverywhere, onClose }: { user: SessionUser; onSignOut(): void; onSignOutEverywhere(): void; onClose(): void }) {
  const { t, number } = useI18n();
  const { changePassword } = useAuth();
  const { settings } = useAppSettings();
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState(noFormErrors);
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const input = {
      currentPassword: String(data.get('currentPassword')),
      password: String(data.get('password')),
      passwordConfirmation: String(data.get('passwordConfirmation')),
    };
    setDone(false);
    // FE-6: the server's own rules first; it stays the authority.
    const checked = validate(parseMemberPasswordChange, input);
    setErrors(formErrors(checked, t));
    if (!checked.ok) return;
    setBusy(true);
    try {
      await changePassword(input);
      form.reset();
      setDone(true);
    } catch (cause) {
      setErrors(formErrors(cause, t));
    } finally { setBusy(false); }
  }

  return (
    <Dialog title={t.account.title} eyebrow={user.username} onClose={onClose} closeLabel={t.account.close} className="settings-dialog">
      <section className="settings-section">
        <dl className="account-details">
          <div><dt>{t.settings.username}</dt><dd>{user.username}</dd></div>
          <div><dt>{t.settings.email}</dt><dd>{user.email ?? t.common.notAvailable}</dd></div>
          <div><dt>{t.settings.accountType}</dt><dd>{t.roles[user.role]}</dd></div>
          <div><dt>{t.settings.securityLevel}</dt><dd>{formatTranslation(t.settings.securityLevelValue, { level: number(user.securityLevel), name: t.visibility[agtVisibilityOptions[user.securityLevel].className] })}</dd></div>
          <div><dt>{t.settings.signInMethod}</dt><dd>{user.authSource === 'agt_iam' ? t.settings.authAgt : t.settings.authLocal}</dd></div>
        </dl>
        <div className="dialog-actions">
          {/* Spec MEM-8, UPL-5: while the Admin has My images on. */}
          {settings.uploads.membersManage && <Link className="button button-secondary" to={routeHref({ page: 'images' })} onClick={onClose}><ImageIcon />{t.account.myImages}</Link>}
          <button className="button button-secondary" type="button" onClick={onSignOut}><LogOutIcon />{t.account.signOut}</button>
          {/* #79, spec MEM-11: for local and AGT members alike, behind a confirmation. */}
          <button className="button button-secondary" type="button" aria-haspopup="dialog" onClick={onSignOutEverywhere}><LogOutIcon />{t.account.signOutEverywhere}</button>
        </div>
      </section>

      <section className="settings-section" aria-labelledby={`${id}-password`}>
        <h3 id={`${id}-password`}>{t.account.changePassword}</h3>
        {user.authSource === 'agt_iam' ? (
          <p className="field-help">
            {t.account.agtPassword}
            {settings.iam.url && <> <IamLink url={settings.iam.url}>{t.account.agtChange}</IamLink></>}
          </p>
        ) : (
          <>
            {errors.form && <p className="error-note" role="alert">{errors.form}</p>}
            <div role="status" aria-live="polite">{done && <p className="success-note">{t.account.passwordChanged}</p>}</div>
            <form className="stack-form" noValidate onSubmit={(event) => void submit(event)}>
              <TextField label={t.account.currentPassword} name="currentPassword" type="password" autoComplete="current-password" required error={errors.fields.currentPassword} />
              <TextField label={t.account.newPassword} name="password" type="password" autoComplete="new-password" required error={errors.fields.password} help={t.account.passwordHelp} />
              <TextField label={t.account.confirm} name="passwordConfirmation" type="password" autoComplete="new-password" required error={errors.fields.passwordConfirmation} />
              <div className="dialog-actions">
                <button className="button button-primary" disabled={busy} type="submit">{busy ? t.account.submitting : t.account.changePassword}</button>
              </div>
            </form>
          </>
        )}
      </section>
    </Dialog>
  );
}
