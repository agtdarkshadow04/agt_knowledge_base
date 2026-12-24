import type { ArticleVisibility, Role, SecurityLevel } from '../lib/api';

export interface AdminSession {
  username: string;
  /** AGT_KNOWLEDGE_BASE_SETUP_PASSWORD is still set on the server and should be removed (AUTH-6). */
  setupPasswordStillSet: boolean;
  /** The app version, shown in the dashboard header (VER-2). */
  version: string;
}

export interface SetupStatus {
  adminExists: boolean;
  setupPasswordConfigured: boolean;
}

export interface LocalUser {
  id: string;
  username: string;
  displayName: string;
  email?: string;
  role: Role;
  /** Which articles the member reads and may assign (#70); an AGT member's comes from AGT IAM. */
  securityLevel: SecurityLevel;
  isActive: boolean;
  /** How the member signs in: a local password or their AGT account (AGT IAM). */
  authSource: 'local' | 'agt_iam';
  /** The stored password hash can no longer verify (a 1.x one): the member cannot sign in until the password is reset. */
  passwordResetRequired: boolean;
  agtTravellerId?: string;
  iamPermission?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemberListResponse {
  items: LocalUser[];
  nextCursor: string | null;
}

export interface MemberResult {
  member: LocalUser;
  notices: unknown[];
}

export interface AdminStats {
  totalArticles: number;
  publicArticles: number;
  internalArticles: number;
  adminArticles: number;
  pinnedArticles: number;
  protectedArticles: number;
  verifiedArticles: number;
  articleRevisions: number;
  canonicalTags: number;
  orphanedTagReferences: number;
}

/** The effective value of each dashboard setting, by dotted key (CFG-6). */
export interface DashboardSettings {
  'site.title': string;
  'site.subtitle': string;
  'site.supportUrl': string;
  'articles.defaultVisibility': ArticleVisibility;
  'access.allowPublicBrowsing': boolean;
  'uploads.maxImageBytes': number;
  'uploads.membersManage': boolean;
  'backup.maxZipBytes': number;
  'backup.maxUncompressedBytes': number;
  'backup.maxEntries': number;
  'logs.serverRetentionDays': number;
  'logs.serverMaxEntries': number;
  'logs.auditRetentionDays': number;
  'logs.auditMaxEntries': number;
  'session.rememberMe': boolean;
  'session.rememberMeDays': number;
  'iam.enabled': boolean;
}

export type SettingKey = keyof DashboardSettings;
export type SettingSource = 'config' | 'dashboard' | 'default';

/** One setting as `GET /api/admin/settings` reports it (CFG-7). */
export interface SettingState<Key extends SettingKey = SettingKey> {
  key: Key;
  value: DashboardSettings[Key];
  source: SettingSource;
  locked: boolean;
  default: DashboardSettings[Key];
  description: string;
}

export interface AdminSettingsView {
  states: SettingState[];
  /** AGT IAM sign-in: whether it is on and works, and what the server still needs. */
  iam: { enabled: boolean; available: boolean; missing: Array<'baseUrl' | 'appId' | 'apiKey'> };
}

/** `PUT /api/admin/settings`: `null` resets a key to its default (CFG-8). */
export interface SettingsWrite {
  values: { [Key in SettingKey]?: DashboardSettings[Key] | null };
}

export interface DiffLine {
  kind: ' ' | '-' | '+';
  text: string;
}

export interface RestorePreview {
  createdAt: string;
  appVersion: string;
  formatVersion: number;
  /** The backup's schema version and this installation's; an older one is migrated by the restore. */
  schemaVersion: { backup: number; current: number };
  counts: Record<string, number>;
  config: { included: boolean; content: string | null; diff: DiffLine[] | null; identical: boolean };
  ignoredSettings: string[];
  warnings: string[];
  warningCodes: ('log_tables_ignored' | 'no_admin')[];
}

export interface RestoreReport extends RestorePreview {
  /** Null for a recovery restore after a failed one. */
  preRestoreBackup: string | null;
}

/** A server log entry (LOG-7). */
export interface ServerLogEntry {
  id: string;
  at: string;
  level: 'info' | 'warn' | 'error' | 'fatal';
  source: string;
  message: string;
  requestId: string | null;
  details: Record<string, unknown>;
}

/** An audit log entry (LOG-10); `member` actors are the AUTH-1 deviation. */
export interface AuditLogEntry {
  id: string;
  at: string;
  lastAt: string;
  count: number;
  actorType: 'admin' | 'member' | 'anonymous';
  actor: string | null;
  ipHash: string | null;
  client: 'web' | 'api';
  action: string;
  method: string;
  route: string;
  targetType: string | null;
  targetId: string | null;
  outcome: 'success' | 'denied' | 'rate_limited' | 'failure';
  statusCode: number;
  requestId: string | null;
  details: Record<string, unknown>;
}

export interface LogPage<Entry> {
  items: Entry[];
  nextCursor: string | null;
}

export interface ServerLogSummary {
  unseenWarnings: number;
  unseenErrors: number;
}

/** Filters of either log; empty strings are left out of the request. */
export type LogFilters = Record<string, string>;

/** An upload as the Images tab shows it (spec UPL-4). */
export interface AdminImage {
  id: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  /** Since when it is unused, or null while an article uses it; it is deleted 24 hours later (UPL-3). */
  unusedSince: string | null;
  uploader: { type: 'admin' | 'member' | 'anonymous' | 'deleted_member'; id?: string; username?: string };
  useCount: number;
  /** At most 20 uses. */
  uses: Array<{ targetType: 'article'; targetId: string; title: string; url: string }>;
}

export interface AdminImageList {
  items: AdminImage[];
  nextCursor: string | null;
}

export interface AdminImageSummary {
  count: number;
  totalBytes: number;
  unusedCount: number;
  unusedBytes: number;
}

