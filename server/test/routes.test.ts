import { asDataWrite } from '../dataWrite.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { buildApp } from '../app.js';
import { apiRoutes, routeKeys } from '../routes.js';
import { assertMatches, fakeDatabase, testContext } from './helpers.js';

// Routes answered by the app (app.ts) itself rather than by a handler.
const serverRoutes = [
  'GET /api/health',
  'POST /api/member/login',
  'POST /api/member/iam/login',
  'POST /api/member/logout',
  'GET /api/member/session',
  'POST /api/member/password',
  'GET /api/setup/status',
  'POST /api/setup',
  'POST /api/admin/login',
  'POST /api/admin/logout',
  'GET /api/admin/session',
  'POST /api/admin/password',
];

// Public reads, served by app.ts's own dispatcher before the member routes (REPO-1).
const publicRoutes = [
  'GET /api/settings/public',
  'GET /api/articles',
  'GET /api/articles/{id}',
  'GET /api/tags',
  'GET /api/images/{id}',
];

const articleId = '00000000-0000-4000-8000-000000000001';
const tagId = '10000000-0000-4000-8000-000000000001';

function handledRoutes(file: string) {
  const source = readFileSync(file, 'utf8');
  return [...source.matchAll(/case '([A-Z]+ [^']+)':/g)].map((found) => found[1]);
}

interface Routed {
  status: number;
  routeKey: string | undefined;
  params: Record<string, string>;
  body: Record<string, unknown>;
}

/**
 * Sends an unauthenticated request through the real Fastify app and reports
 * which route-table entry it matched and how the app answered. Handlers are
 * replaced by stubs and the database answers every query with no rows.
 */
async function route(method: string, url: string): Promise<Routed> {
  const pool = { query: async () => ({ rows: [], rowCount: 0 }) };
  const handler = async () => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{}' });
  const app = buildApp(testContext({ db: fakeDatabase(pool) }), { handlers: { request: handler, admin: handler }, dataWrite: asDataWrite });
  let matched: Pick<Routed, 'routeKey' | 'params'> = { routeKey: undefined, params: {} };
  app.addHook('onResponse', async (request) => {
    matched = { routeKey: request.routeOptions.config.apiRoute?.routeKey, params: { ...(request.params as Record<string, string>) } };
  });
  try {
    const response = await app.inject({ method: method as 'GET', url, headers: { 'x-agt-request': '1' } });
    return { status: response.statusCode, ...matched, body: response.body ? JSON.parse(response.body) as Record<string, unknown> : {} };
  } finally {
    await app.close();
  }
}

describe('route table', () => {
  it('matches literal and parameterized routes and extracts path parameters', async () => {
    assertMatches(await route('GET', '/api/articles'), { routeKey: 'GET /api/articles', params: {} });
    assertMatches(await route('POST', `/api/articles/${articleId}/revisions/4/restore`), {
      routeKey: 'POST /api/articles/{id}/revisions/{version}/restore',
      params: { id: articleId, version: '4' },
    });
    assertMatches(await route('DELETE', `/api/articles/${articleId}/orphan-tags/${tagId}`), {
      routeKey: 'DELETE /api/articles/{id}/orphan-tags/{tagId}',
      params: { id: articleId, tagId },
    });
    // MEM-6: the member routes under /api/member/, and their deprecated paths, which keep their own route keys.
    assertMatches(await route('POST', `/api/member/articles/${articleId}/revisions/4/restore`), {
      routeKey: 'POST /api/member/articles/{id}/revisions/{version}/restore',
      params: { id: articleId, version: '4' },
    });
    assertMatches(await route('DELETE', `/api/member/articles/${articleId}/orphan-tags/${tagId}`), {
      routeKey: 'DELETE /api/member/articles/{id}/orphan-tags/{tagId}',
      params: { id: articleId, tagId },
    });
    assertMatches(await route('PUT', '/api/admin/users/abc/password'), {
      routeKey: 'PUT /api/admin/users/{userId}/password',
      params: { userId: 'abc' },
    });
  });

  it('prefers literal paths over parameterized ones', async () => {
    assertMatches(await route('GET', '/api/tags/orphans'), { routeKey: 'GET /api/tags/orphans', params: {} });
    assertMatches(await route('PUT', '/api/tags/orphans'), { routeKey: 'PUT /api/tags/{tagId}', params: { tagId: 'orphans' } });
    assertMatches(await route('GET', '/api/member/tags/orphans'), { routeKey: 'GET /api/member/tags/orphans', params: {} });
    assertMatches(await route('PUT', '/api/member/tags/orphans'), { routeKey: 'PUT /api/member/tags/{tagId}', params: { tagId: 'orphans' } });
  });

  it('keeps public reads public and requires authentication everywhere else', async () => {
    const publicRoutes = [
      ['POST', '/api/member/login'],
      ['GET', '/api/settings/public'],
      ['GET', '/api/articles'],
      ['GET', `/api/articles/${articleId}`],
      ['GET', '/api/tags'],
      ['GET', `/api/images/${articleId}`],
    ];
    for (const [method, path] of publicRoutes) {
      const routed = await route(method, path);
      assert.ok(routed.routeKey, `${method} ${path}`);
      assert.notEqual(routed.status, 401, `${method} ${path}`);
    }

    const memberRoutes = [
      ['GET', '/api/member/session'],
      ['POST', '/api/member/logout'],
      ['POST', '/api/articles'],
      ['PUT', `/api/articles/${articleId}`],
      ['DELETE', `/api/articles/${articleId}`],
      ['GET', `/api/articles/${articleId}/revisions`],
      ['POST', `/api/articles/${articleId}/protection`],
      ['PATCH', `/api/articles/${articleId}/protection`],
      ['GET', '/api/member/articles'],
      ['GET', `/api/member/articles/${articleId}`],
      ['GET', '/api/member/tags'],
      ['GET', '/api/tags/orphans'],
      ['POST', '/api/tags'],
      ['POST', '/api/images'],
    ];
    for (const [method, path] of memberRoutes) {
      assertMatches(await route(method, path), { status: 401, body: { error: 'unauthorized', message: 'Sign-in is required.' } });
    }
  });

  it('puts every admin route behind the Admin session except setup and sign-in', async () => {
    const adminKeys = apiRoutes.filter((candidate) => candidate.admin).map((candidate) => candidate.routeKey);
    const open = ['POST /api/admin/login'];
    assert.ok(adminKeys.length > 10);
    for (const key of adminKeys) {
      const [method, path] = key.split(' ');
      const routed = await route(method, path.replace(/\{[^}]+\}/g, articleId));
      assert.equal(routed.routeKey, key);
      if (open.includes(key)) assert.notEqual(routed.status, 401, key);
      else assertMatches(routed, { status: 401, body: { error: 'unauthorized', message: 'Admin sign-in is required.' } });
    }
    // No member route lives under /admin, and no admin route outside it.
    for (const entry of apiRoutes) {
      if (entry.auth === 'admin') assert.equal(entry.admin, true, entry.routeKey);
      if (entry.auth === 'member') assert.equal(entry.admin, false, entry.routeKey);
    }
  });

  it('rate-limits member sign-in, AGT sign-in, member password changes, Admin sign-in, setup, Admin password changes, backup uploads and votes', () => {
    const rateLimit = (key: string) => apiRoutes.find((entry) => entry.routeKey === key)?.rateLimit;
    assert.equal(rateLimit('POST /api/member/login'), 'login');
    // AGT sign-in has its own counter (SEC-7), with the rateLimits.login limits.
    assert.equal(rateLimit('POST /api/member/iam/login'), 'iamLogin');
    // So has a member's own password change (spec MEM-6).
    assert.equal(rateLimit('POST /api/member/password'), 'memberPassword');
    assert.equal(rateLimit('POST /api/admin/login'), 'adminLogin');
    assert.equal(rateLimit('POST /api/setup'), 'setup');
    assert.equal(rateLimit('POST /api/admin/password'), 'adminPassword');
    assert.equal(rateLimit('POST /api/admin/restore'), 'adminUploads');
    // Members' image uploads count separately from the Admin's (#74).
    assert.equal(rateLimit('POST /api/member/images'), 'imageUploads');
    assert.equal(rateLimit('POST /api/images'), 'imageUploads');
    // "Was this helpful?" answers have their own counter (#88).
    assert.equal(rateLimit('PUT /api/member/articles/{id}/vote'), 'votes');
    assert.equal(rateLimit('DELETE /api/member/articles/{id}/vote'), 'votes');
    assert.deepEqual(apiRoutes.filter((entry) => entry.rateLimit).map((entry) => entry.routeKey).sort(), [
      'DELETE /api/member/articles/{id}/vote',
      'POST /api/admin/login',
      'POST /api/admin/password',
      'POST /api/admin/restore',
      'POST /api/images',
      'POST /api/member/iam/login',
      'POST /api/member/images',
      'POST /api/member/login',
      'POST /api/member/password',
      'POST /api/setup',
      'PUT /api/member/articles/{id}/vote',
    ]);
  });

  it('takes the restore body limit from the effective backup.maxZipBytes setting', () => {
    const restore = apiRoutes.find((entry) => entry.routeKey === 'POST /api/admin/restore');
    // An image upload's limit is the effective uploads.maxImageBytes (#74, SEC-9), on its deprecated path too (MEM-6).
    const images = apiRoutes.filter((entry) => entry.routeKey === 'POST /api/member/images' || entry.routeKey === 'POST /api/images');
    assertMatches(restore, { maxBodyBytes: 'backup', multipart: 'backup', writesData: false });
    assert.equal(images.length, 2);
    for (const image of images) assertMatches(image, { maxBodyBytes: 'image', multipart: 'image', writesData: true });
    for (const entry of apiRoutes.filter((candidate) => candidate !== restore && !images.includes(candidate))) {
      assert.equal(entry.maxBodyBytes, undefined, entry.routeKey);
    }
  });

  it('answers unknown paths, unsupported methods, and extra segments with 404', async () => {
    for (const [method, path] of [
      ['GET', '/api/unknown'],
      ['PATCH', `/api/articles/${articleId}`],
      ['GET', `/api/articles/${articleId}/extra/segments`],
      ['GET', '/api/articles/'],
      ['GET', '/articles'],
      ['GET', '/admin/stats'],
    ]) {
      assertMatches(await route(method, path), { status: 404, body: { error: 'not_found', message: 'Route not found.' } });
    }
  });

  it('keeps every member route under /api/member/, except deprecated paths that name their replacement there (MEM-6)', () => {
    const outside = apiRoutes.filter((entry) => entry.auth === 'member' && !entry.path.startsWith('/api/member/'));
    assert.ok(outside.length > 0);
    for (const entry of outside) {
      assert.ok(entry.replacedBy?.split(' ')[1]?.startsWith('/api/member/'), `${entry.routeKey} is a member route outside /api/member/`);
    }
  });

  it('serves each deprecated member path exactly as its replacement: auth, data writes, limits and schemas (MEM-6, VER-10)', () => {
    const moved = apiRoutes.filter((entry) => entry.replacedBy && !entry.ownHandler && entry.auth === 'member' && entry.method === entry.replacedBy.split(' ')[0]);
    assert.equal(moved.length, 13);
    for (const entry of moved) {
      const replacement = apiRoutes.find((candidate) => candidate.routeKey === entry.replacedBy)!;
      for (const key of ['auth', 'writesData', 'rateLimit', 'maxBodyBytes', 'multipart', 'csrf', 'tag', 'params', 'querystring', 'body', 'response'] as const) {
        assert.deepEqual(entry[key], replacement[key], `${entry.routeKey}: ${key}`);
      }
      // Both paths log the old path's action, so the audit log's action filter finds the operation on either (LOG-10).
      assert.equal(replacement.auditAction, entry.operationId, `${replacement.routeKey}: auditAction`);
      assert.equal(entry.auditAction, undefined, entry.routeKey);
    }
  });

  it('declares exactly the routes the handlers dispatch', () => {
    const member = handledRoutes('server/memberRoutes.ts');
    const admin = handledRoutes('server/adminRoutes.ts');
    const isAdmin = (key: string) => apiRoutes.find((entry) => entry.routeKey === key)?.admin;
    assert.equal(new Set(routeKeys).size, routeKeys.length);
    assert.equal(member.every((key) => isAdmin(key) === false), true);
    assert.equal(admin.every((key) => isAdmin(key) === true), true);
    const canonical = apiRoutes.filter((entry) => !entry.replacedBy || entry.ownHandler).map((entry) => entry.routeKey);
    assert.deepEqual(canonical.filter((key) => !serverRoutes.includes(key)).sort(), [...publicRoutes, ...member, ...admin].sort());
    const served = handledRoutes('server/app.ts');
    assert.deepEqual(served.sort(), [...serverRoutes, ...publicRoutes].sort());
    // Public reads need no session; an image also answers a signed-in member what they may read (#74).
    assert.equal(publicRoutes.every((key) => ['none', 'viewer'].includes(apiRoutes.find((entry) => entry.routeKey === key)!.auth)), true);
    // A deprecated path is served by the handler of its replacement, unless its response differs (ownHandler).
    for (const entry of apiRoutes.filter((candidate) => candidate.replacedBy)) {
      assert.equal(entry.handlerKey, entry.ownHandler ? entry.routeKey : entry.replacedBy, entry.routeKey);
    }
  });
});
