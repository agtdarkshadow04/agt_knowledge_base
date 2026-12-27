-- Article thumbnails (3.1.0 step 2). An article and each of its revisions may
-- name one uploaded image as its thumbnail: a use of the article (UPL-2),
-- recorded in upload_uses like the images its content shows. Like a deleted
-- image's text in Markdown (UPL-4), a deleted thumbnail's ID stays and reads
-- as no thumbnail; so there is no foreign key, which would also make deletes
-- lock article rows after image rows, the reverse of a save's order.
ALTER TABLE articles ADD COLUMN thumbnail_image_id uuid;
ALTER TABLE article_revisions ADD COLUMN thumbnail_image_id uuid;

CREATE INDEX articles_thumbnail_image_id_idx ON articles (thumbnail_image_id) WHERE thumbnail_image_id IS NOT NULL;
CREATE INDEX article_revisions_thumbnail_image_id_idx ON article_revisions (thumbnail_image_id) WHERE thumbnail_image_id IS NOT NULL;
