-- Images uploaded into articles (#74, DATA-9). The files live under
-- storage.dataDir/storage.uploadsDir as <id>.<ext>; the rows hold what was
-- detected from them. An image is pending (article_id NULL) until a save of
-- its uploader's article references it, and belongs to that article from then on.
CREATE TABLE article_images (
  id uuid PRIMARY KEY,
  article_id uuid REFERENCES articles (id) ON DELETE CASCADE,
  uploaded_by text NOT NULL REFERENCES app_users (user_id),
  mime_type text NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX article_images_article_id_idx ON article_images (article_id);
CREATE INDEX article_images_pending_idx ON article_images (created_at) WHERE article_id IS NULL;

-- The largest upload is a dashboard setting (CFG-6).
ALTER TABLE settings DROP CONSTRAINT settings_key_check;
ALTER TABLE settings ADD CONSTRAINT settings_key_check CHECK (key IN (
  'site.title', 'site.subtitle', 'site.supportUrl', 'articles.defaultVisibility',
  'access.allowPublicBrowsing', 'uploads.maxImageBytes', 'backup.maxZipBytes', 'backup.maxUncompressedBytes',
  'backup.maxEntries', 'logs.serverRetentionDays', 'logs.serverMaxEntries', 'logs.auditRetentionDays',
  'logs.auditMaxEntries', 'iam.enabled'
));
