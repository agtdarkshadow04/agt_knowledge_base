-- Remember me (#79, spec MEM-11): a member session says whether it is remembered (MEM-4),
-- and the two Remember me settings are dashboard settings (CFG-6).
ALTER TABLE member_sessions ADD COLUMN remembered boolean NOT NULL DEFAULT false;

ALTER TABLE settings DROP CONSTRAINT settings_key_check;
ALTER TABLE settings ADD CONSTRAINT settings_key_check CHECK (key IN (
  'site.title', 'site.subtitle', 'site.supportUrl', 'articles.defaultVisibility',
  'access.allowPublicBrowsing', 'uploads.maxImageBytes', 'backup.maxZipBytes', 'backup.maxUncompressedBytes',
  'backup.maxEntries', 'logs.serverRetentionDays', 'logs.serverMaxEntries', 'logs.auditRetentionDays',
  'logs.auditMaxEntries', 'session.rememberMe', 'session.rememberMeDays', 'iam.enabled'
));
