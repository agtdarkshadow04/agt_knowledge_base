import type { Database } from '../db.js';
import { assertDataWrite } from '../dataWrite.js';
import { HttpError } from '../http.js';
import { visibilityLevelSql } from './articles.js';

/**
 * The SQL of article feedback (#88, SRV-4): one "Was this helpful?" answer per
 * member and article. Every query takes the member's security level, so no one
 * answers for, or counts, an article they cannot read. Writes call
 * `assertDataWrite()` (BAK-8).
 */

export type VoteValue = 'yes' | 'no';

export interface FeedbackRow {
  id: string;
  title: string;
  yes: number;
  no: number;
}

/** API-8: the opaque cursor of the feedback list, the position after its last item. */
function encodeFeedbackCursor(row: FeedbackRow) {
  return Buffer.from(JSON.stringify(['feedback', row.no, row.yes, row.id]), 'utf8').toString('base64url');
}

function decodeFeedbackCursor(cursor: string): { no: number; yes: number; id: string } | null {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(value) && value.length === 4 && value[0] === 'feedback'
      && Number.isSafeInteger(value[1]) && value[1] >= 0 && Number.isSafeInteger(value[2]) && value[2] >= 0
      && typeof value[3] === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value[3])) {
      return { no: value[1], yes: value[2], id: value[3] };
    }
  } catch {
    // Not base64url JSON: refused below.
  }
  throw new HttpError(400, 'invalid_request', 'The cursor is not valid for this list. Start again from the first page.');
}

/** The article `a` is readable at the security level in parameter `level`. */
const readableAt = (level: string) => `${visibilityLevelSql('a.visibility')} <= ${level}::integer`;
const readable = readableAt('$2');

/** An answer written while its article or member is being deleted: the row it names is gone (`23503`). */
const isMissingReference = (error: unknown) => (error as { code?: unknown } | null)?.code === '23503';

export class PostgresVoteRepository {
  constructor(private readonly db: Pick<Database, 'pool'>) {}

  /** The member's answer for an article they may read: `null` without one, `undefined` when the article is not readable. */
  async get(articleId: string, level: number, userId: string): Promise<VoteValue | null | undefined> {
    const pool = await this.db.pool();
    const result = await pool.query<{ value: VoteValue | null }>(
      `SELECT v.value FROM articles a
       LEFT JOIN article_votes v ON v.article_id = a.id AND v.user_id = $3::uuid
       WHERE a.id = $1::uuid AND ${readable}`,
      [articleId, level, userId],
    );
    return result.rows.length ? result.rows[0]!.value : undefined;
  }

  /** Sets the member's answer; `false` when the article is not readable. */
  async set(articleId: string, level: number, userId: string, value: VoteValue) {
    assertDataWrite();
    const pool = await this.db.pool();
    const result = await pool.query(
      `INSERT INTO article_votes (article_id, user_id, value)
       SELECT a.id, $3::uuid, $4 FROM articles a WHERE a.id = $1::uuid AND ${readable}
       ON CONFLICT (article_id, user_id) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
         WHERE article_votes.value IS DISTINCT FROM EXCLUDED.value
       RETURNING 1`,
      [articleId, level, userId, value],
    ).catch((error: unknown) => {
      if (isMissingReference(error)) return null;
      throw error;
    });
    if (!result) return false;
    if (result.rowCount) return true;
    // An unchanged answer updates nothing: still a success while the article is readable.
    return (await this.get(articleId, level, userId)) !== undefined;
  }

  /** Takes the member's answer back; `false` when the article is not readable. */
  async clear(articleId: string, level: number, userId: string) {
    assertDataWrite();
    const pool = await this.db.pool();
    const result = await pool.query<{ readable: boolean }>(
      `WITH article AS (SELECT a.id FROM articles a WHERE a.id = $1::uuid AND ${readable}),
            removed AS (DELETE FROM article_votes WHERE article_id IN (SELECT id FROM article) AND user_id = $3::uuid)
       SELECT EXISTS (SELECT 1 FROM article) AS readable`,
      [articleId, level, userId],
    );
    return result.rows[0]?.readable ?? false;
  }

  /**
   * The articles at most at `level` that have answers, with their counts: most
   * No first, then fewest Yes, then by ID, `limit` at a time (API-8). Voters
   * are never listed.
   */
  async feedback(query: { level: number; limit: number; cursor: string }) {
    const after = decodeFeedbackCursor(query.cursor);
    const pool = await this.db.pool();
    const result = await pool.query<FeedbackRow>(
      `SELECT * FROM (
         SELECT a.id, a.title,
                count(*) FILTER (WHERE v.value = 'yes')::int AS yes,
                count(*) FILTER (WHERE v.value = 'no')::int AS no
         FROM articles a
         JOIN article_votes v ON v.article_id = a.id
         WHERE ${readableAt('$1')}
         GROUP BY a.id, a.title
       ) counts
       WHERE $2::integer IS NULL OR (counts.no < $2 OR (counts.no = $2 AND (counts.yes > $3 OR (counts.yes = $3 AND counts.id > $4::uuid))))
       ORDER BY counts.no DESC, counts.yes ASC, counts.id ASC
       LIMIT $5`,
      [query.level, after?.no ?? null, after?.yes ?? null, after?.id ?? null, query.limit + 1],
    );
    const items = result.rows.slice(0, query.limit);
    const last = items.at(-1);
    return { items, nextCursor: result.rows.length > query.limit && last ? encodeFeedbackCursor(last) : null };
  }
}
