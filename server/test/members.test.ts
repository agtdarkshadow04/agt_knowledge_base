import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, describe, it } from 'node:test';
import pg from 'pg';
import { connectionParameters } from '../db.js';
import { closeTestServers, createTestServer, testDatabaseUrl, type TestServer } from './postgres.js';

/**
 * Member accounts as spec §9.4 defines them, on a real PostgreSQL database: the Admin's Members tab routes
 * (MEM-7: cursor paging, `{ member, notices }`, the `duplicate` field code, ending sessions) and a local member
 * changing their own password (MEM-6). The deprecated `/api/admin/users` routes keep their 2.x answers.
 */

const csrf = { 'x-agt-request': '1', 'content-type': 'application/json' };
const memberPassword = 'Member-Password-1!';
const servers: TestServer[] = [];

after(async () => {
  await closeTestServers(servers);
});

async function server(config = '') {
  const created = await createTestServer({ config });
  servers.push(created);
  const setup = await created.app.inject({
    method: 'POST', url: '/api/setup', headers: csrf,
    payload: { setupPassword: 'test-setup-password-1A!', username: 'keeper', password: 'Admin-Password-1!' },
  });
  assert.equal(setup.statusCode, 201, setup.body);
  return { target: created, admin: cookie(setup, 'agt_knowledge_base_session') };
}

function cookie(reply: { headers: Record<string, unknown> }, name: string) {
  const cookies = ([] as string[]).concat((reply.headers['set-cookie'] as string | string[] | undefined) ?? []);
  const found = cookies.find((value) => value.startsWith(`${name}=`));
  assert.ok(found, `no ${name} cookie`);
  return found.split(';')[0];
}

function createMember(target: TestServer, admin: string, username: string, extra: Record<string, unknown> = {}) {
  return target.app.inject({
    method: 'POST', url: '/api/admin/members', headers: { ...csrf, cookie: admin },
    payload: { username, displayName: username, role: 'Editor', password: memberPassword, ...extra },
  });
}

async function signIn(target: TestServer, username: string, password = memberPassword) {
  const reply = await target.app.inject({ method: 'POST', url: '/api/member/login', headers: csrf, payload: { username, password } });
  assert.equal(reply.statusCode, 200, reply.body);
  return cookie(reply, 'agt_knowledge_base_member_session');
}

function memberSession(target: TestServer, memberCookie: string) {
  return target.app.inject({ method: 'GET', url: '/api/member/session', headers: { cookie: memberCookie } });
}

/** Runs SQL as the test role, outside the app: for state the API cannot make, such as a 1.x password hash. */
async function query(target: TestServer, sql: string, values: unknown[] = []) {
  const url = connectionParameters({ connectionString: testDatabaseUrl(), ssl: false });
  const client = new pg.Client({ ...url, database: target.database });
  await client.connect();
  try {
    return (await client.query(sql, values)).rows;
  } finally {
    await client.end();
  }
}

/** A well-formed hash in the 1.x profile that 3.0.0 removed (AUTH-2, #66). */
function oneXHash() {
  return `scrypt$16384$8$1$${randomBytes(16).toString('base64')}$${randomBytes(64).toString('base64')}`;
}

describe('the Members tab (spec MEM-7)', () => {
  it('creates a local member with { member, notices } and refuses a taken username or email with the duplicate field code', async () => {
    const { target, admin } = await server();
    const created = await createMember(target, admin, 'scribe', { email: 'scribe@example.com', securityLevel: 2 });
    assert.equal(created.statusCode, 201, created.body);
    const { member, notices } = JSON.parse(created.body);
    assert.deepEqual(notices, []);
    assert.equal(member.username, 'scribe');
    assert.equal(member.authSource, 'local');
    assert.equal(member.securityLevel, 2);
    assert.equal(member.isActive, true);
    assert.ok(member.createdAt && member.updatedAt);
    assert.equal('password' in member || 'passwordHash' in member, false);

    for (const [payload, field] of [[{ username: 'scribe' }, 'username'], [{ username: 'other', email: 'SCRIBE@example.com' }, 'email']] as const) {
      const duplicate = await createMember(target, admin, payload.username, payload);
      assert.equal(duplicate.statusCode, 400, duplicate.body);
      const body = JSON.parse(duplicate.body);
      assert.equal(body.error, 'validation_failed');
      assert.deepEqual(body.fields.map((error: { field: string; code: string }) => [error.field, error.code]), [[field, 'duplicate']]);
    }
    // MEM-3: new usernames match ^[a-z0-9_.-]{3,64}$ after trimming and lowercasing.
    for (const username of ['ab', 'with space', 'x'.repeat(65), 'émile']) {
      assert.equal((await createMember(target, admin, username)).statusCode, 400, username);
    }
    assert.equal(JSON.parse((await createMember(target, admin, '  Mixed.Case_1 ')).body).member.username, 'mixed.case_1');
  });

  it('lists members newest first with limit, cursor and q (API-8)', async () => {
    const { target, admin } = await server();
    for (const username of ['alpha', 'bravo', 'charlie', 'delta', 'echo']) {
      assert.equal((await createMember(target, admin, username)).statusCode, 201);
    }
    const list = async (query: string) => {
      const reply = await target.app.inject({ method: 'GET', url: `/api/admin/members?${query}`, headers: { cookie: admin } });
      assert.equal(reply.statusCode, 200, reply.body);
      return JSON.parse(reply.body) as { items: Array<{ username: string }>; nextCursor: string | null };
    };
    const names: string[] = [];
    let page = await list('limit=2');
    names.push(...page.items.map((item) => item.username));
    while (page.nextCursor) {
      page = await list(`limit=2&cursor=${encodeURIComponent(page.nextCursor)}`);
      names.push(...page.items.map((item) => item.username));
    }
    assert.deepEqual(names, ['echo', 'delta', 'charlie', 'bravo', 'alpha']);
    assert.deepEqual((await list('q=RAV')).items.map((item) => item.username), ['bravo']);
    assert.equal((await list('limit=50')).nextCursor, null);

    const bad = await target.app.inject({ method: 'GET', url: '/api/admin/members?cursor=not-a-cursor', headers: { cookie: admin } });
    assert.equal(bad.statusCode, 400);
    assert.equal(JSON.parse(bad.body).error, 'invalid_request');
    // Admin only: a member session or no session is refused.
    const memberCookie = await signIn(target, 'alpha');
    assert.equal((await target.app.inject({ method: 'GET', url: '/api/admin/members', headers: { cookie: memberCookie } })).statusCode, 401);
  });

  it('replaces a member from { role, isActive }, keeps left-out fields, and ends sessions when access changes (AUTH-4)', async () => {
    const { target, admin } = await server();
    const { member } = JSON.parse((await createMember(target, admin, 'scribe', { email: 'scribe@example.com' })).body);
    const update = (payload: Record<string, unknown>) => target.app.inject({
      method: 'PUT', url: `/api/admin/members/${member.id}`, headers: { ...csrf, cookie: admin }, payload,
    });

    let memberCookie = await signIn(target, 'scribe');
    const kept = await update({ role: 'Editor', isActive: true });
    assert.equal(kept.statusCode, 200, kept.body);
    const body = JSON.parse(kept.body);
    assert.deepEqual(body.notices, []);
    assert.equal(body.member.displayName, 'scribe');
    assert.equal(body.member.email, 'scribe@example.com');
    assert.equal((await memberSession(target, memberCookie)).statusCode, 200, 'nothing about access changed');

    // Each step changes one thing that decides access: the role, the security level (MEM-2), then deactivation.
    for (const state of [
      { role: 'Moderator', securityLevel: 0, isActive: true },
      { role: 'Moderator', securityLevel: 3, isActive: true },
      { role: 'Moderator', securityLevel: 3, isActive: false },
    ]) {
      memberCookie = await signIn(target, 'scribe');
      const reply = await update(state);
      assert.equal(reply.statusCode, 200, reply.body);
      assert.equal((await memberSession(target, memberCookie)).statusCode, 401, JSON.stringify(state));
    }
    assert.equal(JSON.parse((await update({ role: 'Editor', isActive: true })).body).member.securityLevel, 3, 'a left-out level stays');
    const emailRemoved = await update({ role: 'Editor', isActive: true, email: '' });
    assert.equal(JSON.parse(emailRemoved.body).member.email, undefined);

    // An unknown or malformed ID answers 404 (API-5).
    for (const id of ['00000000-0000-4000-8000-000000000000', 'nope']) {
      const reply = await target.app.inject({ method: 'PUT', url: `/api/admin/members/${id}`, headers: { ...csrf, cookie: admin }, payload: { role: 'Editor', isActive: true } });
      assert.equal(reply.statusCode, 404, id);
    }
  });

  it('sets a password with POST …/password, answering the member and ending their sessions, then deletes the member', async () => {
    const { target, admin } = await server();
    const { member } = JSON.parse((await createMember(target, admin, 'scribe')).body);
    const memberCookie = await signIn(target, 'scribe');
    const reply = await target.app.inject({
      method: 'POST', url: `/api/admin/members/${member.id}/password`, headers: { ...csrf, cookie: admin }, payload: { password: 'Another-Password-2!' },
    });
    assert.equal(reply.statusCode, 200, reply.body);
    assert.equal(JSON.parse(reply.body).id, member.id);
    assert.equal((await memberSession(target, memberCookie)).statusCode, 401);
    const weak = await target.app.inject({
      method: 'POST', url: `/api/admin/members/${member.id}/password`, headers: { ...csrf, cookie: admin }, payload: { password: 'short' },
    });
    assert.equal(weak.statusCode, 400);

    const newCookie = await signIn(target, 'scribe', 'Another-Password-2!');
    assert.equal((await target.app.inject({ method: 'DELETE', url: `/api/admin/members/${member.id}`, headers: { 'x-agt-request': '1', cookie: admin } })).statusCode, 204);
    assert.equal((await memberSession(target, newCookie)).statusCode, 401);
    assert.equal((await target.app.inject({ method: 'DELETE', url: `/api/admin/members/${member.id}`, headers: { 'x-agt-request': '1', cookie: admin } })).statusCode, 404);
  });

  it('keeps the deprecated /api/admin/users routes answering as in 2.1 (VER-10)', async () => {
    const { target, admin } = await server();
    const created = await target.app.inject({
      method: 'POST', url: '/api/admin/users', headers: { ...csrf, cookie: admin },
      payload: { username: 'scribe', displayName: 'Scribe', role: 'Editor', password: memberPassword },
    });
    assert.equal(created.statusCode, 201, created.body);
    const user = JSON.parse(created.body);
    assert.equal(user.username, 'scribe');
    const duplicate = await target.app.inject({
      method: 'POST', url: '/api/admin/users', headers: { ...csrf, cookie: admin },
      payload: { username: 'scribe', displayName: 'Scribe', role: 'Editor', password: memberPassword },
    });
    assert.equal(duplicate.statusCode, 409);
    const list = JSON.parse((await target.app.inject({ method: 'GET', url: '/api/admin/users', headers: { cookie: admin } })).body);
    assert.deepEqual({ page: list.page, total: list.total, totalPages: list.totalPages }, { page: 1, total: 1, totalPages: 1 });
    const password = await target.app.inject({
      method: 'PUT', url: `/api/admin/users/${user.id}/password`, headers: { ...csrf, cookie: admin }, payload: { password: 'Another-Password-2!' },
    });
    assert.equal(password.statusCode, 204);
    const replaced = await target.app.inject({
      method: 'PUT', url: `/api/admin/users/${user.id}`, headers: { ...csrf, cookie: admin },
      payload: { username: 'scribe', displayName: 'Renamed', role: 'Editor', isActive: true },
    });
    assert.equal(JSON.parse(replaced.body).displayName, 'Renamed');
  });
});

describe('passwords in the 1.x format, removed in 3.0.0 (AUTH-2, #66)', () => {
  it('refuses the sign-in without a rehash, marks the member in the Members tab, and clears the mark with a reset', async () => {
    const { target, admin } = await server();
    const created = JSON.parse((await createMember(target, admin, 'oldtimer')).body).member;
    await createMember(target, admin, 'newcomer');
    const stored = oneXHash();
    await query(target, 'UPDATE local_users SET password_hash = $2 WHERE id = $1', [created.id, stored]);

    const list = async () => {
      const reply = await target.app.inject({ method: 'GET', url: '/api/admin/members', headers: { cookie: admin } });
      assert.equal(reply.statusCode, 200, reply.body);
      assert.ok(!reply.body.includes('scrypt'), 'no hash in the answer');
      return Object.fromEntries(JSON.parse(reply.body).items.map((member: { username: string; passwordResetRequired: boolean }) => [member.username, member.passwordResetRequired]));
    };
    assert.deepEqual(await list(), { oldtimer: true, newcomer: false });

    // Even a password that 1.x would have accepted no longer signs in, and the stored hash is left alone.
    const refused = await target.app.inject({ method: 'POST', url: '/api/member/login', headers: csrf, payload: { username: 'oldtimer', password: memberPassword } });
    assert.equal(refused.statusCode, 401, refused.body);
    assert.equal(JSON.parse(refused.body).error, 'invalid_credentials');
    assert.deepEqual(await query(target, 'SELECT password_hash FROM local_users WHERE id = $1', [created.id]), [{ password_hash: stored }]);

    const reset = await target.app.inject({
      method: 'POST', url: `/api/admin/members/${created.id}/password`, headers: { ...csrf, cookie: admin }, payload: { password: 'Fresh-Password-2!' },
    });
    assert.equal(reset.statusCode, 200, reset.body);
    assert.equal(JSON.parse(reset.body).passwordResetRequired, false);
    assert.deepEqual(await list(), { oldtimer: false, newcomer: false });
    await signIn(target, 'oldtimer', 'Fresh-Password-2!');
  });
});

describe('a member\'s own password (spec MEM-6)', () => {
  it('changes it with the current password, ends the other sessions and starts a new one', async () => {
    const { target, admin } = await server();
    await createMember(target, admin, 'scribe');
    const first = await signIn(target, 'scribe');
    const second = await signIn(target, 'scribe');
    const change = (memberCookie: string, payload: Record<string, unknown>, headers: Record<string, string> = csrf) => target.app.inject({
      method: 'POST', url: '/api/member/password', headers: { ...headers, cookie: memberCookie }, payload,
    });

    const wrong = await change(first, { currentPassword: 'Wrong-Password-1!', password: 'Another-Password-2!' });
    assert.equal(wrong.statusCode, 401);
    assert.equal(JSON.parse(wrong.body).error, 'invalid_credentials');
    assert.equal((await memberSession(target, first)).statusCode, 200, 'a wrong current password changes nothing');
    const weak = await change(first, { currentPassword: memberPassword, password: 'weak' });
    assert.equal(weak.statusCode, 400);
    assert.equal(JSON.parse(weak.body).fields[0].field, 'password');
    assert.equal((await change(first, { currentPassword: memberPassword, password: 'Another-Password-2!' }, { 'content-type': 'application/json' })).statusCode, 403, 'CSRF header (SEC-5)');

    const changed = await change(first, { currentPassword: memberPassword, password: 'Another-Password-2!' });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal(JSON.parse(changed.body).username, 'scribe');
    const renewed = cookie(changed, 'agt_knowledge_base_member_session');
    assert.equal((await memberSession(target, first)).statusCode, 401);
    assert.equal((await memberSession(target, second)).statusCode, 401);
    assert.equal((await memberSession(target, renewed)).statusCode, 200);
    await signIn(target, 'scribe', 'Another-Password-2!');

    // Only members: no session, or the Admin's, is refused.
    assert.equal((await change('', { currentPassword: 'x', password: 'Another-Password-3!' })).statusCode, 401);
    assert.equal((await change(admin, { currentPassword: 'x', password: 'Another-Password-3!' })).statusCode, 401);
    const audit = (await target.context.logs.listAudit({}, null, 50)).find((entry) => entry.action === 'changeMemberPassword' && entry.outcome === 'success');
    assert.ok(audit, 'audited');
    assert.equal(audit.actorType, 'member');
    assert.equal(audit.actor, 'scribe');
    assert.ok(!JSON.stringify(audit).includes('Another-Password-2!'));
  });

  it('is rate limited with rateLimits.login, apart from sign-in (SEC-7)', async () => {
    const { target, admin } = await server('rateLimits:\n  login:\n    max: 2\n    windowMinutes: 15\n');
    await createMember(target, admin, 'scribe');
    const memberCookie = await signIn(target, 'scribe');
    const attempt = () => target.app.inject({
      method: 'POST', url: '/api/member/password', headers: { ...csrf, cookie: memberCookie },
      payload: { currentPassword: 'Wrong-Password-1!', password: 'Another-Password-2!' },
    });
    assert.equal((await attempt()).statusCode, 401);
    assert.equal((await attempt()).statusCode, 401);
    const limited = await attempt();
    assert.equal(limited.statusCode, 429);
    assert.equal(JSON.parse(limited.body).error, 'rate_limited');
    // Sign-in has its own counter.
    await signIn(target, 'scribe');
  });
});
