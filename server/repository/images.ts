import type { Actor } from '../domain.js';
import type { Database } from '../db.js';
import { assertDataWrite } from '../dataWrite.js';
import type { Sql } from './control.js';
import { upsertActor, visibilityLevelSql } from './articles.js';

/**
 * The SQL of article images (#74, SRV-4). `server/images.ts` holds the rules
 * and the files; every function here that writes calls `assertDataWrite()`
 * (BAK-8).
 */

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

export interface ImageRow {
  id: string;
  articleId: string | null;
  uploadedBy: string;
  mimeType: ImageMime;
  sizeBytes: number;
  sha256: string;
}

interface Row {
  id: string;
  article_id: string | null;
  uploaded_by: string;
  mime_type: ImageMime;
  size_bytes: number;
  sha256: string;
}

const columns = 'i.id, i.article_id, i.uploaded_by, i.mime_type, i.size_bytes, i.sha256';

const toImage = (row: Row): ImageRow => ({
  id: row.id,
  articleId: row.article_id,
  uploadedBy: row.uploaded_by,
  mimeType: row.mime_type,
  sizeBytes: Number(row.size_bytes),
  sha256: row.sha256,
});

/** Whether `text` (an article's or a revision's content, in SQL) contains the image's URL path. */
const references = (text: string) => `position('/api/images/' || i.id::text IN ${text}) > 0`;

export class ImageRepository {
  constructor(private readonly db: Pick<Database, 'pool'>) {}

  /** A new pending image of `actor`. */
  async insert(image: Omit<ImageRow, 'articleId' | 'uploadedBy'>, actor: Actor) {
    assertDataWrite();
    const pool = await this.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await upsertActor(client, actor);
      await client.query(
        `INSERT INTO article_images (id, article_id, uploaded_by, mime_type, size_bytes, sha256)
         VALUES ($1, NULL, $2, $3, $4, $5)`,
        [image.id, actor.sub, image.mimeType, image.sizeBytes, image.sha256],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  /**
   * The image, if the reader may see it (#74): a pending image only by its
   * uploader; an attached one by a reader at `level` who can read its article,
   * and only while the article's content, or a revision at most at `level`,
   * shows it. Anyone else gets null, so the answer is `404` (API-5).
   */
  async findVisible(id: string, level: number, uploader: string | null) {
    const pool = await this.db.pool();
    const result = await pool.query<Row>(
      `SELECT ${columns}
       FROM article_images i
       WHERE i.id = $1
         AND (
           (i.article_id IS NULL AND i.uploaded_by = $3)
           OR EXISTS (
             SELECT 1 FROM articles a
             WHERE a.id = i.article_id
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
      [id, level, uploader],
    );
    return result.rows[0] ? toImage(result.rows[0]) : null;
  }

  /**
   * The images among `ids`, locked until the data write ends, so two saves
   * that reference the same pending image cannot both attach it.
   */
  async lockForSave(ids: readonly string[]) {
    assertDataWrite();
    if (!ids.length) return [];
    const pool = await this.db.pool();
    const result = await pool.query<Row>(
      `SELECT ${columns} FROM article_images i WHERE i.id = ANY($1::uuid[]) ORDER BY i.id FOR UPDATE`,
      [ids],
    );
    return result.rows.map(toImage);
  }

  /** Attaches `uploader`'s pending images among `ids` to the article. */
  async attach(articleId: string, ids: readonly string[], uploader: string) {
    assertDataWrite();
    if (!ids.length) return 0;
    const pool = await this.db.pool();
    const result = await pool.query(
      `UPDATE article_images
       SET article_id = $1, updated_at = now()
       WHERE id = ANY($2::uuid[]) AND article_id IS NULL AND uploaded_by = $3`,
      [articleId, ids, uploader],
    );
    return result.rowCount ?? 0;
  }

  /**
   * Deletes the article's images that neither its content nor any of its kept
   * revisions references any more, and returns them, for their files.
   */
  async deleteUnreferenced(articleId: string) {
    assertDataWrite();
    const pool = await this.db.pool();
    const result = await pool.query<Row>(
      `DELETE FROM article_images i
       WHERE i.article_id = $1
         AND NOT EXISTS (SELECT 1 FROM articles a WHERE a.id = i.article_id AND ${references('a.content')})
         AND NOT EXISTS (SELECT 1 FROM article_revisions r WHERE r.article_id = i.article_id AND ${references('r.content')})
       RETURNING ${columns.replaceAll('i.', '')}`,
      [articleId],
    );
    return result.rows.map(toImage);
  }

  /** The article's images; deleting the article deletes their rows (`ON DELETE CASCADE`). */
  async ofArticle(articleId: string) {
    const pool = await this.db.pool();
    const result = await pool.query<Row>(`SELECT ${columns} FROM article_images i WHERE i.article_id = $1`, [articleId]);
    return result.rows.map(toImage);
  }

  /** Deletes the pending images uploaded before `before`, and returns them, for their files. */
  async deleteExpiredPending(before: Date) {
    assertDataWrite();
    const pool = await this.db.pool();
    const result = await pool.query<Row>(
      `DELETE FROM article_images
       WHERE article_id IS NULL AND created_at < $1
       RETURNING ${columns.replaceAll('i.', '')}`,
      [before],
    );
    return result.rows.map(toImage);
  }
}

/** Every stored image: what a backup copies and a restore checks (BAK-2, BAK-3, BAK-4 step 5). */
export async function allImages(sql: Sql) {
  const result = await sql.query<Row>(`SELECT ${columns} FROM article_images i ORDER BY i.id`);
  return result.rows.map(toImage);
}
