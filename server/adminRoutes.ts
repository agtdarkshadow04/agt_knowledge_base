import { MemberRepository, duplicateField } from './repository/members.js';
import { json, noContent, parseBody, pathId } from './api-response.js';
import { ArticleService } from './article-service.js';
import { requireAdminSession } from './auth.js';
import { BackupService, type BackupServiceOptions } from './backup.js';
import { auditColumns, decodeLogCursor, encodeLogCursor, exportFileName, exportStream, serverColumns } from './logs.js';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { AdminImageService } from './images.js';
import { adminSessionExpiry } from './repository/sessions.js';
import { HttpError, invalidField } from './http.js';
import { PostgresArticleRepository } from './repository/articles.js';
import type { AppContext } from './context.js';
import type { ApiRequest, ApiResponse } from './routes.js';
import { SettingsService, type SettingsWrite } from './settings-service.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { adminSessionCookie, clearedCookie, hashSessionToken, memberSessionCookie, sessionCookie, type AdminAuthService, type MemberAuthService } from './session.js';
import {
  parseAdminImageListQuery,
  parseAdminPasswordWrite,
  parseAdminUserCreate,
  parseAdminIamUserUpdate,
  parseAdminUserUpdate,
  parseListQuery,
  parseMemberListQuery,
  parseMemberUpdate,
  parseAuditLogQuery,
  parseExportFormat,
  parseServerLogQuery,
  parseUserListQuery,
} from '../src/lib/validation.js';

/** Header every state-changing request to the admin, setup and member API must carry (SEC-5, NAME-3). */
export const csrfHeader = 'x-agt-request';

export interface AuthenticationHookOptions {
  adminAuth: Pick<AdminAuthService, 'session'>;
  memberAuth: Pick<MemberAuthService, 'session'> & Partial<Pick<MemberAuthService, 'authenticate'>>;
  /** Whether cookies get the Secure attribute for this request (`session.secureCookie`). */
  secureCookie(request: FastifyRequest): boolean;
}

/**
 * The one `onRequest` hook that authenticates API requests (AUTH-9). It runs
 * before the body is read, so anonymous clients cannot make the server buffer
 * large bodies:
 * - a state-changing request to `/api/admin/*`, `/api/setup` or a member route
 *   without `x-agt-request: 1` gets `403 csrf` (SEC-5);
 * - every `/api/admin/*` route except login needs the Admin session cookie, and
 *   every member route the member session cookie (`401 unauthorized`). Neither
 *   cookie is ever accepted in place of the other (AUTH-1 deviation).
 * Rate limits (SEC-7) run right after it, as route hooks of `@fastify/rate-limit`.
 */
export function authenticationHook(options: AuthenticationHookOptions) {
  /** The member of a session; a remembered session that renews sends its cookie again with the new Max-Age (MEM-11). */
  async function member(token: string | undefined, request: FastifyRequest, reply: FastifyReply) {
    if (!options.memberAuth.authenticate) return options.memberAuth.session(token);
    const result = await options.memberAuth.authenticate(token);
    // Signing out clears the cookie anyway.
    if (result?.renewedUntil && token && request.routeOptions.config.apiRoute?.handlerKey !== 'POST /api/member/logout') {
      reply.header('set-cookie', sessionCookie(memberSessionCookie, token, result.renewedUntil, options.secureCookie(request)));
    }
    return result?.member ?? null;
  }

  return async function authenticate(request: FastifyRequest, reply: FastifyReply) {
    const route = request.routeOptions.config.apiRoute;
    if (!route) return;
    // The router lets a last path parameter be empty (`/articles/`); the route table does not.
    if (Object.values(request.params as Record<string, string>).some((value) => value === '')) {
      throw new HttpError(404, 'not_found', 'Route not found.');
    }
    if (route.csrf && request.headers[csrfHeader] !== '1') {
      throw new HttpError(403, 'csrf', `Requests that change data must include the ${csrfHeader}: 1 header.`);
    }
    if (route.auth === 'none') return;
    // The BAK-11 recovery session was recognised at admission; the restored sessions table is never consulted.
    if (route.auth === 'admin' && request.admission?.recovery) return;
    if (route.auth === 'viewer') {
      // A visitor, unless a valid member cookie came along; the Admin cookie is never read here.
      const token = request.cookies[memberSessionCookie];
      if (!token) return;
      request.sessionToken = token;
      request.member = await member(token, request, reply);
      if (!request.member) reply.header('set-cookie', clearedCookie(memberSessionCookie, options.secureCookie(request)));
      return;
    }
    const cookie = route.auth === 'admin' ? adminSessionCookie : memberSessionCookie;
    const token = request.cookies[cookie];
    request.sessionToken = token;
    if (route.auth === 'admin') request.admin = await options.adminAuth.session(token);
    else request.member = await member(token, request, reply);
    if (route.auth === 'admin' ? request.admin : request.member) return;
    // An unknown or expired session cookie is cleared so the browser stops sending it.
    if (token) reply.header('set-cookie', clearedCookie(cookie, options.secureCookie(request)));
    throw new HttpError(401, 'unauthorized', route.auth === 'admin' ? 'Admin sign-in is required.' : 'Sign-in is required.');
  };
}

/**
 * Routes of the admin panel. `authenticationHook` has already verified the
 * Admin session cookie and CSRF header; `requireAdminSession` re-checks that a
 * session is attached so these routes never run without one. Member sessions
 * play no part here, and no member `Actor` is ever set.
 */

const userId = (request: ApiRequest) => pathId(request, 'userId', 'user');
const memberId = (request: ApiRequest) => pathId(request, 'id', 'user');

function restoreAction(request: ApiRequest) {
  const action = request.upload?.action;
  if (action !== 'preview' && action !== 'restore') {
    throw invalidField('action', 'not_allowed', 'The action field must be preview or restore.');
  }
  return action;
}

/** A log cursor, or `400 invalid_request` for a malformed one (API-8). */
function logCursor(cursor: string) {
  if (!cursor) return null;
  const decoded = decodeLogCursor(cursor);
  if (!decoded) throw new HttpError(400, 'invalid_request', 'The cursor is not valid for this list. Start again from the first page.');
  return decoded;
}

/** One page from `limit + 1` rows: the extra row only says there is a next page. */
function page<Entry extends { at: Date; id: string }>(rows: Entry[], limit: number) {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? encodeLogCursor(items.at(-1)!) : null };
}

export type AdminRequestHandler = (request: ApiRequest) => Promise<ApiResponse>;

/** Builds the admin route dispatcher. Errors are thrown for the app's error handler (SRV-5). */
export function createAdminRequestHandler(
  context: Pick<AppContext, 'config' | 'configFile' | 'db' | 'version' | 'operations' | 'toolPath' | 'logs'>,
  options: {
    backupLog?: { info(message: string): void; warn(message: string): void; error(message: string): void };
    /** `BackupService` options other than the log, for tests (a tool runner that pauses or fails). */
    backup?: Omit<BackupServiceOptions, 'log'>;
  } = {},
): AdminRequestHandler {
  const articleService = new ArticleService(new PostgresArticleRepository(context.db));
  const members = new MemberRepository(context);
  const settingsService = new SettingsService(context);
  const backupService = new BackupService(context, settingsService, { ...options.backup, log: options.backupLog });
  const images = new AdminImageService(context);

  return async function handleAdminRequest(request: ApiRequest): Promise<ApiResponse> {
    requireAdminSession(request);
    switch (request.routeKey) {
      // The Members tab (spec MEM-7).
      case 'GET /api/admin/members':
        return json(200, await members.listMembers(parseMemberListQuery(request.query)));
      case 'POST /api/admin/members': {
        const member = await members.createUser(parseAdminUserCreate(parseBody(request))).catch(duplicateField);
        return json(201, { member, notices: [] });
      }
      case 'PUT /api/admin/members/{id}': {
        const id = memberId(request);
        const input = parseMemberUpdate(parseBody(request));
        const current = await members.getUser(id);
        // A left-out field keeps its value; an empty email removes the address.
        const email = input.email === undefined ? current.email : input.email || undefined;
        const replacement = {
          username: input.username ?? current.username,
          displayName: input.displayName ?? current.displayName,
          email,
          role: input.role,
          securityLevel: input.securityLevel,
          isActive: input.isActive,
        };
        // AGT IAM owns an AGT member's name, role and security level; only isActive can change (IAM-8).
        const member = current.authSource === 'agt_iam'
          ? await members.updateIamUser(id, replacement)
          : await members.updateUser(id, replacement).catch(duplicateField);
        return json(200, { member, notices: [] });
      }
      case 'POST /api/admin/members/{id}/password':
        return json(200, await members.setPassword(memberId(request), parseAdminPasswordWrite(parseBody(request)).password));
      case 'POST /api/admin/members/{id}/logout':
        await members.signOut(memberId(request));
        return noContent();
      case 'DELETE /api/admin/members/{id}':
        await members.deleteUser(memberId(request));
        return noContent();
      // The deprecated 2.x paths (VER-10), with their own responses.
      case 'GET /api/admin/users':
        return json(200, await members.listUsers(parseUserListQuery(request.query)));
      case 'POST /api/admin/users':
        return json(201, await members.createUser(parseAdminUserCreate(parseBody(request))));
      case 'PUT /api/admin/users/{userId}': {
        const id = userId(request);
        // AGT IAM owns an AGT member's name and role; only isActive can change.
        if (await members.authSource(id) === 'agt_iam') return json(200, await members.updateIamUser(id, parseAdminIamUserUpdate(parseBody(request))));
        return json(200, await members.updateUser(id, parseAdminUserUpdate(parseBody(request))));
      }
      case 'PUT /api/admin/users/{userId}/password':
        await members.setPassword(userId(request), parseAdminPasswordWrite(parseBody(request)).password);
        return noContent();
      case 'DELETE /api/admin/users/{userId}':
        await members.deleteUser(userId(request));
        return noContent();
      // The Images tab (spec UPL-4). UPL-6: the hook audits the DELETE and POST routes only.
      case 'GET /api/admin/images':
        return json(200, await images.list(parseAdminImageListQuery(request.query)));
      case 'GET /api/admin/images/summary':
        return json(200, await images.summary());
      case 'GET /api/admin/images/{id}/file': {
        const { image, path } = await images.file(request.pathParameters.id ?? '');
        return {
          statusCode: 200,
          // SEC-9, as GET /api/images/{id}: the detected type, inline, never cached (SEC-3).
          headers: { 'content-type': image.mimeType, 'content-disposition': 'inline', 'content-length': String(image.sizeBytes) },
          body: createReadStream(path),
        };
      }
      case 'DELETE /api/admin/images/{id}': {
        const image = await images.delete(request.pathParameters.id ?? '');
        // LOG-14: the upload's ID, type, size and use count, never its contents.
        return { ...noContent(), audit: { targetType: 'image', targetId: image.id, details: { mimeType: image.mimeType, sizeBytes: image.sizeBytes, useCount: image.useCount } } };
      }
      case 'POST /api/admin/images/cleanup': {
        const result = await images.cleanUp();
        return { ...json(200, result), audit: { targetType: 'image', details: result } };
      }
      case 'GET /api/admin/stats':
        return json(200, await members.getStats());
      case 'GET /api/admin/articles':
        return json(200, await articleService.listAll(parseListQuery(request.query)));
      case 'GET /api/admin/settings':
        return json(200, await settingsService.getAdminView());
      case 'PUT /api/admin/settings': {
        // LOG-14: each changed key with its old and new value.
        const { view, changes } = await settingsService.updateWithChanges(parseBody(request) as SettingsWrite);
        return { ...json(200, view), audit: { details: { changes } } };
      }
      case 'GET /api/admin/backup': {
        const backup = await backupService.backup();
        return {
          statusCode: 200,
          headers: {
            'content-type': 'application/zip',
            'content-disposition': `attachment; filename="${backup.filename}"`,
            'content-length': String(backup.size),
          },
          body: backup.stream,
          audit: { details: { filename: backup.filename, size: backup.size } },
        };
      }
      case 'POST /api/admin/restore': {
        const action = restoreAction(request);
        const upload = request.upload;
        if (!upload) throw new HttpError(400, 'file_required', 'Upload a backup archive as the backup file.');
        const size = (await stat(upload.file)).size;
        if (action === 'preview') {
          const preview = await backupService.preview(upload.file);
          return { ...json(200, preview), audit: { details: { action, size, schemaVersion: preview.schemaVersion.backup, counts: preview.counts } } };
        }
        // BAK-11: the restoring Admin's session becomes the recovery session.
        const token = request.sessionToken ?? '';
        const tokenHash = hashSessionToken(token);
        const recovery = context.operations.state === 'restore_failed';
        const expiresAt = recovery ? new Date(0) : await adminSessionExpiry(await context.db.pool(), tokenHash);
        if (!expiresAt) throw new HttpError(401, 'unauthorized', 'Admin sign-in is required.');
        const report = await backupService.restore(upload.file, { tokenHash, username: request.admin!.username, expiresAt }, recovery);
        return {
          ...json(200, report),
          endsAdminSession: true,
          audit: { details: { action, size, schemaVersion: report.schemaVersion.backup, counts: report.counts, preRestoreBackup: report.preRestoreBackup } },
        };
      }
      case 'GET /api/admin/logs/server': {
        const query = parseServerLogQuery(request.query);
        const items = await context.logs.listServer(query, logCursor(query.cursor), query.limit + 1);
        return json(200, page(items, query.limit));
      }
      case 'GET /api/admin/logs/audit': {
        const query = parseAuditLogQuery(request.query);
        const items = await context.logs.listAudit(query, logCursor(query.cursor), query.limit + 1);
        return json(200, page(items, query.limit));
      }
      case 'GET /api/admin/logs/server/export':
      case 'GET /api/admin/logs/audit/export': {
        const log = request.routeKey.includes('/server/') ? 'server' : 'audit';
        const format = parseExportFormat(request.query);
        const filters = log === 'server' ? parseServerLogQuery(request.query) : parseAuditLogQuery(request.query);
        const { limit: _limit, cursor: _cursor, ...appliedFilters } = filters;
        const stream = log === 'server'
          ? exportStream((after, limit) => context.logs.listServer(filters, after, limit), format, serverColumns)
          : exportStream((after, limit) => context.logs.listAudit(filters, after, limit), format, auditColumns);
        return {
          statusCode: 200,
          headers: {
            'content-type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
            'content-disposition': `attachment; filename="${exportFileName(log, format, new Date())}"`,
          },
          body: stream,
          audit: { details: { format, filters: appliedFilters } },
        };
      }
      case 'GET /api/admin/logs/server/summary':
        return json(200, await context.logs.summary());
      case 'POST /api/admin/logs/server/seen':
        await context.logs.markSeen();
        return noContent();
      case 'DELETE /api/admin/logs/server': {
        const deleted = await context.logs.clearServer();
        return { ...noContent(), audit: { details: { deleted } } };
      }
      default:
        throw new HttpError(404, 'not_found', 'Route not found.');
    }
  };
}
