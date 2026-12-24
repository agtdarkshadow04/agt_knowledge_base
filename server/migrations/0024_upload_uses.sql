-- Uploaded files (spec 8.0.0, §7.4). The uses of each upload are recorded in
-- `upload_uses` (UPL-2) instead of the single `article_images.article_id`:
-- an article uses an upload while its content or any kept revision shows it,
-- which with the complete history (#86) is until the article is deleted.
-- Each upload records who uploaded it (UPL-1) and since when it is unused,
-- for the expiry job (UPL-3).

CREATE TABLE upload_uses (
  upload_id uuid NOT NULL REFERENCES article_images (id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('article')),
  target_id uuid NOT NULL,
  PRIMARY KEY (upload_id, target_type, target_id)
);

CREATE INDEX upload_uses_target_idx ON upload_uses (target_type, target_id);

INSERT INTO upload_uses (upload_id, target_type, target_id)
SELECT id, 'article', article_id FROM article_images WHERE article_id IS NOT NULL;

-- UPL-1: every upload so far is a member's. A member deleted since keeps
-- `uploader_type` 'member' with a null `uploaded_by`.
ALTER TABLE article_images
  ADD COLUMN uploader_type text,
  ADD COLUMN unused_since timestamptz,
  ALTER COLUMN uploaded_by DROP NOT NULL;

UPDATE article_images SET uploader_type = 'member';

UPDATE article_images i
SET uploaded_by = NULL
WHERE NOT EXISTS (SELECT 1 FROM local_users u WHERE u.id::text = i.uploaded_by);

-- UPL-8: what is unused now expires 24 hours after the upgrade, not sooner.
UPDATE article_images SET unused_since = now() WHERE article_id IS NULL;

ALTER TABLE article_images
  ALTER COLUMN uploader_type SET NOT NULL,
  ADD CONSTRAINT article_images_uploader_type_check CHECK (uploader_type IN ('admin', 'member', 'anonymous')),
  ADD CONSTRAINT article_images_uploaded_by_check CHECK (uploader_type = 'member' OR uploaded_by IS NULL),
  DROP COLUMN article_id;

CREATE INDEX article_images_unused_since_idx ON article_images (unused_since) WHERE unused_since IS NOT NULL;
CREATE INDEX article_images_uploaded_by_idx ON article_images (uploaded_by);
