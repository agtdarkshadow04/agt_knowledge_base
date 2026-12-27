import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { closeTestServers, createTestServer, type TestServer } from './postgres.js';

/**
 * Article feedback (#88) on real PostgreSQL: one "Was this helpful?" answer per
 * member and article, changed and taken back; no answering for, or counting
 * of, an article above the member's security level (SECURITY.md); the
 * Moderators-only Feedback list with its order and pages (API-8), without
 * voters; answers deleted with their article and their member; the audit
 * entry naming the article only (LOG-14).
 */

const csrf = { 'x-agt-request': '1', 'content-type': 'application/json' };
const memberPassword = 'Member-Password-1!';
const servers: TestServer[] = [];
let target: TestServer;
let admin = '';
let moderator = '';
let lowModerator = '';
let editor = '';
let editorId = '';

function cookieFrom(reply: { headers: Record<string, unknown> }, name: string) {
  const cookies = ([] as string[]).concat((reply.headers['set-cookie'] as string | string[] | undefined) ?? []);
  const found = cookies.find((cookie) => cookie.startsWith(`${name}=`));
  assert.ok(found, `no ${name} cookie`);
  return found.split(';')[0];
}

async function member(username: string, role: string, securityLevel: number) {
  const created = await target.app.inject({
    method: 'POST', url: '/api/admin/members', headers: { ...csrf, cookie: admin },
    payload: { username, displayName: username, role, password: memberPassword, securityLevel },
  });
  assert.equal(created.statusCode, 201, created.body);
  const reply = await target.app.inject({ method: 'POST', url: '/api/member/login', headers: csrf, payload: { username, password: memberPassword } });
  assert.equal(reply.statusCode, 200, reply.body);
  return { cookie: cookieFrom(reply, 'agt_knowledge_base_member_session'), id: (JSON.parse(created.body) as { member: { id: string } }).member.id };
}

let articles = 0;
async function article(visibility: number | string = 1) {
  articles += 1;
  const created = await target.app.inject({
    method: 'POST', url: '/api/articles', headers: { ...csrf, cookie: moderator },
    payload: { title: `Feedback survey ${articles}`, content: 'A survey of the system, for feedback.', tagIds: [], visibility },
  });
  assert.equal(created.statusCode, 201, created.body);
  return JSON.parse(created.body) as { id: string; version: number; title: string };
}

const vote = (cookie: string, id: string, value: unknown, headers: Record<string, string> = csrf) =>
  target.app.inject({ method: 'PUT', url: `/api/member/articles/${id}/vote`, headers: { ...headers, cookie }, payload: JSON.stringify({ value }) });
const unvote = (cookie: string, id: string) =>
  target.app.inject({ method: 'DELETE', url: `/api/member/articles/${id}/vote`, headers: { 'x-agt-request': '1', cookie } });
const myVote = (cookie: string, id: string) => target.app.inject({ method: 'GET', url: `/api/member/articles/${id}/vote`, headers: { cookie } });

type FeedbackPage = { items: Array<{ id: string; title: string; yes: number; no: number }>; nextCursor: string | null };
async function feedback(cookie: string, query = '') {
  const reply = await target.app.inject({ method: 'GET', url: `/api/member/feedback${query}`, headers: { cookie } });
  return { status: reply.statusCode, body: JSON.parse(reply.body) as FeedbackPage & { error?: string } };
}

async function voteRows(where: string, value: string) {
  const pool = await target.context.db.pool();
  return (await pool.query<{ count: number }>(`SELECT count(*)::int AS count FROM article_votes WHERE ${where} = $1`, [value])).rows[0]!.count;
}

before(async () => {
  target = await createTestServer();
  servers.push(target);
  const setup = await target.app.inject({
    method: 'POST', url: '/api/setup', headers: csrf,
    payload: { setupPassword: 'test-setup-password-1A!', username: 'keeper', password: 'Admin-Password-1!' },
  });
  assert.equal(setup.statusCode, 201, setup.body);
  admin = cookieFrom(setup, 'agt_knowledge_base_session');
  moderator = (await member('moderator', 'Moderator', 5)).cookie;
  lowModerator = (await member('lowmod', 'Moderator', 1)).cookie;
  const created = await member('editor', 'Editor', 1);
  editor = created.cookie;
  editorId = created.id;
});

after(async () => {
  await closeTestServers(servers);
});

describe('a member\'s answer (#88)', () => {
  it('is set, changed, kept when sent again and taken back, one per member and article', async () => {
    const { id } = await article();
    assert.deepEqual(JSON.parse((await myVote(editor, id)).body), { value: null });
    const yes = await vote(editor, id, 'yes');
    assert.equal(yes.statusCode, 200, yes.body);
    assert.deepEqual(JSON.parse(yes.body), { value: 'yes' });
    assert.deepEqual(JSON.parse((await myVote(editor, id)).body), { value: 'yes' });
    assert.equal((await vote(editor, id, 'no')).statusCode, 200);
    // The same answer again changes nothing and still succeeds.
    assert.equal((await vote(editor, id, 'no')).statusCode, 200);
    assert.deepEqual(JSON.parse((await myVote(editor, id)).body), { value: 'no' });
    assert.equal(await voteRows('article_id', id), 1);
    assert.equal((await unvote(editor, id)).statusCode, 204);
    assert.deepEqual(JSON.parse((await myVote(editor, id)).body), { value: null });
    // Taking back an answer that is not there is no error.
    assert.equal((await unvote(editor, id)).statusCode, 204);
    assert.equal(await voteRows('article_id', id), 0);
  });

  it('is refused, like a missing article, above the member\'s security level', async () => {
    const secret = await article(5);
    assert.equal((await myVote(editor, secret.id)).statusCode, 404);
    assert.equal((await vote(editor, secret.id, 'no')).statusCode, 404);
    assert.equal((await unvote(editor, secret.id)).statusCode, 404);
    assert.equal(await voteRows('article_id', secret.id), 0);
    // An unknown or malformed ID is a 404 too.
    assert.equal((await vote(editor, crypto.randomUUID(), 'yes')).statusCode, 404);
    assert.equal((await vote(editor, 'not-an-id', 'yes')).statusCode, 404);
  });

  it('needs a member session, the CSRF header and a valid answer', async () => {
    const { id } = await article();
    const anonymous = await target.app.inject({ method: 'PUT', url: `/api/member/articles/${id}/vote`, headers: csrf, payload: { value: 'yes' } });
    assert.equal(anonymous.statusCode, 401);
    // The Admin's cookie is no member session (AUTH-9).
    assert.equal((await vote(admin, id, 'yes')).statusCode, 401);
    assert.equal((await vote(editor, id, 'yes', { 'content-type': 'application/json' })).statusCode, 403);
    assert.equal((await vote(editor, id, 'maybe')).statusCode, 400);
    const extra = await target.app.inject({ method: 'PUT', url: `/api/member/articles/${id}/vote`, headers: { ...csrf, cookie: editor }, payload: { value: 'yes', user: editorId } });
    assert.equal(extra.statusCode, 400);
    assert.equal(await voteRows('article_id', id), 0);
  });

  it('is audited with the article as its target, never the answer (LOG-14)', async () => {
    const { id } = await article();
    await vote(editor, id, 'no');
    await unvote(editor, id);
    await target.logs.flush();
    const pool = await target.context.db.pool();
    const entries = (await pool.query<{ action: string; target_type: string; details: Record<string, unknown> }>(
      'SELECT action, target_type, details FROM logs.audit_log WHERE target_id = $1 ORDER BY at', [id],
    )).rows.filter((entry) => entry.action !== 'createArticle');
    assert.deepEqual(entries.map((entry) => [entry.action, entry.target_type]), [['setMemberArticleVote', 'article'], ['deleteMemberArticleVote', 'article']]);
    // The write summary lists the field name `value`, never the answer itself.
    assert.ok(entries.every((entry) => !/"(yes|no)"/.test(JSON.stringify(entry.details))), JSON.stringify(entries));
  });
});

describe('the Feedback list (#88)', () => {
  it('is for Moderators only', async () => {
    assert.equal((await feedback(editor)).status, 403);
    assert.equal((await target.app.inject({ method: 'GET', url: '/api/member/feedback' })).statusCode, 401);
    assert.equal((await target.app.inject({ method: 'GET', url: '/api/member/feedback', headers: { cookie: admin } })).statusCode, 401);
  });

  it('counts answers most No first, pages through every article once, and never lists voters', async () => {
    const pool = await target.context.db.pool();
    await pool.query('DELETE FROM article_votes');
    const voters = [moderator, lowModerator, editor];
    const mixed = await article();
    const liked = await article();
    const disliked = await article();
    const secret = await article(5);
    for (const [index, cookie] of voters.entries()) {
      assert.equal((await vote(cookie, mixed.id, index === 0 ? 'yes' : 'no')).statusCode, 200);
      assert.equal((await vote(cookie, liked.id, 'yes')).statusCode, 200);
      assert.equal((await vote(cookie, disliked.id, 'no')).statusCode, 200);
    }
    assert.equal((await vote(moderator, secret.id, 'no')).statusCode, 200);
    const { status, body } = await feedback(moderator);
    assert.equal(status, 200);
    assert.deepEqual(body.items, [
      { id: disliked.id, title: disliked.title, yes: 0, no: 3 },
      { id: mixed.id, title: mixed.title, yes: 1, no: 2 },
      { id: secret.id, title: secret.title, yes: 0, no: 1 },
      { id: liked.id, title: liked.title, yes: 3, no: 0 },
    ]);
    assert.equal(body.nextCursor, null);
    // One at a time: the same articles in the same order, none twice.
    const paged: string[] = [];
    let cursor = '';
    for (let count = 0; count < 10; count += 1) {
      const next = await feedback(moderator, `?limit=1${cursor ? `&cursor=${cursor}` : ''}`);
      assert.equal(next.status, 200);
      paged.push(...next.body.items.map((item) => item.id));
      if (!next.body.nextCursor) break;
      cursor = next.body.nextCursor;
    }
    assert.deepEqual(paged, body.items.map((item) => item.id));
    // A Moderator at level 1 does not see the level 5 article or its counts.
    assert.deepEqual((await feedback(lowModerator)).body.items.map((item) => item.id), [disliked.id, mixed.id, liked.id]);
    assert.equal((await feedback(moderator, '?cursor=not-a-cursor')).status, 400);
    assert.equal((await feedback(moderator, '?limit=0')).status, 400);
  });
});

describe('deleting (#88)', () => {
  it('an article deletes its answers', async () => {
    const { id, version } = await article();
    await vote(editor, id, 'yes');
    await vote(moderator, id, 'no');
    const deleted = await target.app.inject({ method: 'DELETE', url: `/api/articles/${id}?version=${version}`, headers: { 'x-agt-request': '1', cookie: moderator } });
    assert.equal(deleted.statusCode, 204, deleted.body);
    assert.equal(await voteRows('article_id', id), 0);
  });

  it('a member deletes their answers, and the delete still succeeds', async () => {
    const { id } = await article();
    const leaving = await member('leaving', 'Editor', 1);
    await vote(leaving.cookie, id, 'no');
    await vote(editor, id, 'yes');
    assert.equal(await voteRows('user_id', leaving.id), 1);
    const deleted = await target.app.inject({ method: 'DELETE', url: `/api/admin/members/${leaving.id}`, headers: { 'x-agt-request': '1', cookie: admin } });
    assert.equal(deleted.statusCode, 204, deleted.body);
    assert.equal(await voteRows('user_id', leaving.id), 0);
    assert.equal(await voteRows('article_id', id), 1);
  });
});
