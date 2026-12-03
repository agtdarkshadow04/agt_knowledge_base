import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { closeTestServers, createTestServer, type TestServer } from './postgres.js';

/**
 * Search results by relevance (#82) on real PostgreSQL: `ts_rank` over the
 * title (weight A) and content (weight B), the ID as the tie-breaker, exact
 * cursors through equal ranks (API-8), and the same visibility rule as every
 * other order (SECURITY.md: SQL construction and visibility).
 */

const csrf = { 'x-agt-request': '1', 'content-type': 'application/json' };
const memberPassword = 'Member-Password-1!';
const servers: TestServer[] = [];
let target: TestServer;
let author = '';
let reader = '';
const ids: Record<string, string> = {};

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

async function article(name: string, title: string, content: string, visibility: number | string = 0) {
  const reply = await target.app.inject({
    method: 'POST', url: '/api/articles', headers: { ...csrf, cookie: author },
    payload: { title, content, tagIds: [], visibility },
  });
  assert.equal(reply.statusCode, 201, reply.body);
  const created = JSON.parse(reply.body) as { id: string; version: number };
  ids[name] = created.id;
  return created;
}

async function list(query: string, cookie = reader) {
  const reply = await target.app.inject({ method: 'GET', url: `/api/member/articles?${query}`, headers: { cookie } });
  return { status: reply.statusCode, body: JSON.parse(reply.body) as { items: { id: string; title: string }[]; nextCursor: string | null; total: number; error?: string; fields?: { field: string; code: string }[] } };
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

  // Created first and pinned, so every other order lists it first: it mentions the words only in passing.
  const pinned = await article('pinned', 'Trade routes', 'Notes on trade. Portal glyphs come up once here.');
  const pin = await target.app.inject({ method: 'POST', url: `/api/articles/${ids.pinned}/pinning`, headers: { ...csrf, cookie: author }, payload: { isPinned: true, version: pinned.version } });
  assert.equal(pin.statusCode, 200, pin.body);
  await article('title', 'Portal glyphs', 'How to read the sixteen symbols of a portal address.');
  for (let index = 0; index < 7; index += 1) await article(`equal${index}`, `Survey ${index}`, 'A survey of portal glyphs: which portal glyphs it found.');
  // Above the reader's level: it would rank first, and must never be listed or counted for them.
  await article('secret', 'Portal glyphs: the secret ones', 'Portal glyphs, portal glyphs, portal glyphs.', 5);
  await article('unrelated', 'Freighters', 'Nothing about the search words.');
});

after(async () => {
  await closeTestServers(servers);
});

describe('sorting search results by relevance (#82)', () => {
  it('lists a title match above content-only matches, and pinned articles by their rank', async () => {
    const { status, body } = await list('search=portal%20glyphs&sort=relevance&limit=100');
    assert.equal(status, 200);
    assert.equal(body.items[0].id, ids.title, 'the article titled "Portal glyphs" comes first');
    assert.equal(body.items.at(-1)?.id, ids.pinned, 'the pinned passing mention is not lifted above better matches');
    assert.equal(body.total, 9);
    // The same search in the default order still lists the pinned article first.
    assert.equal((await list('search=portal%20glyphs')).body.items[0].id, ids.pinned);
    // direction does not change the order.
    assert.deepEqual((await list('search=portal%20glyphs&sort=relevance&direction=asc&limit=100')).body.items.map((item) => item.id), body.items.map((item) => item.id));
  });

  it('pages through equal ranks by ID without overlapping or skipping (API-8)', async () => {
    const all = (await list('search=survey&sort=relevance&limit=100')).body.items.map((item) => item.id);
    assert.equal(all.length, 7);
    assert.deepEqual(all, [...all].sort().reverse(), 'equal ranks are ordered by ID');
    const paged: string[] = [];
    let cursor = '';
    for (let page = 0; page < 10; page += 1) {
      const { status, body } = await list(`search=survey&sort=relevance&limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      assert.equal(status, 200);
      paged.push(...body.items.map((item) => item.id));
      if (!body.nextCursor) break;
      cursor = body.nextCursor;
    }
    assert.deepEqual(paged, all);

    // Through different ranks too.
    const mixed = (await list('search=portal%20glyphs&sort=relevance&limit=100')).body.items.map((item) => item.id);
    const pages: string[] = [];
    cursor = '';
    for (let page = 0; page < 20; page += 1) {
      const { body } = await list(`search=portal%20glyphs&sort=relevance&limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      pages.push(...body.items.map((item) => item.id));
      if (!body.nextCursor) break;
      cursor = body.nextCursor;
    }
    assert.deepEqual(pages, mixed);
  });

  it('never lists or counts an article above the reader\'s level, whatever its rank', async () => {
    const { body } = await list('search=portal%20glyphs&sort=relevance&limit=100');
    assert.ok(!body.items.some((item) => item.id === ids.secret));
    const visitor = await target.app.inject({ method: 'GET', url: '/api/articles?search=portal%20glyphs&sort=relevance&limit=100' });
    assert.equal(visitor.statusCode, 200, visitor.body);
    assert.ok(!(JSON.parse(visitor.body) as { items: { id: string }[] }).items.some((item) => item.id === ids.secret));
    // The author, at level 5, gets it first.
    assert.equal((await list('search=portal%20glyphs&sort=relevance&limit=1', author)).body.items[0].id, ids.secret);
  });

  it('refuses relevance without a search term, and a cursor made for another order', async () => {
    for (const query of ['sort=relevance', 'search=%20%20&sort=relevance']) {
      const { status, body } = await list(query);
      assert.equal(status, 400);
      assert.equal(body.error, 'validation_failed');
      assert.deepEqual(body.fields?.map((field) => [field.field, field.code]), [['sort', 'not_allowed']]);
    }
    const titleCursor = (await list('search=survey&sort=title&limit=1')).body.nextCursor;
    assert.equal((await list(`search=survey&sort=relevance&cursor=${titleCursor}`)).status, 400);
    const forged = Buffer.from(JSON.stringify(['relevance', 'desc', false, 'not a number', ids.title])).toString('base64url');
    assert.equal((await list(`search=survey&sort=relevance&cursor=${forged}`)).status, 400);
  });
});
