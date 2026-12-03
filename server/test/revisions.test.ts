import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { closeTestServers, createTestServer, type TestServer } from './postgres.js';

/**
 * The complete revision history (#86) on real PostgreSQL: every save keeps
 * its revision, the paged route reaches all of them without overlapping or
 * skipping (API-8), and a revision is listed only to readers of its own
 * visibility, on every page and in the deprecated array form (SECURITY.md).
 */

const csrf = { 'x-agt-request': '1', 'content-type': 'application/json' };
const memberPassword = 'Member-Password-1!';
const servers: TestServer[] = [];
let target: TestServer;
let author = '';
let reader = '';

type Revision = { version: number; title: string; visibility: unknown };
type Page = { items: Revision[]; nextCursor: string | null };

function cookieFrom(reply: { headers: Record<string, unknown> }, name: string) {
  const cookies = ([] as string[]).concat((reply.headers['set-cookie'] as string | string[] | undefined) ?? []);
  const found = cookies.find((cookie) => cookie.startsWith(`${name}=`));
  assert.ok(found, `no ${name} cookie`);
  return found.split(';')[0];
}

async function member(admin: string, username: string, role: string, securityLevel: number) {
  const created = await target.app.inject({
    method: 'POST', url: '/api/admin/members', headers: { ...csrf, cookie: admin },
    payload: { username, displayName: username, role, password: memberPassword, securityLevel },
  });
  assert.equal(created.statusCode, 201, created.body);
  const reply = await target.app.inject({ method: 'POST', url: '/api/member/login', headers: csrf, payload: { username, password: memberPassword } });
  assert.equal(reply.statusCode, 200, reply.body);
  return cookieFrom(reply, 'agt_knowledge_base_member_session');
}

/** Creates an article and saves it again once for each visibility, so revision N has `visibilities[N - 1]`. */
async function articleWithHistory(visibilities: (number | string)[]) {
  const created = await target.app.inject({
    method: 'POST', url: '/api/articles', headers: { ...csrf, cookie: author },
    payload: { title: 'Survey v1', content: 'The first survey of the system.', tagIds: [], visibility: visibilities[0] },
  });
  assert.equal(created.statusCode, 201, created.body);
  let article = JSON.parse(created.body) as { id: string; version: number };
  for (const [index, visibility] of visibilities.slice(1).entries()) {
    const updated = await target.app.inject({
      method: 'PUT', url: `/api/articles/${article.id}`, headers: { ...csrf, cookie: author },
      payload: { title: `Survey v${index + 2}`, content: `Survey of the system, edit ${index + 2}.`, tagIds: [], visibility, version: article.version },
    });
    assert.equal(updated.statusCode, 200, updated.body);
    article = JSON.parse(updated.body);
  }
  return article;
}

async function page(id: string, cookie: string, query = '') {
  const reply = await target.app.inject({ method: 'GET', url: `/api/member/articles/${id}/revisions${query}`, headers: { cookie } });
  return { status: reply.statusCode, body: JSON.parse(reply.body) as Page & { error?: string } };
}

async function allPages(id: string, cookie: string, limit: number) {
  const versions: number[] = [];
  let cursor = '';
  for (let count = 0; count < 50; count += 1) {
    const { status, body } = await page(id, cookie, `?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
    assert.equal(status, 200);
    versions.push(...body.items.map((revision) => revision.version));
    if (!body.nextCursor) return versions;
    cursor = body.nextCursor;
  }
  throw new Error('too many pages');
}

before(async () => {
  target = await createTestServer();
  servers.push(target);
  const setup = await target.app.inject({
    method: 'POST', url: '/api/setup', headers: csrf,
    payload: { setupPassword: 'test-setup-password-1A!', username: 'keeper', password: 'Admin-Password-1!' },
  });
  assert.equal(setup.statusCode, 201, setup.body);
  const admin = cookieFrom(setup, 'agt_knowledge_base_session');
  author = await member(admin, 'author', 'Moderator', 5);
  reader = await member(admin, 'reader', 'Editor', 1);
});

after(async () => {
  await closeTestServers(servers);
});

describe('the complete revision history (#86)', () => {
  it('keeps every revision and pages through them newest first (API-8)', async () => {
    const article = await articleWithHistory(Array.from({ length: 12 }, () => 0));
    assert.equal(article.version, 12);
    const first = await page(article.id, reader);
    assert.equal(first.status, 200);
    assert.deepEqual(first.body.items.map((revision) => revision.version), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    assert.equal(first.body.nextCursor, null);
    assert.deepEqual(await allPages(article.id, reader, 5), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    assert.deepEqual(await allPages(article.id, reader, 1), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);

    // The deprecated array form keeps its answer: the five newest.
    const deprecated = await target.app.inject({ method: 'GET', url: `/api/articles/${article.id}/revisions`, headers: { cookie: reader } });
    assert.equal(deprecated.statusCode, 200);
    assert.deepEqual((JSON.parse(deprecated.body) as Revision[]).map((revision) => revision.version), [12, 11, 10, 9, 8]);

    // A page cursor taken before more saves still continues where it was: new revisions never shift it.
    const startPage = await page(article.id, reader, '?limit=4');
    const more = await target.app.inject({
      method: 'PUT', url: `/api/articles/${article.id}`, headers: { ...csrf, cookie: author },
      payload: { title: 'Survey v13', content: 'Survey of the system, edit 13.', tagIds: [], visibility: 0, version: 12 },
    });
    assert.equal(more.statusCode, 200, more.body);
    const next = await page(article.id, reader, `?limit=4&cursor=${startPage.body.nextCursor}`);
    assert.deepEqual(next.body.items.map((revision) => revision.version), [8, 7, 6, 5]);

    // Restoring an old revision creates a new latest one and keeps the rest.
    const restored = await target.app.inject({
      method: 'POST', url: `/api/articles/${article.id}/revisions/1/restore`, headers: { ...csrf, cookie: author }, payload: { currentVersion: 13 },
    });
    assert.equal(restored.statusCode, 200, restored.body);
    const latest = await page(article.id, reader, '?limit=2');
    assert.deepEqual(latest.body.items.map((revision) => [revision.version, revision.title]), [[14, 'Survey v1'], [13, 'Survey v13']]);
    assert.equal((await allPages(article.id, reader, 50)).length, 14);
  });

  it('lists a revision only to readers of its own visibility, on every page and in the deprecated form', async () => {
    // Written at level 5 and 3, then lowered to levels the reader (level 1) may read.
    const article = await articleWithHistory([5, 3, 'Internal', 5, 0, 1]);
    const visible = [6, 5, 3];
    assert.deepEqual(await allPages(article.id, reader, 1), visible);
    assert.deepEqual(await allPages(article.id, reader, 2), visible);
    assert.deepEqual(await allPages(article.id, author, 2), [6, 5, 4, 3, 2, 1]);
    const deprecated = await target.app.inject({ method: 'GET', url: `/api/articles/${article.id}/revisions`, headers: { cookie: reader } });
    assert.deepEqual((JSON.parse(deprecated.body) as Revision[]).map((revision) => revision.version), visible);
  });

  it('answers 404 for an article the reader may not read, 400 for a bad cursor or limit, and needs a member session', async () => {
    const secret = await articleWithHistory([5]);
    assert.equal((await page(secret.id, reader)).status, 404);
    assert.equal((await page(secret.id, author)).status, 200);
    const open = await articleWithHistory([0, 0]);
    for (const query of ['?cursor=nonsense', `?cursor=${Buffer.from(JSON.stringify(['revisions', 0])).toString('base64url')}`, '?limit=0', '?limit=201']) {
      const { status, body } = await page(open.id, reader, query);
      assert.equal(status, 400, query);
      assert.match(body.error ?? '', /^(invalid_request|validation_failed)$/, query);
    }
    const visitor = await target.app.inject({ method: 'GET', url: `/api/member/articles/${open.id}/revisions` });
    assert.equal(visitor.statusCode, 401);
  });
});
