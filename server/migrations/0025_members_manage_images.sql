-- Members' own images (spec UPL-5): `uploads.membersManage` is a dashboard setting (CFG-6).
ALTER TABLE settings DROP CONSTRAINT settings_key_check;
ALTER TABLE settings ADD CONSTRAINT settings_key_check CHECK (key IN (
  'site.title', 'site.subtitle', 'site.supportUrl', 'articles.defaultVisibility',
  'access.allowPublicBrowsing', 'uploads.maxImageBytes', 'uploads.membersManage', 'backup.maxZipBytes',
  'backup.maxUncompressedBytes', 'backup.maxEntries', 'logs.serverRetentionDays', 'logs.serverMaxEntries',
  'logs.auditRetentionDays', 'logs.auditMaxEntries', 'session.rememberMe', 'session.rememberMeDays', 'iam.enabled'
));
