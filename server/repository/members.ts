import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { AppContext } from '../context.js';
import { HttpError } from '../http.js';
import { fieldError } from '../../src/lib/errors.js';
import { type AdminStats, type LocalUserRecord, type Role, type SecurityLevel } from '../domain.js';
import { hashPassword, parseHash } from '../passwords.js';
import { assertDataWrite } from '../dataWrite.js';
import { withTransaction } from '../db.js';

interface LocalUserRow {
  id: string;
  username: string | null;
  auth_source: 'local' | 'agt_iam';
  iam_traveller_id: string | null;
  iam_traveller_name: string | null;
  iam_permission: string | null;
  display_name: string;
  email: string | null;
  role: Role;
  security_level: SecurityLevel;
  is_active: boolean;
  session_version: number;
  password_hash: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

/** `password_hash` is read only to tell whether it can still verify; it never leaves `toUser()`. */
const userColumns = `
  id, username, display_name, email, role, security_level, is_active,
  session_version, created_at, updated_at, password_hash,
  auth_source, iam_traveller_id, iam_traveller_name, iam_permission
`;

function iso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toUser(row: LocalUserRow): LocalUserRecord {
  return {
    id: row.id,
    username: row.username ?? row.iam_traveller_name ?? '',
    displayName: row.display_name,
    email: row.email ?? undefined,
    role: row.role,
    securityLevel: row.security_level,
    isActive: row.is_active,
    authSource: row.auth_source,
    // A hash that fails the AUTH-2 format check, such as the 1.x profile removed in 3.0.0, can never verify (#66).
    passwordResetRequired: row.auth_source === 'local' && (row.password_hash === null || parseHash(row.password_hash) === null),
    ...(row.iam_traveller_id === null ? {} : { agtTravellerId: row.iam_traveller_id }),
    ...(row.iam_permission === null ? {} : { iamPermission: row.iam_permission }),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

/** AGT IAM owns an AGT member's name, role and password (issue #30). */
function managedByIam(): never {
  throw new HttpError(409, 'managed_by_iam', 'This member signs in with their AGT account; only AGT IAM can change their name, role or password.');
}

function isUniqueViolation(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

/**
 * A taken username or email address. The deprecated `/api/admin/users` routes answer `409 conflict`; the field
 * error says which one, so the `/api/admin/members` routes answer `400 validation_failed` with the field code
 * `duplicate` instead (spec MEM-3, `duplicateField()`).
 */
function conflictFrom(error: unknown): never {
  if (isUniqueViolation(error)) {
    const field = (error as { constraint?: string }).constraint === 'local_users_email_key' ? 'email' : 'username';
    const message = field === 'email' ? 'That email address is already in use.' : 'That username is already in use.';
    throw new HttpError(409, 'conflict', 'That username or email address is already in use.', {
      fields: [fieldError(field, 'duplicate', message)],
    });
  }
  throw error;
}

/** The `400 validation_failed` with field code `duplicate` of spec MEM-3, for a taken username or email address. */
export function duplicateField(error: unknown): never {
  if (error instanceof HttpError && error.error === 'conflict' && error.fields?.[0]?.code === 'duplicate') {
    throw new HttpError(400, 'validation_failed', error.fields[0].message, { fields: error.fields });
  }
  throw error;
}

/** API-8: the opaque cursor of the newest-first members list, the position after its last item. */
function encodeMemberCursor(createdAt: string, id: string) {
  return Buffer.from(JSON.stringify([createdAt, id]), 'utf8').toString('base64url');
}

function decodeMemberCursor(cursor: string): { createdAt: string; id: string } | null {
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

async function lockedUser(client: pg.PoolClient, id: string) {
  const result = await client.query<LocalUserRow>(
    `SELECT ${userColumns} FROM local_users WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!result.rows[0]) throw new HttpError(404, 'not_found', 'User not found.');
  return result.rows[0];
}

/** Member accounts (`local_users`) and the dashboard statistics: their SQL (SRV-4). */
export class MemberRepository {
  constructor(private readonly context: Pick<AppContext, 'db'>) {}

  async listUsers(query: {
    search: string;
    role: 'all' | Role;
    active: 'all' | 'active' | 'inactive';
    page: number;
    pageSize: number;
  }) {
    const pool = await this.context.db.pool();
    const conditions = [
      `($1 = '' OR username ILIKE '%' || $1 || '%' OR iam_traveller_name ILIKE '%' || $1 || '%' OR display_name ILIKE '%' || $1 || '%' OR email ILIKE '%' || $1 || '%')`,
      `($2 = 'all' OR role = $2)`,
      `($3 = 'all' OR ($3 = 'active' AND is_active) OR ($3 = 'inactive' AND NOT is_active))`,
    ];
    const params = [query.search, query.role, query.active];
    const offset = (query.page - 1) * query.pageSize;
    const [countResult, usersResult] = await Promise.all([
      pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM local_users WHERE ${conditions.join(' AND ')}`, params),
      pool.query<LocalUserRow>(
        `SELECT ${userColumns}
         FROM local_users
         WHERE ${conditions.join(' AND ')}
         ORDER BY lower(coalesce(username, iam_traveller_name)), id
         LIMIT $4 OFFSET $5`,
        [...params, query.pageSize, offset],
      ),
    ]);
    const total = Number(countResult.rows[0]?.count ?? 0);
    return {
      items: usersResult.rows.map(toUser),
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    };
  }

  /**
   * The Members tab's list (spec MEM-7): newest first, `limit` at a time, with an opaque cursor (API-8). `q`
   * searches usernames, Traveller Names, display names and email addresses.
   */
  async listMembers(query: { q: string; role: 'all' | Role; active: 'all' | 'active' | 'inactive'; limit: number; cursor: string }) {
    const after = decodeMemberCursor(query.cursor);
    const pool = await this.context.db.pool();
    // The cursor keeps created_at as PostgreSQL's own text, microseconds included, so no row is skipped.
    const result = await pool.query<LocalUserRow & { cursor_at: string }>(
      `SELECT ${userColumns}, created_at::text AS cursor_at
       FROM local_users
       WHERE ($1 = '' OR username ILIKE '%' || $1 || '%' OR iam_traveller_name ILIKE '%' || $1 || '%' OR display_name ILIKE '%' || $1 || '%' OR email ILIKE '%' || $1 || '%')
         AND ($2 = 'all' OR role = $2)
         AND ($3 = 'all' OR ($3 = 'active' AND is_active) OR ($3 = 'inactive' AND NOT is_active))
         AND ($4::text IS NULL OR (created_at, id) < ($4::timestamptz, $5::uuid))
       ORDER BY created_at DESC, id DESC
       LIMIT $6`,
      [query.q, query.role, query.active, after?.createdAt ?? null, after?.id ?? null, query.limit + 1],
    );
    const rows = result.rows.slice(0, query.limit);
    const last = rows.at(-1);
    return {
      items: rows.map(toUser),
      nextCursor: result.rows.length > query.limit && last ? encodeMemberCursor(last.cursor_at, last.id) : null,
    };
  }

  /** One member, or `404 not_found`. */
  async getUser(id: string) {
    const pool = await this.context.db.pool();
    const row = (await pool.query<LocalUserRow>(`SELECT ${userColumns} FROM local_users WHERE id = $1`, [id])).rows[0];
    if (!row) throw new HttpError(404, 'not_found', 'User not found.');
    return toUser(row);
  }

  async createUser(input: {
    username: string;
    displayName: string;
    email?: string;
    role: Role;
    /** Public (0) unless the Admin chooses another (#70). */
    securityLevel?: SecurityLevel;
    password: string;
  }) {
    assertDataWrite();
    const passwordHash = await hashPassword(input.password);
    const pool = await this.context.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query<LocalUserRow>(
        `INSERT INTO local_users (id, username, password_hash, display_name, email, role, security_level)
         VALUES ($6, $1, $2, $3, $4, $5, $7)
         RETURNING ${userColumns}`,
        [input.username, passwordHash, input.displayName, input.email ?? null, input.role, randomUUID(), input.securityLevel ?? 0],
      );
      await client.query('COMMIT');
      return toUser(result.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      conflictFrom(error);
    } finally {
      client.release();
    }
  }

  /** How a member signs in, or `404` when there is no such member. */
  async authSource(id: string): Promise<'local' | 'agt_iam'> {
    const pool = await this.context.db.pool();
    const row = (await pool.query<{ auth_source: 'local' | 'agt_iam' }>('SELECT auth_source FROM local_users WHERE id = $1', [id])).rows[0];
    if (!row) throw new HttpError(404, 'not_found', 'User not found.');
    return row.auth_source;
  }

  /**
   * Replaces an AGT IAM member: only `isActive` can change. The other fields
   * must repeat the current values (a left-out `securityLevel` counts as
   * unchanged), or the request is refused with `409 managed_by_iam`: AGT IAM
   * owns the name, role and security level (#70). Deactivation ends the
   * member's sessions (AUTH-4).
   */
  async updateIamUser(id: string, input: {
    username: string;
    displayName: string;
    email?: string;
    role: string;
    securityLevel?: number;
    isActive: boolean;
  }) {
    assertDataWrite();
    return withTransaction(await this.context.db.pool(), async (client) => {
      const current = await lockedUser(client, id);
      if (current.auth_source !== 'agt_iam') throw new HttpError(409, 'conflict', 'The member changed. Reload and try again.');
      if (input.username !== current.iam_traveller_name || input.displayName !== current.display_name
        || input.role !== current.role || (input.email ?? null) !== current.email
        || (input.securityLevel !== undefined && input.securityLevel !== current.security_level)) managedByIam();
      const result = await client.query<LocalUserRow>(
        `UPDATE local_users
         SET is_active = $2,
             session_version = session_version + CASE WHEN is_active <> $2 THEN 1 ELSE 0 END,
             updated_at = now()
         WHERE id = $1
         RETURNING ${userColumns}`,
        [id, input.isActive],
      );
      if (current.is_active !== input.isActive) await client.query('DELETE FROM member_sessions WHERE user_id = $1', [id]);
      return toUser(result.rows[0]);
    });
  }

  async updateUser(id: string, input: {
    username: string;
    displayName: string;
    email?: string;
    role: Role;
    /** Left out: the current level stays (#70). */
    securityLevel?: SecurityLevel;
    isActive: boolean;
  }) {
    assertDataWrite();
    const pool = await this.context.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const current = await lockedUser(client, id);
      if (current.auth_source === 'agt_iam') managedByIam();
      const securityLevel = input.securityLevel ?? current.security_level;
      const securityChanged = current.role !== input.role || current.is_active !== input.isActive || current.security_level !== securityLevel;
      const result = await client.query<LocalUserRow>(
        `UPDATE local_users
         SET username = $2,
             display_name = $3,
             email = $4,
             role = $5,
             is_active = $6,
             security_level = $8,
             session_version = session_version + CASE WHEN $7 THEN 1 ELSE 0 END,
             updated_at = now()
         WHERE id = $1
         RETURNING ${userColumns}`,
        [id, input.username, input.displayName, input.email ?? null, input.role, input.isActive, securityChanged, securityLevel],
      );
      // A role or security level change, or a deactivation, ends every session of that member (AUTH-4, #70).
      if (securityChanged) await client.query('DELETE FROM member_sessions WHERE user_id = $1', [id]);
      await client.query('COMMIT');
      return toUser(result.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      conflictFrom(error);
    } finally {
      client.release();
    }
  }

  async setPassword(id: string, password: string) {
    assertDataWrite();
    const passwordHash = await hashPassword(password);
    const pool = await this.context.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if ((await lockedUser(client, id)).auth_source === 'agt_iam') managedByIam();
      const result = await client.query<LocalUserRow>(
        `UPDATE local_users
         SET password_hash = $2, session_version = session_version + 1, updated_at = now()
         WHERE id = $1
         RETURNING ${userColumns}`,
        [id, passwordHash],
      );
      await client.query('DELETE FROM member_sessions WHERE user_id = $1', [id]);
      await client.query('COMMIT');
      return toUser(result.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Signs a member out on every device without deactivating them (#79), or `404 not_found`. Only session rows
   * change, so it is not a data write (BAK-8).
   */
  async signOut(id: string) {
    const pool = await this.context.db.pool();
    const result = await pool.query<{ found: boolean }>(
      `WITH member AS (SELECT id FROM local_users WHERE id = $1),
            ended AS (DELETE FROM member_sessions WHERE user_id IN (SELECT id FROM member))
       SELECT EXISTS (SELECT 1 FROM member) AS found`,
      [id],
    );
    if (!result.rows[0]?.found) throw new HttpError(404, 'not_found', 'User not found.');
  }

  async deleteUser(id: string) {
    assertDataWrite();
    const pool = await this.context.db.pool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await lockedUser(client, id);
      // UPL-1: the member's uploads stay, with `uploader_type` 'member' and no uploader.
      await client.query('UPDATE article_images SET uploaded_by = NULL, updated_at = now() WHERE uploaded_by = $1::text', [id]);
      await client.query('DELETE FROM local_users WHERE id = $1', [id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getStats(): Promise<AdminStats> {
    const pool = await this.context.db.pool();
    const result = await pool.query<Record<keyof AdminStats, string>>(`
      SELECT
        (SELECT count(*) FROM articles)::text AS "totalArticles",
        (SELECT count(*) FROM articles WHERE visibility IN ('"Public"'::jsonb, '0'::jsonb))::text AS "publicArticles",
        (SELECT count(*) FROM articles WHERE visibility IN ('"Internal"'::jsonb, '1'::jsonb))::text AS "internalArticles",
        (SELECT count(*) FROM articles WHERE visibility IN ('"Admin"'::jsonb, '2'::jsonb, '3'::jsonb, '4'::jsonb, '5'::jsonb))::text AS "adminArticles",
        (SELECT count(*) FROM articles WHERE is_pinned)::text AS "pinnedArticles",
        (SELECT count(*) FROM articles WHERE is_protected)::text AS "protectedArticles",
        (SELECT count(*) FROM articles WHERE is_verified)::text AS "verifiedArticles",
        (SELECT count(*) FROM article_revisions)::text AS "articleRevisions",
        (SELECT count(*) FROM tags)::text AS "canonicalTags",
        (SELECT count(*)
         FROM articles a
         CROSS JOIN LATERAL unnest(a.tag_ids) stored(id)
         LEFT JOIN tags catalog ON catalog.id = stored.id
         WHERE catalog.id IS NULL)::text AS "orphanedTagReferences"
    `);
    const row = result.rows[0];
    return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)])) as unknown as AdminStats;
  }
}
