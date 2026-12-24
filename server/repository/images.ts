import type { Actor } from '../domain.js';
import type { Database } from '../db.js';
import { assertDataWrite } from '../dataWrite.js';
import type { Sql } from './control.js';
import { upsertActor, visibilityLevelSql } from './articles.js';

/**
 * The SQL of article images (#74, SRV-4) and their uses (spec §7.4, UPL-2).
 * `server/images.ts` holds the rules and the files; every function here that
 * writes calls `assertDataWrite()` (BAK-8).
 */

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

export interface ImageRow {
  id: string;
  /** UPL-1: `member` for every upload so far; `null` `uploadedBy` with it is a deleted member. */
  uploaderType: 'admin' | 'member' | 'anonymous';
  uploadedBy: string | null;
  mimeType: ImageMime;
  sizeBytes: number;
  sha256: string;
  /** UPL-1: when the upload last became unused, or `null` while it is used. */
  unusedSince: Date | null;
}

/** What a backup copies and a restore checks of an image: the columns every schema since 22 has. */
export type StoredImageRow = Pick<ImageRow, 'id' | 'mimeType' | 'sizeBytes' | 'sha256'>;

interface Row {
  id: string;
  uploader_type: ImageRow['uploaderType'];
  uploaded_by: string | null;
  mime_type: ImageMime;
  size_bytes: number;
  sha256: string;
  unused_since: Date | null;
}

const columns = 'i.id, i.uploader_type, i.uploaded_by, i.mime_type, i.size_bytes, i.sha256, i.unused_since';
const returning = columns.replaceAll('i.', '');

const toImage = (row: Row): ImageRow => ({
  id: row.id,
  uploaderType: row.uploader_type,
  uploadedBy: row.uploaded_by,
  mimeType: row.mime_type,
  sizeBytes: Number(row.size_bytes),
  sha256: row.sha256,
  unusedSince: row.unused_since,
});

/** Whether `text` (an article's or a revision's content, in SQL) contains the image's URL path. */
/** `imageReferences()` matches IDs in either case, so the content is compared in lowercase too. */
const references = (text: string) => `position('/api/images/' || i.id::text IN lower(${text})) > 0`;

export class ImageRepository {
  constructor(private readonly db: Pick<Database, 'pool'>) {}

  /** A new upload of `actor`, unused since now (UPL-1). */
  async insert(image: Pick<ImageRow, 'id' | 'mimeType' | 'sizeBytes' | 'sha256'>, actor: Actor) {
    assertDataWrite();
    const pool = await this.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await upsertActor(client, actor);
      await client.query(
        `INSERT INTO article_images (id, uploader_type, uploaded_by, mime_type, size_bytes, sha256, unused_since)
         VALUES ($1, 'member', $2, $3, $4, $5, now())`,
        [image.id, actor.sub, image.mimeType, image.sizeBytes, image.sha256],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  /**
   * The image, if the reader may see it (SEC-9): always its uploader, if a
   * member; otherwise a reader at `level` who can read an article that uses it,
   * and only while that article's content, or one of its revisions at most at
   * `level`, shows it. Anyone else gets null, so the answer is `404` (API-5).
   */
  async findVisible(id: string, level: number, viewer: string | null) {
    const pool = await this.db.pool();
    const result = await pool.query<Row>(
      `SELECT ${columns}
       FROM article_images i
       WHERE i.id = $1
         AND (
           ($3::text IS NOT NULL AND i.uploaded_by = $3::text)
           OR EXISTS (
             SELECT 1 FROM upload_uses u
             JOIN articles a ON u.target_type = 'article' AND a.id = u.target_id
             WHERE u.upload_id = i.id
               AND ${visibilityLevelSql('a.visibility')} <= $2::integer
               AND (
                 ${references('a.content')}
                 OR EXISTS (
                   SELECT 1 FROM article_revisions r
                   WHERE r.article_id = a.id
                     AND ${visibilityLevelSql('r.visibility')} <= $2::integer
                     AND ${references('r.content')}
                 )
               )
           )
         )`,
      [id, level, viewer],
    );
    return result.rows[0] ? toImage(result.rows[0]) : null;
  }

  /**
   * The images among `ids` with the articles that use each, locked until the
   * data write ends (UPL-2), so a delete of unused uploads waits for the save
   * that adds a use, and two saves cannot both take the same unused upload.
   */
  async lockForSave(ids: readonly string[]) {
    assertDataWrite();
    if (!ids.length) return [];
    const pool = await this.db.pool();
    const locked = await pool.query<Row>(
      `SELECT ${columns} FROM article_images i WHERE i.id = ANY($1::uuid[]) ORDER BY i.id FOR UPDATE`,
      [ids],
    );
    if (!locked.rows.length) return [];
    const uses = await pool.query<{ upload_id: string; target_id: string }>(
      `SELECT upload_id, target_id FROM upload_uses WHERE upload_id = ANY($1::uuid[]) AND target_type = 'article'`,
      [locked.rows.map((row) => row.id)],
    );
    return locked.rows.map((row) => ({
      ...toImage(row),
      usedBy: uses.rows.filter((use) => use.upload_id === row.id).map((use) => use.target_id),
    }));
  }

  /**
   * Which of `ids` a version of the article before `version` shows: images
   * deleted since, which a save may keep showing (UPL-4: their content keeps
   * its text), but not add.
   */
  async shownBefore(articleId: string, version: number, ids: readonly string[]) {
    if (!ids.length) return new Set<string>();
    const pool = await this.db.pool();
    const result = await pool.query<{ id: string }>(
      `SELECT x.id::text AS id FROM unnest($3::uuid[]) AS x(id)
       WHERE EXISTS (
         SELECT 1 FROM article_revisions r
         WHERE r.article_id = $1 AND r.version < $2
           AND position('/api/images/' || x.id::text IN lower(r.content)) > 0
       )`,
      [articleId, version, ids],
    );
    return new Set(result.rows.map((row) => row.id));
  }

  /** Records that the article uses the images `ids` (UPL-2), in this write; they are no longer unused. */
  async recordUses(articleId: string, ids: readonly string[]) {
    assertDataWrite();
    if (!ids.length) return;
    const pool = await this.db.pool();
    await pool.query(
      `INSERT INTO upload_uses (upload_id, target_type, target_id)
       SELECT id, 'article', $1 FROM unnest($2::uuid[]) AS x(id)
       ON CONFLICT DO NOTHING`,
      [articleId, ids],
    );
    await pool.query(
      `UPDATE article_images SET unused_since = NULL, updated_at = now()
       WHERE id = ANY($1::uuid[]) AND unused_since IS NOT NULL`,
      [ids],
    );
  }

  /**
   * Before the article is deleted: removes its uses, and marks the images no
   * other content uses as unused since now (UPL-2), for the expiry job.
   * Returns how many became unused.
   */
  async releaseArticle(articleId: string) {
    assertDataWrite();
    const pool = await this.db.pool();
    const result = await pool.query(
      `WITH released AS (
         DELETE FROM upload_uses WHERE target_type = 'article' AND target_id = $1 RETURNING upload_id
       )
       UPDATE article_images i SET unused_since = now(), updated_at = now()
       WHERE i.id IN (SELECT upload_id FROM released)
         AND NOT EXISTS (
           SELECT 1 FROM upload_uses u
           WHERE u.upload_id = i.id AND NOT (u.target_type = 'article' AND u.target_id = $1)
         )`,
      [articleId],
    );
    return result.rowCount ?? 0;
  }

  /**
   * UPL-3: deletes the uploads unused since before `before`, and returns
   * them, for their files. The condition is in the `DELETE` itself, so a save
   * that has just added a use (and holds the row) is never undone (BAK-12).
   */
  async deleteUnusedSince(before: Date) {
    assertDataWrite();
    const pool = await this.db.pool();
    const result = await pool.query<Row>(
      `DELETE FROM article_images
       WHERE unused_since IS NOT NULL AND unused_since < $1
       RETURNING ${returning}`,
      [before],
    );
    return result.rows.map(toImage);
  }
}

/** Every stored image: what a backup copies and a restore checks (BAK-2, BAK-3, BAK-4 step 5), in any schema since 22. */
export async function allImages(sql: Sql): Promise<StoredImageRow[]> {
  const result = await sql.query<Pick<Row, 'id' | 'mime_type' | 'size_bytes' | 'sha256'>>(
    'SELECT id, mime_type, size_bytes, sha256 FROM article_images ORDER BY id',
  );
  return result.rows.map((row) => ({ id: row.id, mimeType: row.mime_type, sizeBytes: Number(row.size_bytes), sha256: row.sha256 }));
}
