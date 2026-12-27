import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type {
  Actor,
  ArticlePage,
  ArticlePageQuery,
  ArticleRecord,
  ArticleRevisionRecord,
  ArticleVisibility,
  ArticleWrite,
  CanonicalTag,
  OrphanCleanupResult,
  Viewer,
  TagOrphan,
  TagWrite,
} from '../domain.js';
import {
  articleVisibilityFromFilter,
  viewerLevel,
  InvalidTagIdsError as InvalidTagIds,
  TagNameConflictError as TagNameConflict,
} from '../domain.js';
import type { Database } from '../db.js';
import type { ArticleRepository, TagRepository } from '../repository.js';
import { assertDataWrite } from '../dataWrite.js';

/**
 * The security level a stored visibility needs (#70), in SQL: AGT numbers as
 * they are, legacy Public 0, Internal 1 and Admin 5. Mirrors `visibilityLevel()`
 * in `src/lib/api.ts`; `server/test/visibility-levels.test.ts` checks that they agree.
 */
export function visibilityLevelSql(visibility: string) {
  return `(CASE WHEN jsonb_typeof(${visibility}) = 'number' THEN (${visibility})::text::integer
    WHEN ${visibility} = '"Public"'::jsonb THEN 0
    WHEN ${visibility} = '"Internal"'::jsonb THEN 1
    ELSE 5 END)`;
}

interface ArticleRow {
  id: string;
  title: string;
  content?: string;
  content_preview?: string;
  tag_ids: string[];
  tags: CanonicalTag[];
  visibility: ArticleVisibility;
  is_pinned: boolean;
  is_protected: boolean;
  is_verified: boolean;
  created_at: Date | string;
  created_by: string;
  created_by_name: string;
  updated_at: Date | string;
  modified_by: string;
  modified_by_name: string;
  version: number;
  thumbnail_image_id: string | null;
}

interface ArticleRevisionRow {
  article_id: string;
  title: string;
  content: string;
  tag_ids: string[];
  tags: CanonicalTag[];
  visibility: ArticleVisibility;
  is_pinned: boolean;
  is_protected: boolean;
  is_verified: boolean;
  revised_at: Date | string;
  revised_by: string;
  revised_by_name: string;
  version: number;
  thumbnail_image_id: string | null;
}

function resolvedTags(ownerAlias: string) {
  return `COALESCE((
    SELECT jsonb_agg(
      jsonb_build_object('id', catalog.id, 'name', catalog.name, 'color', catalog.color)
      ORDER BY stored.position
    )
    FROM unnest(${ownerAlias}.tag_ids) WITH ORDINALITY AS stored(id, position)
    JOIN tags catalog ON catalog.id = stored.id
  ), '[]'::jsonb)`;
}

/**
 * The thumbnail's upload ID while its image exists (3.1.0): a deleted image's
 * ID stays in the column (UPL-4, migration 0026) and reads as none.
 */
function liveThumbnail(alias: string) {
  return `(SELECT ti.id FROM article_images ti WHERE ti.id = ${alias}.thumbnail_image_id) AS thumbnail_image_id`;
}

/** The URL path an image is read at, as `imageUrl()` in `server/images.ts` gives it. */
const thumbnailUrl = (id: string | null) => (id ? `/api/images/${id}` : null);

const baseSelect = `
  a.id, a.title, a.content, a.tag_ids, ${resolvedTags('a')} AS tags,
  a.visibility, a.is_pinned, a.is_protected, a.is_verified,
  a.created_at, a.created_by, creator.display_name AS created_by_name,
  a.updated_at, a.modified_by, editor.display_name AS modified_by_name,
  a.version, ${liveThumbnail('a')}
`;

const revisionSelect = `
  r.article_id, r.title, r.content, r.tag_ids, ${resolvedTags('r')} AS tags,
  r.visibility, r.is_pinned, r.is_protected, r.is_verified,
  r.revised_at, r.revised_by, editor.display_name AS revised_by_name,
  r.version, ${liveThumbnail('r')}
`;

function iso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toArticle(row: ArticleRow): ArticleRecord {
  return {
    id: row.id,
    title: row.title,
    content: row.content ?? '',
    tags: row.tags,
    visibility: row.visibility,
    isPinned: row.is_pinned,
    isProtected: row.is_protected,
    isVerified: row.is_verified,
    createdAt: iso(row.created_at),
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    modifiedAt: iso(row.updated_at),
    modifiedBy: row.modified_by,
    modifiedByName: row.modified_by_name,
    version: row.version,
    thumbnail: thumbnailUrl(row.thumbnail_image_id),
  };
}

function toRevision(row: ArticleRevisionRow): ArticleRevisionRecord {
  return {
    articleId: row.article_id,
    title: row.title,
    content: row.content,
    tags: row.tags,
    visibility: row.visibility,
    isPinned: row.is_pinned,
    isProtected: row.is_protected,
    isVerified: row.is_verified,
    revisedAt: iso(row.revised_at),
    revisedBy: row.revised_by,
    revisedByName: row.revised_by_name,
    version: row.version,
    thumbnail: thumbnailUrl(row.thumbnail_image_id),
  };
}

function excerpt(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!??\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

export async function upsertActor(client: Pick<pg.PoolClient, 'query'>, actor: Actor) {
  await client.query(
    `INSERT INTO app_users (user_id, display_name, email, last_seen_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (user_id) DO UPDATE
       SET display_name = EXCLUDED.display_name,
           email = EXCLUDED.email,
           last_seen_at = now(),
           updated_at = now()`,
    [actor.sub, actor.displayName, actor.email ?? null],
  );
}

async function recordRevision(client: pg.PoolClient, id: string) {
  await client.query(
    `INSERT INTO article_revisions (
       article_id, version, title, content, tag_ids, visibility, is_pinned, is_protected, is_verified, revised_at, revised_by,
       thumbnail_image_id
     )
     SELECT id, version, title, content, tag_ids, visibility, is_pinned, is_protected, is_verified, updated_at, modified_by,
       thumbnail_image_id
     FROM articles
     WHERE id = $1`,
    [id],
  );
  // #86: every revision is kept.
}

/**
 * The tag IDs an update stores: the submitted IDs, with every ID the article
 * already refers to that is no longer in the catalog kept in its place, so an
 * edit never silently drops an unresolved reference (a Moderator removes those
 * explicitly). Formerly the merge_preserved_orphan_tag_ids function (DATA-11).
 */
export function mergeOrphanTagIds(existing: readonly string[], catalog: ReadonlySet<string>, submitted: readonly string[]) {
  const merged: string[] = [];
  let next = 0;
  for (const id of existing) {
    if (!catalog.has(id)) merged.push(id);
    else if (next < submitted.length) merged.push(submitted[next++]);
  }
  return [...merged, ...submitted.slice(next)];
}

async function mergedTagIds(client: pg.PoolClient, articleId: string, submitted: string[]) {
  const current = await client.query<{ tag_ids: string[] }>('SELECT tag_ids FROM articles WHERE id = $1 FOR UPDATE', [articleId]);
  const existing = current.rows[0]?.tag_ids ?? [];
  if (!existing.length) return submitted;
  const known = await client.query<{ id: string }>('SELECT id FROM tags WHERE id = ANY($1::uuid[])', [existing]);
  return mergeOrphanTagIds(existing, new Set(known.rows.map((row) => row.id)), submitted);
}

async function lockTagIds(client: pg.PoolClient, tagIds: string[]) {
  if (!tagIds.length) return;
  const result = await client.query<{ id: string }>(
    'SELECT id FROM tags WHERE id = ANY($1::uuid[]) FOR KEY SHARE',
    [tagIds],
  );
  if (result.rows.length !== tagIds.length) throw new InvalidTagIds();
}

function isUniqueViolation(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

export class PostgresArticleRepository implements ArticleRepository, TagRepository {
  constructor(private readonly db: Database) {}

  async list(query: ArticlePageQuery, viewer: Viewer): Promise<ArticlePage> {
    const pool = await this.db.pool();
    const visibilityFilter = articleVisibilityFromFilter(query.visibility);
    const conditions = [
      `($1 = '' OR a.search_vector @@ websearch_to_tsquery('simple', $1))`,
      `($2 = '' OR NULLIF($2, '')::uuid = ANY(a.tag_ids))`,
      `($3 = 'all' OR a.is_pinned)`,
      `($4 = 'all' OR ($4 = 'protected' AND a.is_protected) OR ($4 = 'unprotected' AND NOT a.is_protected))`,
      `($5::jsonb IS NULL OR a.visibility = $5::jsonb)`,
      `($6 = 'all' OR ($6 = 'verified' AND a.is_verified) OR ($6 = 'unverified' AND NOT a.is_verified))`,
      `${visibilityLevelSql('a.visibility')} <= $7::integer`,
    ];
    const where = conditions.join(' AND ');
    // The sort column, and its value as exact text for the cursor (timestamps keep their microseconds).
    // #82: relevance ranks by the title (weight A) and content (weight B) matches of the search, $1. A real's text
    // form reads back as the same real, so the cursor compares exactly.
    const rank = `ts_rank(a.search_vector, websearch_to_tsquery('simple', $1))`;
    const relevance = query.sort === 'relevance';
    const sortColumns = { createdAt: 'a.created_at', modifiedAt: 'a.updated_at', title: 'lower(a.title)', relevance: rank } as const;
    const sortKeys = {
      createdAt: `to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      modifiedAt: `to_char(a.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      title: 'lower(a.title)',
      relevance: `${rank}::text`,
    } as const;
    const column = sortColumns[query.sort];
    // The best match first: `direction` does not apply to relevance.
    const direction = relevance || query.direction !== 'asc' ? 'DESC' : 'ASC';
    const params: unknown[] = [
      query.search,
      query.tagId,
      query.pinned,
      query.protection,
      visibilityFilter === null ? null : JSON.stringify(visibilityFilter),
      query.verification,
      viewerLevel(viewer),
    ];

    // Keyset paging: the order is pinned first, then the sort column, then the
    // ID as a unique tie-breaker, so pages never overlap or skip items (API-8).
    // Relevance leaves pinning out: the best match comes first, pinned or not (#82).
    const pageParams: unknown[] = [];
    let after = '';
    if (query.after && relevance) {
      pageParams.push(query.after.value, query.after.id);
      after = ` AND (${rank} < $8::real OR (${rank} = $8::real AND a.id < $9::uuid))`;
    } else if (query.after) {
      const later = query.direction === 'asc' ? '>' : '<';
      const cast = query.sort === 'title' ? 'text' : 'timestamptz';
      pageParams.push(query.after.isPinned, query.after.value, query.after.id);
      after = ` AND (a.is_pinned < $8 OR (a.is_pinned = $8 AND (${column} ${later} $9::${cast}
        OR (${column} = $9::${cast} AND a.id ${later} $10::uuid))))`;
    }
    const limitIndex = params.length + pageParams.length + 1;

    const [countResult, dataResult] = await Promise.all([
      pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM articles a WHERE ${where}`, params),
      pool.query<ArticleRow & { sort_key: string }>(
        `SELECT
           a.id, a.title, left(a.content, 1000) AS content_preview,
           a.tag_ids, ${resolvedTags('a')} AS tags,
           a.visibility, a.is_pinned, a.is_protected, a.is_verified,
           a.created_at, a.created_by, creator.display_name AS created_by_name,
           a.updated_at, a.modified_by, editor.display_name AS modified_by_name,
           a.version, ${liveThumbnail('a')}, ${sortKeys[query.sort]} AS sort_key
         FROM articles a
         JOIN app_users creator ON creator.user_id = a.created_by
         JOIN app_users editor ON editor.user_id = a.modified_by
         WHERE ${where}${after}
         ORDER BY ${relevance ? '' : 'a.is_pinned DESC, '}${column} ${direction}, a.id ${direction}
         LIMIT $${limitIndex}`,
        [...params, ...pageParams, query.limit + 1],
      ),
    ]);

    const rows = dataResult.rows.slice(0, query.limit);
    const last = rows.at(-1);
    return {
      items: rows.map((row) => ({
        id: row.id,
        title: row.title,
        excerpt: excerpt(row.content_preview ?? ''),
        tags: row.tags,
        visibility: row.visibility,
        isPinned: row.is_pinned,
        isProtected: row.is_protected,
        isVerified: row.is_verified,
        createdAt: iso(row.created_at),
        createdBy: row.created_by,
        createdByName: row.created_by_name,
        modifiedAt: iso(row.updated_at),
        modifiedBy: row.modified_by,
        modifiedByName: row.modified_by_name,
        version: row.version,
        thumbnail: thumbnailUrl(row.thumbnail_image_id),
      })),
      next: dataResult.rows.length > query.limit && last ? { isPinned: last.is_pinned, value: last.sort_key, id: last.id } : null,
      total: Number(countResult.rows[0]?.count ?? 0),
    };
  }

  async get(id: string, viewer: Viewer) {
    const pool = await this.db.pool();
    const result = await pool.query<ArticleRow>(
      `SELECT ${baseSelect}
       FROM articles a
       JOIN app_users creator ON creator.user_id = a.created_by
       JOIN app_users editor ON editor.user_id = a.modified_by
       WHERE a.id = $1
         AND ${visibilityLevelSql('a.visibility')} <= $2::integer`,
      [id, viewerLevel(viewer)],
    );
    return result.rows[0] ? toArticle(result.rows[0]) : null;
  }

  async listRevisions(id: string, viewer: Viewer, page: { limit: number; before: number | null }) {
    const pool = await this.db.pool();
    // A revision is read at its own visibility, like its images (#86, #74): an article whose level was lowered
    // never shows its older, higher-level versions to readers below that level.
    const result = await pool.query<ArticleRevisionRow>(
      `SELECT ${revisionSelect}
       FROM article_revisions r
       JOIN app_users editor ON editor.user_id = r.revised_by
       WHERE r.article_id = $1
         AND ${visibilityLevelSql('r.visibility')} <= $2::integer
         AND ($3::integer IS NULL OR r.version < $3::integer)
       ORDER BY r.version DESC
       LIMIT $4`,
      [id, viewerLevel(viewer), page.before, page.limit],
    );
    return result.rows.map(toRevision);
  }

  async getRevision(id: string, version: number) {
    const pool = await this.db.pool();
    const result = await pool.query<ArticleRevisionRow>(
      `SELECT ${revisionSelect}
       FROM article_revisions r
       JOIN app_users editor ON editor.user_id = r.revised_by
       WHERE r.article_id = $1 AND r.version = $2`,
      [id, version],
    );
    return result.rows[0] ? toRevision(result.rows[0]) : null;
  }

  async create(input: ArticleWrite, actor: Actor) {
    assertDataWrite();
    const pool = await this.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await upsertActor(client, actor);
      await lockTagIds(client, input.tagIds);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO articles (id, title, content, tag_ids, visibility, created_by, modified_by, thumbnail_image_id)
         VALUES ($6, $1, $2, $3::uuid[], $4::jsonb, $5, $5, $7::uuid)
         RETURNING id`,
        [input.title, input.content, input.tagIds, JSON.stringify(input.visibility ?? 'Internal'), actor.sub, randomUUID(), input.thumbnailImageId ?? null],
      );
      await recordRevision(client, inserted.rows[0].id);
      await client.query('COMMIT');
      return (await this.get(inserted.rows[0].id, actor.securityLevel))!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async update(id: string, input: ArticleWrite & { version: number }, actor: Actor) {
    assertDataWrite();
    const pool = await this.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await upsertActor(client, actor);
      await lockTagIds(client, input.tagIds);
      const tagIds = await mergedTagIds(client, id, input.tagIds);
      const updated = await client.query<{ id: string }>(
        `UPDATE articles
         SET title = $1,
             content = $2,
             tag_ids = $3::uuid[],
             visibility = $4::jsonb,
             modified_by = $5,
             updated_at = now(),
             version = version + 1,
             -- Left out, the thumbnail stays: a client that predates it never removes it.
             thumbnail_image_id = CASE WHEN $10::boolean THEN $11::uuid ELSE thumbnail_image_id END
         WHERE id = $6
           AND version = $7
           AND (NOT is_protected OR $8::boolean)
           AND ${visibilityLevelSql('$4::jsonb')} <= $9::integer
           AND ${visibilityLevelSql('visibility')} <= $9::integer
         RETURNING id`,
        [input.title, input.content, tagIds, JSON.stringify(input.visibility ?? 'Internal'), actor.sub, id, input.version, actor.role === 'Moderator', actor.securityLevel,
          input.thumbnailImageId !== undefined, input.thumbnailImageId ?? null],
      );
      if (updated.rows[0]) await recordRevision(client, updated.rows[0].id);
      await client.query('COMMIT');
      return updated.rows[0] ? this.get(updated.rows[0].id, actor.securityLevel) : null;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async setProtection(id: string, isProtected: boolean, version: number, actor: Actor) {
    assertDataWrite();
    const pool = await this.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await upsertActor(client, actor);
      const updated = await client.query<{ id: string }>(
        `UPDATE articles
         SET is_protected = $1,
             modified_by = $2,
             updated_at = now(),
             version = version + 1
         WHERE id = $3 AND version = $4
         RETURNING id`,
        [isProtected, actor.sub, id, version],
      );
      if (updated.rows[0]) await recordRevision(client, updated.rows[0].id);
      await client.query('COMMIT');
      return updated.rows[0] ? this.get(updated.rows[0].id, actor.securityLevel) : null;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async setPinned(id: string, isPinned: boolean, version: number, actor: Actor) {
    assertDataWrite();
    const pool = await this.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await upsertActor(client, actor);
      const updated = await client.query<{ id: string }>(
        `UPDATE articles
         SET is_pinned = $1,
             modified_by = $2,
             updated_at = now(),
             version = version + 1
         WHERE id = $3 AND version = $4
         RETURNING id`,
        [isPinned, actor.sub, id, version],
      );
      if (updated.rows[0]) await recordRevision(client, updated.rows[0].id);
      await client.query('COMMIT');
      return updated.rows[0] ? this.get(updated.rows[0].id, actor.securityLevel) : null;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async setVerified(id: string, isVerified: boolean, version: number, actor: Actor) {
    assertDataWrite();
    const pool = await this.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await upsertActor(client, actor);
      const updated = await client.query<{ id: string }>(
        `UPDATE articles
         SET is_verified = $1,
             modified_by = $2,
             updated_at = now(),
             version = version + 1
         WHERE id = $3 AND version = $4
         RETURNING id`,
        [isVerified, actor.sub, id, version],
      );
      if (updated.rows[0]) await recordRevision(client, updated.rows[0].id);
      await client.query('COMMIT');
      return updated.rows[0] ? this.get(updated.rows[0].id, actor.securityLevel) : null;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async restore(id: string, revisionVersion: number, currentVersion: number, actor: Actor) {
    assertDataWrite();
    const pool = await this.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await upsertActor(client, actor);
      const updated = await client.query<{ id: string }>(
        `UPDATE articles AS a
         SET title = r.title,
             content = r.content,
             tag_ids = r.tag_ids,
             visibility = r.visibility,
             is_pinned = r.is_pinned,
             is_protected = r.is_protected,
             is_verified = r.is_verified,
             thumbnail_image_id = r.thumbnail_image_id,
             modified_by = $4,
             updated_at = now(),
             version = a.version + 1
         FROM article_revisions r
         WHERE a.id = $1
           AND a.version = $3
           AND r.article_id = a.id
           AND r.version = $2
         RETURNING a.id`,
        [id, revisionVersion, currentVersion, actor.sub],
      );
      if (updated.rows[0]) await recordRevision(client, updated.rows[0].id);
      await client.query('COMMIT');
      return updated.rows[0] ? this.get(updated.rows[0].id, actor.securityLevel) : null;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async removeOrphanTag(id: string, tagId: string, version: number, actor: Actor): Promise<OrphanCleanupResult> {
    assertDataWrite();
    const pool = await this.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await upsertActor(client, actor);
      const current = await client.query<{
        version: number;
        has_tag: boolean;
        tag_exists: boolean;
      }>(
        `SELECT
           a.version,
           $2::uuid = ANY(a.tag_ids) AS has_tag,
           EXISTS (SELECT 1 FROM tags catalog WHERE catalog.id = $2::uuid) AS tag_exists
         FROM articles a
         WHERE a.id = $1
         FOR UPDATE`,
        [id, tagId],
      );
      const row = current.rows[0];
      if (!row) {
        await client.query('ROLLBACK');
        return { status: 'not-found' };
      }
      if (row.version !== version) {
        await client.query('ROLLBACK');
        return { status: 'conflict' };
      }
      if (!row.has_tag || row.tag_exists) {
        await client.query('ROLLBACK');
        return { status: 'not-orphan' };
      }
      await client.query(
        `UPDATE articles
         SET tag_ids = array_remove(tag_ids, $2::uuid),
             modified_by = $3,
             updated_at = now(),
             version = version + 1
         WHERE id = $1`,
        [id, tagId, actor.sub],
      );
      await recordRevision(client, id);
      await client.query('COMMIT');
      return { status: 'updated', article: (await this.get(id, actor.securityLevel))! };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async delete(id: string, version: number) {
    assertDataWrite();
    const pool = await this.db.pool();
    const result = await pool.query('DELETE FROM articles WHERE id = $1 AND version = $2', [id, version]);
    return result.rowCount === 1;
  }

  async listTags(search: string) {
    const pool = await this.db.pool();
    const result = await pool.query<CanonicalTag>(
      `SELECT id, name, color
       FROM tags
       WHERE $1 = '' OR name ILIKE '%' || $1 || '%'
       ORDER BY lower(name), id`,
      [search],
    );
    return result.rows;
  }

  async createTag(input: TagWrite) {
    assertDataWrite();
    const pool = await this.db.pool();
    try {
      const result = await pool.query<CanonicalTag>(
        `INSERT INTO tags (id, name, color)
         VALUES ($3, $1, $2)
         RETURNING id, name, color`,
        [input.name, input.color, randomUUID()],
      );
      return result.rows[0];
    } catch (error) {
      if (isUniqueViolation(error)) throw new TagNameConflict();
      throw error;
    }
  }

  async updateTag(id: string, input: TagWrite) {
    assertDataWrite();
    const pool = await this.db.pool();
    try {
      const result = await pool.query<CanonicalTag>(
        `UPDATE tags
         SET name = $2, color = $3, updated_at = now()
         WHERE id = $1
         RETURNING id, name, color`,
        [id, input.name, input.color],
      );
      return result.rows[0] ?? null;
    } catch (error) {
      if (isUniqueViolation(error)) throw new TagNameConflict();
      throw error;
    }
  }

  async deleteTag(id: string) {
    assertDataWrite();
    const pool = await this.db.pool();
    const result = await pool.query('DELETE FROM tags WHERE id = $1', [id]);
    return result.rowCount === 1;
  }

  async listTagOrphans(): Promise<TagOrphan[]> {
    const pool = await this.db.pool();
    const result = await pool.query<{
      article_id: string;
      article_title: string;
      version: number;
      missing_tag_ids: string[];
    }>(
      `SELECT
         a.id AS article_id,
         a.title AS article_title,
         a.version,
         array_agg(stored.id ORDER BY stored.position) AS missing_tag_ids
       FROM articles a
       CROSS JOIN LATERAL unnest(a.tag_ids) WITH ORDINALITY AS stored(id, position)
       LEFT JOIN tags catalog ON catalog.id = stored.id
       WHERE catalog.id IS NULL
       GROUP BY a.id, a.title, a.version
       ORDER BY lower(a.title), a.id`,
    );
    return result.rows.map((row) => ({
      articleId: row.article_id,
      articleTitle: row.article_title,
      version: row.version,
      missingTagIds: row.missing_tag_ids,
    }));
  }
}
