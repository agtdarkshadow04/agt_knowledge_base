import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import pg from 'pg';
import { connectionParameters } from '../db.js';
import { closeTestServers, createTestServer, testDatabaseUrl, type TestServer } from './postgres.js';

/**
 * Sign out on all devices and the Admin's Sign out (#79, spec MEM-11) on a real
 * PostgreSQL database: each ends every session of one member and no one
 * else's, writes only session rows, and keeps the member's account active.
 */

const csrf = { 'x-agt-request': '1', 'content-type': 'application/json' };
const memberCookieName = 'agt_knowledge_base_member_session';
const servers: TestServer[] = [];
let target: TestServer;
let adminCookie = '';
const members: Record<'apollo' | 'hermes', { id: string; password: string }> = {
  apollo: { id: '', password: 'Apollo-Password-1!' },
  hermes: { id: '', password: 'Hermes-Password-1!' },
};

function cookieFrom(reply: { headers: Record<string, unknown> }, name: string) {
  const cookies = ([] as string[]).concat((reply.headers['set-cookie'] as string | string[] | undefined) ?? []);
  const found = cookies.find((cookie) => cookie.startsWith(`${name}=`));
  assert.ok(found, `no ${name} cookie`);
  return found;
}

async function signIn(name: keyof typeof members) {
  const reply = await target.app.inject({ method: 'POST', url: '/api/member/login', headers: csrf, payload: { username: name, password: members[name].password } });
  assert.equal(reply.statusCode, 200, reply.body);
  return cookieFrom(reply, memberCookieName).split(';')[0];
}

async function signedIn(cookie: string) {
  return (await target.app.inject({ method: 'GET', url: '/api/member/session', headers: { cookie } })).statusCode === 200;
}

async function query(sql: string, values: unknown[] = []) {
  const url = connectionParameters({ connectionString: testDatabaseUrl(), ssl: false });
  const client = new pg.Client({ host: url.host, port: url.port, user: url.user, password: url.password, database: target.database });
  await client.connect();
  try {
    return (await client.query(sql, values)).rows;
  } finally {
    await client.end();
  }
}

before(async () => {
  target = await createTestServer({ config: 'rateLimits:\n  login:\n    max: 100\n' });
  servers.push(target);
  const setup = await target.app.inject({
    method: 'POST', url: '/api/setup', headers: csrf,
    payload: { setupPassword: 'test-setup-password-1A!', username: 'keeper', password: 'Admin-Password-1!' },
  });
  assert.equal(setup.statusCode, 201, setup.body);
  adminCookie = cookieFrom(setup, 'agt_knowledge_base_session').split(';')[0];
  for (const name of ['apollo', 'hermes'] as const) {
    const created = await target.app.inject({
      method: 'POST', url: '/api/admin/members', headers: { ...csrf, cookie: adminCookie },
      payload: { username: name, displayName: name, role: 'Editor', password: members[name].password },
    });
    assert.equal(created.statusCode, 201, created.body);
    members[name].id = JSON.parse(created.body).member.id;
  }
});

after(async () => {
  await closeTestServers(servers);
});

describe('Sign out on all devices (#79)', () => {
  it('ends only the current session without a body, and every session of the member with allDevices', async () => {
    const [phone, laptop, tablet] = [await signIn('apollo'), await signIn('apollo'), await signIn('apollo')];
    const other = await signIn('hermes');

    const plain = await target.app.inject({ method: 'POST', url: '/api/member/logout', headers: { 'x-agt-request': '1', cookie: tablet } });
    assert.equal(plain.statusCode, 204, plain.body);
    assert.deepEqual([await signedIn(phone), await signedIn(laptop), await signedIn(tablet)], [true, true, false]);

    const everywhere = await target.app.inject({ method: 'POST', url: '/api/member/logout', headers: { ...csrf, cookie: phone }, payload: { allDevices: true } });
    assert.equal(everywhere.statusCode, 204, everywhere.body);
    assert.match(cookieFrom(everywhere, memberCookieName), /^agt_knowledge_base_member_session=; Path=\/; Max-Age=0/);
    assert.deepEqual([await signedIn(phone), await signedIn(laptop)], [false, false]);
    assert.equal(await signedIn(other), true, 'another member stays signed in');
    assert.deepEqual(await query('SELECT count(*)::int AS count FROM member_sessions WHERE user_id = $1', [members.apollo.id]), [{ count: 0 }]);

    // The account is untouched: the member signs in again.
    assert.equal(await signedIn(await signIn('apollo')), true);

    await target.logs.flush();
    const audit = await query("SELECT actor, outcome, details FROM logs.audit_log WHERE action = 'deleteMemberSession' ORDER BY at");
    assert.deepEqual(audit.map((entry) => [entry.actor, entry.outcome, entry.details?.allDevices ?? null]), [['apollo', 'success', null], ['apollo', 'success', true]]);
  });

  it('needs the CSRF header and a member session', async () => {
    const cookie = await signIn('hermes');
    const withoutCsrf = await target.app.inject({ method: 'POST', url: '/api/member/logout', headers: { 'content-type': 'application/json', cookie }, payload: { allDevices: true } });
    assert.equal(withoutCsrf.statusCode, 403);
    const withoutSession = await target.app.inject({ method: 'POST', url: '/api/member/logout', headers: csrf, payload: { allDevices: true } });
    assert.equal(withoutSession.statusCode, 401);
    // The Admin's cookie never stands in for a member's (MEM-5).
    const asAdmin = await target.app.inject({ method: 'POST', url: '/api/member/logout', headers: { ...csrf, cookie: adminCookie }, payload: { allDevices: true } });
    assert.equal(asAdmin.statusCode, 401);
    assert.equal(await signedIn(cookie), true);
  });
});

describe('the Admin\'s Sign out (#79)', () => {
  it('ends every session of one member without deactivating them', async () => {
    const [first, second] = [await signIn('apollo'), await signIn('apollo')];
    const other = await signIn('hermes');
    const reply = await target.app.inject({ method: 'POST', url: `/api/admin/members/${members.apollo.id}/logout`, headers: { 'x-agt-request': '1', cookie: adminCookie } });
    assert.equal(reply.statusCode, 204, reply.body);
    assert.deepEqual([await signedIn(first), await signedIn(second), await signedIn(other)], [false, false, true]);
    const [member] = await query('SELECT is_active FROM local_users WHERE id = $1', [members.apollo.id]);
    assert.equal(member.is_active, true);
    assert.equal(await signedIn(await signIn('apollo')), true, 'the member signs in again');

    await target.logs.flush();
    const [entry] = await query("SELECT actor_type, actor, target_id, outcome FROM logs.audit_log WHERE action = 'deleteMemberSessions'");
    assert.deepEqual(entry, { actor_type: 'admin', actor: 'keeper', target_id: members.apollo.id, outcome: 'success' });
  });

  it('answers 404 for an unknown member, and only to the Admin with the CSRF header', async () => {
    const unknown = await target.app.inject({ method: 'POST', url: '/api/admin/members/00000000-0000-4000-8000-00000000abcd/logout', headers: { 'x-agt-request': '1', cookie: adminCookie } });
    assert.equal(unknown.statusCode, 404);
    assert.equal(JSON.parse(unknown.body).error, 'not_found');

    const cookie = await signIn('hermes');
    const url = `/api/admin/members/${members.apollo.id}/logout`;
    const asMember = await target.app.inject({ method: 'POST', url, headers: { 'x-agt-request': '1', cookie } });
    assert.equal(asMember.statusCode, 401, 'a member session cannot call it (MEM-5)');
    const withoutCsrf = await target.app.inject({ method: 'POST', url, headers: { cookie: adminCookie } });
    assert.equal(withoutCsrf.statusCode, 403);
    assert.equal(await signedIn(cookie), true);
  });
});
