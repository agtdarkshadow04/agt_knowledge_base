import type { Actor } from '../domain.js';
import type { Database } from '../db.js';
import { assertDataWrite } from '../dataWrite.js';
import type { Sql } from './control.js';
import { HttpError } from '../http.js';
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
   * and only while that article's content or thumbnail, or one of its revisions
   * at most at `level`, shows it. Anyone else gets null, so the answer is `404` (API-5).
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
                 OR a.thumbnail_image_id = i.id
                 OR EXISTS (
                   SELECT 1 FROM article_revisions r
                   WHERE r.article_id = a.id
                     AND ${visibilityLevelSql('r.visibility')} <= $2::integer
                     AND (${references('r.content')} OR r.thumbnail_image_id = i.id)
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
   * Which of `ids` a version of the article before `version` shows, in its
   * content or as its thumbnail: images deleted since, which a save may keep
   * showing (UPL-4: their content keeps its text), but not add.
   */
  async shownBefore(articleId: string, version: number, ids: readonly string[]) {
    if (!ids.length) return new Set<string>();
    const pool = await this.db.pool();
    const result = await pool.query<{ id: string }>(
      `SELECT x.id::text AS id FROM unnest($3::uuid[]) AS x(id)
       WHERE EXISTS (
         SELECT 1 FROM article_revisions r
         WHERE r.article_id = $1 AND r.version < $2
           AND (position('/api/images/' || x.id::text IN lower(r.content)) > 0 OR r.thumbnail_image_id = x.id)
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
    // UPL-2: the upload rows first, in ID order, like lockForSave() and the deletes, then their uses.
    await pool.query(
      `SELECT id FROM article_images
       WHERE id IN (SELECT upload_id FROM upload_uses WHERE target_type = 'article' AND target_id = $1)
       ORDER BY id FOR UPDATE`,
      [articleId],
    );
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
   * them, for their files (UPL-2, `deleteUnused()`).
   */
  async deleteUnusedSince(before: Date) {
    assertDataWrite();
    return deleteUnused(await this.db.pool(), before);
  }
}

/**
 * Deletes the uploads unused now (since before `before`, if given). UPL-2: the
 * rows are locked first in ID order, like `lockForSave()`, so a save of
 * several uploads and this delete never deadlock; the lock waits for a save
 * holding a row and then re-checks the condition, and the `DELETE` checks it
 * again, so a save that has just added a use is never undone (BAK-12).
 */
async function deleteUnused(pool: Sql, before: Date | null) {
  const locked = await pool.query<{ id: string }>(
    `SELECT id FROM article_images
     WHERE unused_since IS NOT NULL AND ($1::timestamptz IS NULL OR unused_since < $1)
     ORDER BY id FOR UPDATE`,
    [before],
  );
  if (!locked.rows.length) return [];
  const result = await pool.query<Row>(
    `DELETE FROM article_images
     WHERE id = ANY($1::uuid[]) AND unused_since IS NOT NULL AND ($2::timestamptz IS NULL OR unused_since < $2)
     RETURNING ${returning}`,
    [locked.rows.map((row) => row.id), before],
  );
  return result.rows.map(toImage);
}

/** An upload as the Images tab lists it (spec UPL-4). */
export interface AdminImageRow extends ImageRow {
  createdAt: Date;
  uploaderUsername: string | null;
  useCount: number;
  uses: Array<{ targetType: 'article'; targetId: string; title: string }>;
}

/** API-8: the opaque cursor of the newest-first image list, the position after its last item. */
function encodeImageCursor(createdAt: string, id: string) {
  return Buffer.from(JSON.stringify([createdAt, id]), 'utf8').toString('base64url');
}

function decodeImageCursor(cursor: string): { createdAt: string; id: string } | null {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'string'
      && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?([+-]\d{2}(:?\d{2})?|Z)?$/.test(value[0])
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value[1])) {
      return { createdAt: value[0], id: value[1] };
    }
  } catch {
    // Not base64url JSON: refused below.
  }
  throw new HttpError(400, 'invalid_request', 'The cursor is not valid for this list. Start again from the first page.');
}

/** How many uses the Images tab lists per upload (UPL-4). */
const listedUses = 20;

/**
 * The Admin's view of uploads (spec UPL-4): every upload and every use,
 * whatever its visibility (SEC-9). Writes call `assertDataWrite()` (BAK-8).
 */
export class AdminImageRepository {
  constructor(private readonly db: Pick<Database, 'pool'>) {}

  /**
   * Newest first, `limit` at a time (API-8), optionally only unused ones or
   * one member's. With `usesVisibleAt`, the uses list only articles at most at
   * that security level (UPL-5, SEC-9); `useCount` still counts every use.
   */
  async list(query: { unused: boolean; uploader: string; limit: number; cursor: string; usesVisibleAt?: number }) {
    const after = decodeImageCursor(query.cursor);
    const pool = await this.db.pool();
    // The cursor keeps created_at as PostgreSQL's own text, microseconds included, so no row is skipped.
    const result = await pool.query<Row & { created_at: Date; cursor_at: string; username: string | null; use_count: number }>(
      `SELECT ${columns}, i.created_at, i.created_at::text AS cursor_at,
              coalesce(m.username, m.iam_traveller_name) AS username,
              (SELECT count(*)::int FROM upload_uses u WHERE u.upload_id = i.id) AS use_count
       FROM article_images i
       LEFT JOIN local_users m ON m.id::text = i.uploaded_by
       WHERE (NOT $1::boolean OR i.unused_since IS NOT NULL)
         AND ($2 = '' OR (i.uploader_type = 'member' AND i.uploaded_by = $2))
         AND ($3::text IS NULL OR (i.created_at, i.id) < ($3::timestamptz, $4::uuid))
       ORDER BY i.created_at DESC, i.id DESC
       LIMIT $5`,
      [query.unused, query.uploader, after?.createdAt ?? null, after?.id ?? null, query.limit + 1],
    );
    const rows = result.rows.slice(0, query.limit);
    const uses = await this.uses(rows.map((row) => row.id), query.usesVisibleAt ?? null);
    const last = rows.at(-1);
    return {
      items: rows.map((row): AdminImageRow => ({
        ...toImage(row),
        createdAt: row.created_at,
        uploaderUsername: row.username,
        useCount: row.use_count,
        uses: uses.get(row.id) ?? [],
      })),
      nextCursor: result.rows.length > query.limit && last ? encodeImageCursor(last.cursor_at, last.id) : null,
    };
  }

  /** At most `listedUses` uses of each upload, with the articles' current titles. */
  private async uses(ids: readonly string[], level: number | null) {
    const byUpload = new Map<string, AdminImageRow['uses']>();
    if (!ids.length) return byUpload;
    const pool = await this.db.pool();
    const result = await pool.query<{ upload_id: string; target_id: string; title: string }>(
      `SELECT upload_id, target_id, title FROM (
         SELECT u.upload_id, u.target_id, a.title,
                row_number() OVER (PARTITION BY u.upload_id ORDER BY a.title, u.target_id) AS n
         FROM upload_uses u
         JOIN articles a ON u.target_type = 'article' AND a.id = u.target_id
         WHERE u.upload_id = ANY($1::uuid[])
           AND ($3::integer IS NULL OR ${visibilityLevelSql('a.visibility')} <= $3::integer)
       ) listed
       WHERE n <= $2
       ORDER BY upload_id, n`,
      [ids, listedUses, level],
    );
    for (const row of result.rows) {
      const list = byUpload.get(row.upload_id) ?? [];
      list.push({ targetType: 'article', targetId: row.target_id, title: row.title });
      byUpload.set(row.upload_id, list);
    }
    return byUpload;
  }

  async summary() {
    const pool = await this.db.pool();
    const result = await pool.query<{ count: number; total_bytes: string; unused_count: number; unused_bytes: string }>(
      `SELECT count(*)::int AS count,
              coalesce(sum(size_bytes), 0)::text AS total_bytes,
              (count(*) FILTER (WHERE unused_since IS NOT NULL))::int AS unused_count,
              coalesce(sum(size_bytes) FILTER (WHERE unused_since IS NOT NULL), 0)::text AS unused_bytes
       FROM article_images`,
    );
    const row = result.rows[0];
    return { count: row.count, totalBytes: Number(row.total_bytes), unusedCount: row.unused_count, unusedBytes: Number(row.unused_bytes) };
  }

  /** Any upload, for the Admin's previews. */
  async find(id: string) {
    const pool = await this.db.pool();
    const result = await pool.query<Row>(`SELECT ${columns} FROM article_images i WHERE i.id = $1`, [id]);
    return result.rows[0] ? toImage(result.rows[0]) : null;
  }

  /**
   * UPL-4: deletes the upload and, by the foreign key, its uses, whatever
   * uses it. Article Markdown keeps its text (SEC-12). Returns the row with
   * its use count, or null when there is no such upload.
   */
  async delete(id: string) {
    assertDataWrite();
    const pool = await this.db.pool();
    const result = await pool.query<Row & { use_count: number }>(
      `WITH counted AS (SELECT count(*)::int AS use_count FROM upload_uses WHERE upload_id = $1)
       DELETE FROM article_images
       WHERE id = $1
       RETURNING ${returning}, (SELECT use_count FROM counted) AS use_count`,
      [id],
    );
    return result.rows[0] ? { ...toImage(result.rows[0]), useCount: result.rows[0].use_count } : null;
  }

  /**
   * UPL-5: a member's delete of their own upload. The row is locked first, so a
   * save that starts to use it either finished before (and its use is counted
   * here) or waits and then finds the upload gone (UPL-2). Answers `null` when
   * the upload is not the member's, `'in_use'` while an article another member
   * created uses it, and otherwise deletes it like `delete()`.
   */
  async deleteOwn(id: string, member: string) {
    assertDataWrite();
    const pool = await this.db.pool();
    const locked = await pool.query<{ id: string }>(
      `SELECT id FROM article_images WHERE id = $1 AND uploader_type = 'member' AND uploaded_by = $2 FOR UPDATE`,
      [id, member],
    );
    if (!locked.rows.length) return null;
    // A new statement, so it sees every use committed while it waited for the lock.
    const others = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM upload_uses u
       JOIN articles a ON u.target_type = 'article' AND a.id = u.target_id
       WHERE u.upload_id = $1 AND a.created_by <> $2`,
      [id, member],
    );
    if (others.rows[0].n > 0) return 'in_use' as const;
    return this.delete(id);
  }

  /**
   * UPL-4's clean-up: deletes every upload unused now, however recently. An
   * upload a save is starting to use stays (UPL-2, `deleteUnused()`).
   */
  async deleteUnused() {
    assertDataWrite();
    const pool = await this.db.pool();
    return deleteUnused(pool, null);
  }
}

/** Every stored image: what a backup copies and a restore checks (BAK-2, BAK-3, BAK-4 step 5), in any schema since 22. */
export async function allImages(sql: Sql): Promise<StoredImageRow[]> {
  const result = await sql.query<Pick<Row, 'id' | 'mime_type' | 'size_bytes' | 'sha256'>>(
    'SELECT id, mime_type, size_bytes, sha256 FROM article_images ORDER BY id',
  );
  return result.rows.map((row) => ({ id: row.id, mimeType: row.mime_type, sizeBytes: Number(row.size_bytes), sha256: row.sha256 }));
}
