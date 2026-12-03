import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import pg from 'pg';
import { connectionParameters } from '../db.js';
import { rememberedSessionRenews } from '../session.js';
import { closeTestServers, createTestServer, testDatabaseUrl, type TestServer } from './postgres.js';

/**
 * Remember me for local members (#79, spec MEM-11) on a real PostgreSQL
 * database: the setting, the long expiry and its cookie, renewal by use, the
 * never-shorter rule, and turning it down from the dashboard or config.yaml.
 * AGT members' remembered sessions are covered in `iam-sign-in.test.ts`.
 */

const csrf = { 'x-agt-request': '1', 'content-type': 'application/json' };
const cookieName = 'agt_knowledge_base_member_session';
const hour = 3_600_000;
const day = 24 * hour;
const servers: TestServer[] = [];
let target: TestServer;
let adminCookie = '';
let memberId = '';
const member = { username: 'apollo', password: 'Apollo-Password-1!' };
const rateLimits = 'rateLimits:\n  login:\n    max: 1000\n';

async function query(server: TestServer, sql: string, values: unknown[] = []) {
  const url = connectionParameters({ connectionString: testDatabaseUrl(), ssl: false });
  const client = new pg.Client({ host: url.host, port: url.port, user: url.user, password: url.password, database: server.database });
  await client.connect();
  try {
    return (await client.query(sql, values)).rows;
  } finally {
    await client.end();
  }
}

function setCookies(reply: { headers: Record<string, unknown> }) {
  return ([] as string[]).concat((reply.headers['set-cookie'] as string | string[] | undefined) ?? []);
}

function cookieFrom(reply: { headers: Record<string, unknown> }, name: string) {
  const found = setCookies(reply).find((cookie) => cookie.startsWith(`${name}=`));
  assert.ok(found, `no ${name} cookie`);
  return found;
}

function maxAge(cookie: string) {
  return Number(/Max-Age=(\d+)/.exec(cookie)![1]) * 1000;
}

async function signIn(server: TestServer, rememberMe?: boolean) {
  const reply = await server.app.inject({
    method: 'POST', url: '/api/member/login', headers: csrf,
    payload: { ...member, ...(rememberMe === undefined ? {} : { rememberMe }) },
  });
  assert.equal(reply.statusCode, 200, reply.body);
  const cookie = cookieFrom(reply, cookieName);
  return { cookie, value: cookie.split(';')[0], maxAge: maxAge(cookie) };
}

async function settings(server: TestServer, values: Record<string, unknown>) {
  const reply = await server.app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { ...csrf, cookie: adminCookie }, payload: { values } });
  assert.equal(reply.statusCode, 200, reply.body);
}

/** The session row of a cookie value. */
async function row(server: TestServer, value: string) {
  const [found] = await query(server, `SELECT remembered, expires_at FROM member_sessions WHERE token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')`, [value.split('=')[1]]);
  return found as { remembered: boolean; expires_at: Date } | undefined;
}

async function setExpiry(server: TestServer, value: string, fromNow: number) {
  await query(server, `UPDATE member_sessions SET expires_at = now() + make_interval(secs => $2) WHERE token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')`, [value.split('=')[1], fromNow / 1000]);
}

function near(actual: number, expected: number, label: string) {
  assert.ok(Math.abs(actual - expected) < 60_000, `${label}: ${actual} is not about ${expected}`);
}

before(async () => {
  target = await createTestServer({ config: rateLimits });
  servers.push(target);
  const setup = await target.app.inject({
    method: 'POST', url: '/api/setup', headers: csrf,
    payload: { setupPassword: 'test-setup-password-1A!', username: 'keeper', password: 'Admin-Password-1!' },
  });
  assert.equal(setup.statusCode, 201, setup.body);
  adminCookie = cookieFrom(setup, 'agt_knowledge_base_session').split(';')[0];
  const created = await target.app.inject({
    method: 'POST', url: '/api/admin/members', headers: { ...csrf, cookie: adminCookie },
    payload: { username: member.username, displayName: 'Apollo', role: 'Editor', password: member.password },
  });
  assert.equal(created.statusCode, 201, created.body);
  memberId = JSON.parse(created.body).member.id;
});

beforeEach(async () => {
  await settings(target, { 'session.rememberMe': null, 'session.rememberMeDays': null });
  await query(target, 'DELETE FROM member_sessions');
});

after(async () => {
  await closeTestServers(servers);
});

describe('Remember me (#79, MEM-11)', () => {
  it('is off by default: the public settings say so, and rememberMe: true gives an ordinary session', async () => {
    const publicSettings = JSON.parse((await target.app.inject({ method: 'GET', url: '/api/settings/public' })).body);
    assert.deepEqual(publicSettings.rememberMe, { enabled: false, days: 30 });
    const session = await signIn(target, true);
    near(session.maxAge, 12 * hour, 'session.ttlHours');
    assert.equal((await row(target, session.value))!.remembered, false);
  });

  it('gives a remembered session rememberMeDays and the matching cookie while it is on, and only when asked', async () => {
    await settings(target, { 'session.rememberMe': true, 'session.rememberMeDays': 10 });
    assert.deepEqual(JSON.parse((await target.app.inject({ method: 'GET', url: '/api/settings/public' })).body).rememberMe, { enabled: true, days: 10 });

    const remembered = await signIn(target, true);
    near(remembered.maxAge, 10 * day, 'the cookie');
    const stored = (await row(target, remembered.value))!;
    assert.equal(stored.remembered, true);
    near(stored.expires_at.getTime() - Date.now(), 10 * day, 'the row');
    assert.match(remembered.cookie, /; HttpOnly; SameSite=Strict$/);

    for (const choice of [false, undefined]) {
      const ordinary = await signIn(target, choice);
      near(ordinary.maxAge, 12 * hour, `rememberMe ${choice}`);
      assert.equal((await row(target, ordinary.value))!.remembered, false);
    }

    await target.logs.flush();
    const audit = await query(target, "SELECT details FROM logs.audit_log WHERE action = 'createMemberSession' AND outcome = 'success' ORDER BY at");
    assert.deepEqual(audit.slice(-3).map((entry) => entry.details?.rememberMe ?? null), [true, null, null]);
    assert.ok(!JSON.stringify(audit).includes('expires'), 'no expiry is logged');
  });

  it('renews a local member\'s remembered session by use once less than rememberMeDays − r remains, with the same token', async () => {
    await settings(target, { 'session.rememberMe': true, 'session.rememberMeDays': 10 });
    const session = await signIn(target, true);
    const read = () => target.app.inject({ method: 'GET', url: '/api/member/session', headers: { cookie: session.value } });

    // Fresh, and still more than 9 days left: no renewal and no new cookie.
    assert.deepEqual(setCookies(await read()), []);
    await setExpiry(target, session.value, 9 * day + hour);
    assert.deepEqual(setCookies(await read()), []);

    // Less than 10 − 1 days left: the expiry moves to 10 days from now and the cookie is sent again.
    await setExpiry(target, session.value, 9 * day - hour);
    const renewed = await read();
    assert.equal(renewed.statusCode, 200);
    const cookie = cookieFrom(renewed, cookieName);
    assert.equal(cookie.split(';')[0], session.value, 'the token stays the same');
    near(maxAge(cookie), 10 * day, 'the renewed cookie');
    near((await row(target, session.value))!.expires_at.getTime() - Date.now(), 10 * day, 'the renewed row');
    assert.deepEqual(setCookies(await read()), [], 'renewed at most about once a day');

    // An ordinary session is never renewed.
    const ordinary = await signIn(target);
    await setExpiry(target, ordinary.value, hour);
    assert.deepEqual(setCookies(await target.app.inject({ method: 'GET', url: '/api/member/session', headers: { cookie: ordinary.value } })), []);
    near((await row(target, ordinary.value))!.expires_at.getTime() - Date.now(), hour, 'the ordinary row');
  });

  it('renews at rememberMeDays: 1 too, once less than half a day remains', async () => {
    assert.equal(rememberedSessionRenews(new Date(Date.now() + 13 * hour), 1), false);
    assert.equal(rememberedSessionRenews(new Date(Date.now() + 11 * hour), 1), true);
    await settings(target, { 'session.rememberMe': true, 'session.rememberMeDays': 1 });
    const session = await signIn(target, true);
    await setExpiry(target, session.value, 13 * hour);
    assert.deepEqual(setCookies(await target.app.inject({ method: 'GET', url: '/api/member/session', headers: { cookie: session.value } })), []);
    await setExpiry(target, session.value, 11 * hour);
    const renewed = await target.app.inject({ method: 'GET', url: '/api/member/session', headers: { cookie: session.value } });
    near(maxAge(cookieFrom(renewed, cookieName)), day, 'renewed to one day');
  });

  it('never ends a remembered session before an ordinary one: session.ttlHours 72 with rememberMeDays 1', async () => {
    const long = await createTestServer({ config: `${rateLimits}session:\n  ttlHours: 72\n  rememberMe: true\n  rememberMeDays: 1\n` });
    servers.push(long);
    const setup = await long.app.inject({
      method: 'POST', url: '/api/setup', headers: csrf,
      payload: { setupPassword: 'test-setup-password-1A!', username: 'keeper', password: 'Admin-Password-1!' },
    });
    const admin = cookieFrom(setup, 'agt_knowledge_base_session').split(';')[0];
    await long.app.inject({
      method: 'POST', url: '/api/admin/members', headers: { ...csrf, cookie: admin },
      payload: { username: member.username, displayName: 'Apollo', role: 'Editor', password: member.password },
    });
    const remembered = await signIn(long, true);
    near(remembered.maxAge, 72 * hour, 'the remembered cookie');
    // A key config.yaml sets cannot be changed through the API (CFG-8).
    const locked = await long.app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { ...csrf, cookie: admin }, payload: { values: { 'session.rememberMe': false } } });
    assert.equal(locked.statusCode, 409);
    assert.equal(JSON.parse(locked.body).error, 'defined_in_config');
  });

  it('caps every remembered session when the days are lowered, and ends remembering when it is turned off or reset', async () => {
    await settings(target, { 'session.rememberMe': true, 'session.rememberMeDays': 30 });
    const remembered = await signIn(target, true);
    const ordinary = await signIn(target);

    await settings(target, { 'session.rememberMeDays': 5 });
    near((await row(target, remembered.value))!.expires_at.getTime() - Date.now(), 5 * day, 'capped at the new days');
    near((await row(target, ordinary.value))!.expires_at.getTime() - Date.now(), 12 * hour, 'an ordinary session is untouched');
    await settings(target, { 'session.rememberMeDays': 20 });
    near((await row(target, remembered.value))!.expires_at.getTime() - Date.now(), 5 * day, 'raising the days lengthens nothing');

    for (const off of [false, null]) {
      await settings(target, { 'session.rememberMe': true });
      const session = await signIn(target, true);
      await settings(target, { 'session.rememberMe': off });
      const stored = (await row(target, session.value))!;
      assert.equal(stored.remembered, false, `turned off with ${off}`);
      near(stored.expires_at.getTime() - Date.now(), 12 * hour, `at most session.ttlHours with ${off}`);
      // Still signed in, as an ordinary session that is never renewed.
      assert.equal((await target.app.inject({ method: 'GET', url: '/api/member/session', headers: { cookie: session.value } })).statusCode, 200);
    }
  });

  it('applies config.yaml at startup: Remember me off ends remembering, and fewer days cap the sessions', async () => {
    await settings(target, { 'session.rememberMe': true, 'session.rememberMeDays': 30 });
    const first = await signIn(target, true);
    const second = await signIn(target, true);

    const shorter = await createTestServer({ database: target.database, dataDir: target.dataDir, config: `${rateLimits}session:\n  rememberMeDays: 3\n` });
    servers.push(shorter);
    near((await row(target, first.value))!.expires_at.getTime() - Date.now(), 3 * day, 'capped at startup');
    assert.equal((await row(target, first.value))!.remembered, true);

    const off = await createTestServer({ database: target.database, dataDir: target.dataDir, config: `${rateLimits}session:\n  rememberMe: false\n` });
    servers.push(off);
    const stored = (await row(target, second.value))!;
    assert.equal(stored.remembered, false);
    near(stored.expires_at.getTime() - Date.now(), 12 * hour, 'at most session.ttlHours');
    await shorter.close();
    await off.close();
  });

  it('keeps the session remembered through the member\'s own password change, and ends it on every Admin change that ends access', async () => {
    await settings(target, { 'session.rememberMe': true, 'session.rememberMeDays': 10 });
    const session = await signIn(target, true);
    const changed = await target.app.inject({
      method: 'POST', url: '/api/member/password', headers: { ...csrf, cookie: session.value },
      payload: { currentPassword: member.password, password: 'Apollo-Password-2!' },
    });
    assert.equal(changed.statusCode, 200, changed.body);
    const renewed = cookieFrom(changed, cookieName);
    near(maxAge(setCookies(changed).at(-1)!), 10 * day, 'the new cookie is remembered');
    assert.equal((await row(target, renewed.split(';')[0]))!.remembered, true);
    member.password = 'Apollo-Password-2!';

    // MEM-7: a role change, a deactivation, a new password and deletion each end remembered sessions like any other.
    const changes: Array<() => Promise<void>> = [
      async () => { await target.app.inject({ method: 'PUT', url: `/api/admin/members/${memberId}`, headers: { ...csrf, cookie: adminCookie }, payload: { role: 'Moderator', isActive: true } }); },
      async () => { await target.app.inject({ method: 'PUT', url: `/api/admin/members/${memberId}`, headers: { ...csrf, cookie: adminCookie }, payload: { role: 'Moderator', isActive: false } }); },
      async () => {
        await target.app.inject({ method: 'PUT', url: `/api/admin/members/${memberId}`, headers: { ...csrf, cookie: adminCookie }, payload: { role: 'Editor', isActive: true } });
        const reply = await target.app.inject({ method: 'POST', url: `/api/admin/members/${memberId}/password`, headers: { ...csrf, cookie: adminCookie }, payload: { password: member.password } });
        assert.equal(reply.statusCode, 200, reply.body);
      },
      async () => { await target.app.inject({ method: 'POST', url: `/api/admin/members/${memberId}/logout`, headers: { 'x-agt-request': '1', cookie: adminCookie } }); },
    ];
    for (const [index, change] of changes.entries()) {
      // Reactivated before signing in, where the previous change deactivated the member.
      await target.app.inject({ method: 'PUT', url: `/api/admin/members/${memberId}`, headers: { ...csrf, cookie: adminCookie }, payload: { role: index === 1 ? 'Editor' : index === 2 ? 'Moderator' : 'Editor', isActive: true } });
      const current = await signIn(target, true);
      assert.equal((await row(target, current.value))!.remembered, true);
      await change();
      assert.equal(await row(target, current.value), undefined, `change ${index + 1} ends the remembered session`);
    }
  });

  it('is never offered to the Admin: the Admin\'s sign-in refuses rememberMe', async () => {
    const reply = await target.app.inject({ method: 'POST', url: '/api/admin/login', headers: csrf, payload: { username: 'keeper', password: 'Admin-Password-1!', rememberMe: true } });
    assert.equal(reply.statusCode, 400);
    const wrongType = await target.app.inject({ method: 'POST', url: '/api/member/login', headers: csrf, payload: { ...member, rememberMe: 'yes' } });
    assert.equal(wrongType.statusCode, 400);
  });
});
