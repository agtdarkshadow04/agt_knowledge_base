import assert from 'node:assert/strict';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import yauzl from 'yauzl';
import { withDataWrite } from '../dataWrite.js';
import pg from 'pg';
import { connectionParameters, MIGRATIONS } from '../db.js';
import { detectImageType, ImageService, imageReferences, startImageExpiry, unusedImageHours, validateImage } from '../images.js';
import { assertMatches, rejectsMatching } from './helpers.js';
import { closeTestServers, createTestDatabase, createTestServer, testDatabaseUrl, type TestServer, type TestServerOptions } from './postgres.js';

/**
 * Images in articles (#74) and their management (spec §7.4): the SEC-9 checks
 * of an upload, who may read an image (visibility regressions, SECURITY.md),
 * recording uses on save and refusing another article's or member's image
 * (UPL-2), unused images when their article goes, the expiry of unused
 * uploads (UPL-3) and its race with a save, deleted members (UPL-1), the
 * migration of 3.0.0 data (UPL-8), and backups that carry the files (BAK-2,
 * BAK-3, BAK-4, BAK-10), on a real PostgreSQL database.
 */

const csrf = { 'x-agt-request': '1', 'content-type': 'application/json' };
const adminPassword = 'Admin-Password-1!';
const memberPassword = 'Member-Password-1!';
const servers: TestServer[] = [];

after(async () => {
  await closeTestServers(servers);
});

/** A real 1×1 PNG. */
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);
const gif = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(40, 2)]);
const webp = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([40, 0, 0, 0]), Buffer.from('WEBPVP8 ', 'latin1'), Buffer.alloc(40, 3)]);
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

describe('image checks (SEC-9)', () => {
  it('detects PNG, JPEG, WebP and GIF by their magic bytes, and nothing else', () => {
    assert.equal(detectImageType(png), 'image/png');
    assert.equal(detectImageType(jpeg), 'image/jpeg');
    assert.equal(detectImageType(webp), 'image/webp');
    assert.equal(detectImageType(gif), 'image/gif');
    for (const other of [svg, Buffer.from('<html></html>'), Buffer.from('%PDF-1.7\n'), Buffer.alloc(0), png.subarray(0, 10)]) {
      assert.equal(detectImageType(other), null);
    }
  });

  it('refuses SVG, a declared type or extension of another type, an empty file and one over the limit', () => {
    assert.equal(validateImage(png, { declaredMime: 'image/png', fileName: 'map.PNG' }), 'image/png');
    assert.equal(validateImage(jpeg, { declaredMime: 'image/jpg', fileName: 'photo.jpeg' }), 'image/jpeg');
    assert.equal(validateImage(gif, { declaredMime: 'application/octet-stream', fileName: 'no-extension' }), 'image/gif');
    assert.throws(() => validateImage(svg, { declaredMime: 'image/svg+xml', fileName: 'x.svg' }), { statusCode: 415, error: 'image_rejected' });
    assert.throws(() => validateImage(png, { declaredMime: 'image/gif' }), { statusCode: 415, error: 'image_rejected' });
    assert.throws(() => validateImage(png, { fileName: 'page.html' }), { statusCode: 415, error: 'image_rejected' });
    assert.throws(() => validateImage(png, { fileName: 'map.jpg' }), { statusCode: 415, error: 'image_rejected' });
    assert.throws(() => validateImage(Buffer.alloc(0)), { statusCode: 400, error: 'file_required' });
    assert.throws(() => validateImage(png, { maxBytes: png.length - 1 }), { statusCode: 413, error: 'file_too_large' });
    // No setting raises the limit above 10 MB.
    assert.throws(() => validateImage(Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)]), { maxBytes: 50 * 1024 * 1024 }), { statusCode: 413 });
  });

  it('finds every image path in Markdown once, lowercase, and ignores malformed IDs', () => {
    const id = '0B6C2F1E-7D4A-4C1E-9A52-3F0E8D2B6A71';
    const content = `![a](/api/images/${id}) ![b](/api/images/${id.toLowerCase()}) [c](https://example.com/api/images/not-an-id) /api/images/${id}0`;
    assert.deepEqual(imageReferences(content), [id.toLowerCase()]);
  });
});

async function server(config = '', options: Omit<TestServerOptions, 'config'> = {}) {
  const created = await createTestServer({ ...options, config });
  servers.push(created);
  const setup = await created.app.inject({
    method: 'POST', url: '/api/setup', headers: csrf,
    payload: { setupPassword: 'test-setup-password-1A!', username: 'keeper', password: adminPassword },
  });
  assert.equal(setup.statusCode, 201, setup.body);
  const admin = cookieFrom(setup, 'agt_knowledge_base_session');
  const members: Record<string, string> = {};
  const ids: Record<string, string> = {};
  for (const [username, role, securityLevel] of [['scribe', 'Moderator', 5], ['reader', 'Editor', 0], ['other', 'Editor', 5], ['guest', 'Editor', 0]] as const) {
    const created_ = await created.app.inject({
      method: 'POST', url: '/api/admin/members', headers: { ...csrf, cookie: admin },
      payload: { username, displayName: username, role, securityLevel, password: memberPassword },
    });
    assert.equal(created_.statusCode, 201, created_.body);
    ids[username] = (JSON.parse(created_.body) as { member: { id: string } }).member.id;
    const login = await created.app.inject({ method: 'POST', url: '/api/member/login', headers: csrf, payload: { username, password: memberPassword } });
    assert.equal(login.statusCode, 200, login.body);
    members[username] = cookieFrom(login, 'agt_knowledge_base_member_session');
  }
  return { target: created, admin, scribe: members.scribe, reader: members.reader, other: members.other, guest: members.guest, ids };
}

function cookieFrom(reply: { headers: Record<string, unknown> }, name: string) {
  const cookies = ([] as string[]).concat((reply.headers['set-cookie'] as string | string[] | undefined) ?? []);
  const found = cookies.find((cookie) => cookie.startsWith(`${name}=`));
  assert.ok(found, `no ${name} cookie`);
  return found.split(';')[0];
}

function form(field: string, file: Buffer, fileName: string, type: string, extra = '') {
  const boundary = `----agt${Math.random().toString(16).slice(2)}`;
  const body = Buffer.concat([
    Buffer.from(`${extra ? `--${boundary}\r\nContent-Disposition: form-data; name="${extra}"\r\n\r\nx\r\n` : ''}--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${fileName}"\r\nContent-Type: ${type}\r\n\r\n`),
    file,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

function upload(target: TestServer, member: string | null, file = png, fileName = 'map.png', type = 'image/png', options: { field?: string; extra?: string; csrf?: boolean } = {}) {
  const multipart = form(options.field ?? 'image', file, fileName, type, options.extra);
  return target.app.inject({
    method: 'POST', url: '/api/images',
    headers: { ...(options.csrf === false ? {} : { 'x-agt-request': '1' }), ...(member ? { cookie: member } : {}), 'content-type': multipart.contentType },
    payload: multipart.body,
  });
}

async function uploaded(target: TestServer, member: string, file = png) {
  const type = detectImageType(file)!;
  const reply = await upload(target, member, file, `upload.${type.slice('image/'.length)}`, type);
  assert.equal(reply.statusCode, 201, reply.body);
  return JSON.parse(reply.body) as { id: string; url: string; mimeType: string; size: number };
}

function readImage(target: TestServer, id: string, member: string | null = null) {
  return target.app.inject({ method: 'GET', url: `/api/images/${id}`, headers: member ? { cookie: member } : {} });
}

function writeArticle(target: TestServer, member: string, content: string, visibility: string | number = 'Public', id?: string, version?: number) {
  return target.app.inject({
    method: id ? 'PUT' : 'POST', url: id ? `/api/articles/${id}` : '/api/articles', headers: { ...csrf, cookie: member },
    payload: { title: 'Portal glyphs', content, tagIds: [], visibility, ...(version ? { version } : {}) },
  });
}

const showing = (url: string) => `The glyph chart for this portal:\n\n![Glyph chart](${url})\n`;

function uploadsDir(target: TestServer) {
  return join(target.dataDir, 'uploads');
}

function storedFiles(target: TestServer) {
  return existsSync(uploadsDir(target)) ? readdirSync(uploadsDir(target)).sort() : [];
}

/** Whether the upload is unused (UPL-1) and which articles use it (UPL-2). */
async function imageState(target: TestServer, id: string) {
  const pool = await target.context.db.pool();
  const row = await pool.query<{ unused: boolean }>('SELECT unused_since IS NOT NULL AS unused FROM article_images WHERE id = $1', [id]);
  const uses = await pool.query<{ target_id: string }>(`SELECT target_id::text FROM upload_uses WHERE upload_id = $1 AND target_type = 'article' ORDER BY target_id`, [id]);
  return { unused: row.rows[0]?.unused, uses: uses.rows.map((use) => use.target_id) };
}

describe('uploading and reading images (#74)', () => {
  it('stores a member\'s upload under a new name and shows it only to them until an article uses it', async () => {
    const { target, scribe, reader, admin } = await server();
    const image = await uploaded(target, scribe);
    assert.match(image.id, /^[0-9a-f-]{36}$/);
    assert.equal(image.url, `/api/images/${image.id}`);
    assert.deepEqual({ mimeType: image.mimeType, size: image.size }, { mimeType: 'image/png', size: png.length });
    assert.deepEqual(storedFiles(target), [`${image.id}.png`]);

    const own = await readImage(target, image.id, scribe);
    assert.equal(own.statusCode, 200);
    assert.deepEqual(own.rawPayload, png);
    assert.equal(own.headers['content-type'], 'image/png');
    assert.equal(own.headers['content-disposition'], 'inline');
    assert.equal(own.headers['x-content-type-options'], 'nosniff');
    assert.match(String(own.headers['cache-control']), /no-store/);
    // Nobody else sees a pending upload: visitors, other members, nor the Admin cookie (never read on this route).
    for (const cookie of [null, reader, admin]) assert.equal((await readImage(target, image.id, cookie)).statusCode, 404);
    // API-5: a malformed or unknown ID is 404 too.
    assert.equal((await readImage(target, 'not-an-id')).statusCode, 404);
    assert.equal((await readImage(target, '0b6c2f1e-7d4a-4c1e-9a52-3f0e8d2b6a71', scribe)).statusCode, 404);
  });

  it('requires a member session and the CSRF header, and refuses what SEC-9 refuses', async () => {
    const { target, scribe } = await server('uploads:\n  maxImageBytes: 2048\n');
    assert.equal((await upload(target, null)).statusCode, 401);
    assert.equal((await upload(target, scribe, png, 'map.png', 'image/png', { csrf: false })).statusCode, 403);
    for (const [file, name, type] of [[svg, 'x.svg', 'image/svg+xml'], [svg, 'x.png', 'image/png'], [png, 'map.png', 'image/gif'], [png, 'map.gif', 'image/png']] as const) {
      const reply = await upload(target, scribe, file, name, type);
      assert.equal(reply.statusCode, 415, `${name} ${type}`);
      assert.equal(JSON.parse(reply.body).error, 'image_rejected');
    }
    const large = await upload(target, scribe, Buffer.concat([png, Buffer.alloc(4096)]));
    assert.equal(large.statusCode, 413);
    assert.deepEqual(JSON.parse(large.body).params, { maxBytes: 2048 });
    assert.equal((await upload(target, scribe, png, 'map.png', 'image/png', { field: 'backup' })).statusCode, 400);
    assert.equal((await upload(target, scribe, png, 'map.png', 'image/png', { extra: 'action' })).statusCode, 400);
    const json = await target.app.inject({ method: 'POST', url: '/api/images', headers: { ...csrf, cookie: scribe }, payload: {} });
    assert.equal(json.statusCode, 415);
    assert.equal(JSON.parse(json.body).error, 'multipart_required');
    // Nothing refused is left behind (temporary files under backupsDir are always deleted, SEC-10).
    assert.deepEqual(storedFiles(target), []);
    assert.deepEqual(readdirSync(join(target.dataDir, 'backups', 'tmp')), []);
    assert.equal(JSON.parse((await target.app.inject({ method: 'GET', url: '/api/settings/public' })).body).uploads.maxImageBytes, 2048);
  });

  it('attaches the image on save and lets readers of the article read it, at their level only', async () => {
    const { target, scribe, reader, other, admin } = await server();
    const publicImage = await uploaded(target, scribe);
    const created = await writeArticle(target, scribe, showing(publicImage.url));
    assert.equal(created.statusCode, 201, created.body);
    for (const cookie of [null, reader, other, scribe]) assert.equal((await readImage(target, publicImage.id, cookie)).statusCode, 200);

    // A level-3 article's image: members at level 3 or more only; visitors and level-0 members get 404.
    const secret = await uploaded(target, scribe);
    assert.equal((await writeArticle(target, scribe, showing(secret.url), 3)).statusCode, 201);
    assert.equal((await readImage(target, secret.id, other)).statusCode, 200);
    for (const cookie of [null, reader]) assert.equal((await readImage(target, secret.id, cookie)).statusCode, 404);

    // The route (auth: 'viewer', MEM-5) reads an unknown or ended member session as a visitor's and never
    // answers 401; the Admin's session counts for nothing.
    const stale = 'agt_knowledge_base_member_session=not-a-session';
    assert.equal((await readImage(target, publicImage.id, stale)).statusCode, 200);
    for (const cookie of [stale, admin]) assert.equal((await readImage(target, secret.id, cookie)).statusCode, 404);

    // Visitors read nothing while public browsing is off.
    const off = await target.app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { ...csrf, cookie: admin }, payload: { values: { 'access.allowPublicBrowsing': false } } });
    assert.equal(off.statusCode, 200, off.body);
    assert.equal((await readImage(target, publicImage.id)).statusCode, 404);
    assert.equal((await readImage(target, publicImage.id, reader)).statusCode, 200);
  });

  it('refuses another article\'s image and another member\'s upload, so an image never moves to a lower level', async () => {
    const { target, scribe, other } = await server();
    const secret = await uploaded(target, scribe);
    const article = await writeArticle(target, scribe, showing(secret.url), 5);
    assert.equal(article.statusCode, 201, article.body);
    // Copying the URL into a Public article would show it to everyone.
    for (const author of [scribe, other]) {
      const copied = await writeArticle(target, author, showing(secret.url));
      assert.equal(copied.statusCode, 400, copied.body);
      assert.deepEqual(JSON.parse(copied.body).fields.map((field: { field: string; code: string; params?: object }) => [field.field, field.code, field.params]), [['content', 'not_allowed', { reason: 'image_unavailable' }]]);
    }
    const pending = await uploaded(target, scribe);
    const stolen = await writeArticle(target, other, showing(pending.url));
    assert.equal(stolen.statusCode, 400);
    // The refused write changed nothing: the upload is still pending and only its uploader's.
    assert.equal((await readImage(target, pending.id, other)).statusCode, 404);
    assert.equal((await readImage(target, pending.id, scribe)).statusCode, 200);
    // An image that does not exist (or expired in the meantime, UPL-2) cannot be added either.
    const unknown = await writeArticle(target, other, showing('/api/images/0b6c2f1e-7d4a-4c1e-9a52-3f0e8d2b6a71'));
    assert.equal(unknown.statusCode, 400, unknown.body);
    assert.deepEqual(JSON.parse(unknown.body).fields.map((field: { code: string; params?: object }) => [field.code, field.params]), [['not_allowed', { reason: 'image_unavailable' }]]);
  });

  it('lets an article keep showing an image that no longer exists, but not add one (UPL-2, UPL-4)', async () => {
    const { target, scribe } = await server();
    const image = await uploaded(target, scribe);
    const created = await writeArticle(target, scribe, showing(image.url));
    assert.equal(created.statusCode, 201, created.body);
    let article = JSON.parse(created.body) as { id: string; version: number };
    // The image goes (as an Admin's delete will make it go) while the article still shows it.
    const pool = await target.context.db.pool();
    await pool.query('DELETE FROM article_images WHERE id = $1', [image.id]);
    const kept = await writeArticle(target, scribe, `${showing(image.url)}\nA line added below the missing image.`, 'Public', article.id, article.version);
    assert.equal(kept.statusCode, 200, kept.body);
    article = JSON.parse(kept.body);
    const gone = '/api/images/6f9d1c2a-5b3e-4d7f-8a91-2c4e6b8d0f13';
    const added = await writeArticle(target, scribe, `${showing(image.url)}\n${showing(gone)}`, 'Public', article.id, article.version);
    assert.equal(added.statusCode, 400, added.body);
  });

  it('takes a thumbnail under the same rules as an image in the content, and readers of the article read it (3.1.0)', async () => {
    const { target, scribe, reader, other } = await server();
    const thumbnail = await uploaded(target, scribe);
    const write = (member: string, body: Record<string, unknown>, id?: string) => target.app.inject({
      method: id ? 'PUT' : 'POST', url: id ? `/api/articles/${id}` : '/api/articles', headers: { ...csrf, cookie: member },
      payload: { title: 'Portal glyphs', content: showing('/api/images/none').replace('![Glyph chart](/api/images/none)', 'No image here yet.'), tagIds: [], visibility: 'Public', ...body },
    });
    const fields = (reply: { body: string }) => JSON.parse(reply.body).fields.map((field: { field: string; code: string; params?: object }) => [field.field, field.code, field.params]);

    // Another member's pending upload, an unknown image and an image of another article are refused on thumbnailImageId.
    const stolen = await write(other, { thumbnailImageId: thumbnail.id });
    assert.equal(stolen.statusCode, 400, stolen.body);
    assert.deepEqual(fields(stolen), [['thumbnailImageId', 'not_allowed', { reason: 'image_unavailable' }]]);
    const unknown = await write(scribe, { thumbnailImageId: '0b6c2f1e-7d4a-4c1e-9a52-3f0e8d2b6a71' });
    assert.deepEqual(fields(unknown), [['thumbnailImageId', 'not_allowed', { reason: 'image_unavailable' }]]);
    const malformed = await write(scribe, { thumbnailImageId: 'not-an-id' });
    assert.equal(malformed.statusCode, 400, malformed.body);

    // The uploader's own upload: a use of the article, in the response in member and public reads, and in the list.
    const created = await write(scribe, { thumbnailImageId: thumbnail.id.toUpperCase() });
    assert.equal(created.statusCode, 201, created.body);
    const article = JSON.parse(created.body) as { id: string; version: number; thumbnail: string | null; content: string };
    assert.equal(article.thumbnail, thumbnail.url);
    assert.deepEqual(await imageState(target, thumbnail.id), { unused: false, uses: [article.id] });
    const publicRead = JSON.parse((await target.app.inject({ method: 'GET', url: `/api/articles/${article.id}` })).body) as { thumbnail: string };
    assert.equal(publicRead.thumbnail, thumbnail.url);
    const list = JSON.parse((await target.app.inject({ method: 'GET', url: '/api/articles' })).body) as { items: Array<{ id: string; thumbnail: string | null }> };
    assert.equal(list.items.find((item) => item.id === article.id)?.thumbnail, thumbnail.url);
    for (const cookie of [null, reader, other]) assert.equal((await readImage(target, thumbnail.id, cookie)).statusCode, 200);
    // Another article cannot take it, so it never shows at a lower level.
    assert.deepEqual(fields(await write(scribe, { thumbnailImageId: thumbnail.id })), [['thumbnailImageId', 'not_allowed', { reason: 'image_unavailable' }]]);
    // A level-3 article's thumbnail is read at its level only (SEC-9).
    const secret = await uploaded(target, scribe);
    assert.equal((await write(scribe, { visibility: 3, thumbnailImageId: secret.id })).statusCode, 201);
    assert.equal((await readImage(target, secret.id, other)).statusCode, 200);
    for (const cookie of [null, reader]) assert.equal((await readImage(target, secret.id, cookie)).statusCode, 404);

    // Left out, an update keeps it (a 3.0.0 client never removes it); a change of the thumbnail alone is a change.
    const kept = await write(scribe, { content: `${article.content}\nOne more line.`, version: article.version }, article.id);
    assert.equal(kept.statusCode, 200, kept.body);
    const keptArticle = JSON.parse(kept.body) as { version: number; content: string; thumbnail: string | null };
    assert.equal(keptArticle.thumbnail, thumbnail.url);
    const removed = await write(scribe, { content: keptArticle.content, thumbnailImageId: null, version: keptArticle.version }, article.id);
    assert.equal(removed.statusCode, 200, removed.body);
    const removedArticle = JSON.parse(removed.body) as { version: number; thumbnail: string | null };
    assert.equal(removedArticle.thumbnail, null);
    // Removed from the article, the image stays its use while a revision names it (UPL-2), and readers still read it.
    assert.deepEqual(await imageState(target, thumbnail.id), { unused: false, uses: [article.id] });
    assert.equal((await readImage(target, thumbnail.id, reader)).statusCode, 200);

    // Revisions carry it, and restoring one brings it back.
    const revisions = JSON.parse((await target.app.inject({ method: 'GET', url: `/api/member/articles/${article.id}/revisions`, headers: { cookie: scribe } })).body) as { items: Array<{ version: number; thumbnail: string | null }> };
    assert.deepEqual(revisions.items.map((revision) => [revision.version, revision.thumbnail]), [[3, null], [2, thumbnail.url], [1, thumbnail.url]]);
    const restored = await target.app.inject({
      method: 'POST', url: `/api/articles/${article.id}/revisions/1/restore`, headers: { ...csrf, cookie: scribe }, payload: { currentVersion: removedArticle.version },
    });
    assert.equal(restored.statusCode, 200, restored.body);
    assert.equal((JSON.parse(restored.body) as { thumbnail: string }).thumbnail, thumbnail.url);
  });

  it('reads a deleted thumbnail as none, keeps its ID for a save, and never lets a save add a missing one (UPL-4)', async () => {
    const { target, scribe, admin } = await server();
    const thumbnail = await uploaded(target, scribe);
    const created = await target.app.inject({
      method: 'POST', url: '/api/articles', headers: { ...csrf, cookie: scribe },
      payload: { title: 'Portal glyphs', content: 'Notes about the portal and its glyphs.', tagIds: [], visibility: 'Public', thumbnailImageId: thumbnail.id },
    });
    assert.equal(created.statusCode, 201, created.body);
    const article = JSON.parse(created.body) as { id: string; version: number };
    assert.equal((await adminDelete(target, admin, thumbnail.id)).statusCode, 204);
    // The version is unchanged (no revision records the delete); the thumbnail reads as none everywhere.
    const read = JSON.parse((await target.app.inject({ method: 'GET', url: `/api/articles/${article.id}`, headers: { cookie: scribe } })).body) as { version: number; thumbnail: string | null };
    assert.deepEqual([read.version, read.thumbnail], [article.version, null]);
    // An editor opened before the delete may still send its ID: an earlier version named it, so the save keeps it.
    const stale = await target.app.inject({
      method: 'PUT', url: `/api/articles/${article.id}`, headers: { ...csrf, cookie: scribe },
      payload: { title: 'Portal glyphs', content: 'Notes about the portal and its glyphs, updated.', tagIds: [], visibility: 'Public', thumbnailImageId: thumbnail.id, version: article.version },
    });
    assert.equal(stale.statusCode, 200, stale.body);
    assert.equal((JSON.parse(stale.body) as { thumbnail: string | null }).thumbnail, null);
    // Another article cannot take the deleted ID.
    const other = await target.app.inject({
      method: 'POST', url: '/api/articles', headers: { ...csrf, cookie: scribe },
      payload: { title: 'Other glyphs', content: 'Notes about another portal and its glyphs.', tagIds: [], visibility: 'Public', thumbnailImageId: thumbnail.id },
    });
    assert.equal(other.statusCode, 400, other.body);
  });

  it('keeps an image while any revision shows it, which with the complete history (#86) is until its article is deleted', async () => {
    const { target, scribe } = await server();
    const image = await uploaded(target, scribe);
    const created = await writeArticle(target, scribe, showing(image.url));
    let article = JSON.parse(created.body) as { id: string; version: number };
    for (let step = 0; step < 7; step += 1) {
      const updated = await writeArticle(target, scribe, `No picture any more, edit number ${step + 1} of this article.`, 'Public', article.id, article.version);
      assert.equal(updated.statusCode, 200, updated.body);
      article = JSON.parse(updated.body);
      // The first revision still shows it, so it stays: restoring that revision shows it again.
      assert.deepEqual(storedFiles(target), [`${image.id}.png`]);
      assert.equal((await readImage(target, image.id)).statusCode, 200, 'an old revision still shows it');
    }
    assert.deepEqual(await imageState(target, image.id), { unused: false, uses: [article.id] });
    const removed = await target.app.inject({ method: 'DELETE', url: `/api/articles/${article.id}?version=${article.version}`, headers: { 'x-agt-request': '1', cookie: scribe } });
    assert.equal(removed.statusCode, 204, removed.body);
    // UPL-2: deleting the article makes its image unused, in the same write. Only its uploader still reads it
    // (SEC-9), and its file stays until the expiry job (UPL-3).
    assert.deepEqual(await imageState(target, image.id), { unused: true, uses: [] });
    assert.equal((await readImage(target, image.id, scribe)).statusCode, 200);
    assert.equal((await readImage(target, image.id)).statusCode, 404);
    assert.deepEqual(storedFiles(target), [`${image.id}.png`]);
    // Its uploader may use it again in another article.
    const again = await writeArticle(target, scribe, showing(image.url), 5);
    assert.equal(again.statusCode, 201, again.body);
    assert.deepEqual(await imageState(target, image.id), { unused: false, uses: [JSON.parse(again.body).id] });
  });

  it('finds an address written in uppercase, for reading and for keeping a missing image (SEC-9, UPL-2)', async () => {
    const { target, scribe } = await server();
    const image = await uploaded(target, scribe);
    const upper = `/api/images/${image.id.toUpperCase()}`;
    const created = await writeArticle(target, scribe, showing(upper));
    assert.equal(created.statusCode, 201, created.body);
    const article = JSON.parse(created.body) as { id: string; version: number };
    // Readers of the article read the image the uppercase address shows.
    assert.equal((await readImage(target, image.id)).statusCode, 200);
    // Once the image is gone, the article can still be changed while it keeps showing the address.
    const pool = await target.context.db.pool();
    await pool.query('DELETE FROM article_images WHERE id = $1', [image.id]);
    const pinned = await target.app.inject({
      method: 'POST', url: `/api/articles/${article.id}/pinning`, headers: { ...csrf, cookie: scribe },
      payload: { isPinned: true, version: article.version },
    });
    assert.equal(pinned.statusCode, 200, pinned.body);
  });

  it('never deadlocks a save against a delete of the same article (UPL-2)', async () => {
    const { target, scribe } = await server();
    for (let round = 0; round < 15; round += 1) {
      const image = await uploaded(target, scribe);
      const created = await writeArticle(target, scribe, showing(image.url));
      assert.equal(created.statusCode, 201, created.body);
      const article = JSON.parse(created.body) as { id: string; version: number; content: string };
      const [saved, deleted] = await Promise.all([
        writeArticle(target, scribe, `${article.content}\nOne more line, round ${round}.`, 'Public', article.id, article.version),
        target.app.inject({ method: 'DELETE', url: `/api/articles/${article.id}?version=${article.version}`, headers: { 'x-agt-request': '1', cookie: scribe } }),
      ]);
      // One wins; the other answers 409 or 404, never 500.
      assert.ok([200, 409, 404].includes(saved.statusCode), `round ${round}: save ${saved.statusCode} ${saved.body}`);
      assert.ok([204, 409, 404].includes(deleted.statusCode), `round ${round}: delete ${deleted.statusCode} ${deleted.body}`);
      assert.ok(saved.statusCode === 200 || deleted.statusCode === 204, `round ${round}: neither won`);
    }
  });

  it('records each use in the save\'s write, and an upload is unused until then (UPL-1, UPL-2)', async () => {
    const { target, scribe, ids } = await server();
    const image = await uploaded(target, scribe);
    const pool = await target.context.db.pool();
    const row = await pool.query('SELECT uploader_type, uploaded_by, unused_since IS NOT NULL AS unused FROM article_images WHERE id = $1', [image.id]);
    assert.deepEqual(row.rows[0], { uploader_type: 'member', uploaded_by: ids.scribe, unused: true });
    // A refused write records nothing.
    const refused = await writeArticle(target, scribe, `${showing(image.url)}\n${showing('/api/images/6f9d1c2a-5b3e-4d7f-8a91-2c4e6b8d0f13')}`);
    assert.equal(refused.statusCode, 400);
    assert.deepEqual(await imageState(target, image.id), { unused: true, uses: [] });
    const created = await writeArticle(target, scribe, showing(image.url));
    assert.deepEqual(await imageState(target, image.id), { unused: false, uses: [JSON.parse(created.body).id] });
  });

  it('lets an uploader always read their own image, even above their level (SEC-9)', async () => {
    const { target, scribe, reader, guest } = await server();
    // A level-0 Editor writes a Public article with their image; a Moderator raises it to level 3.
    const image = await uploaded(target, reader);
    const created = await writeArticle(target, reader, showing(image.url));
    assert.equal(created.statusCode, 201, created.body);
    const article = JSON.parse(created.body) as { id: string; version: number; content: string };
    const raised = await writeArticle(target, scribe, article.content, 3, article.id, article.version);
    assert.equal(raised.statusCode, 200, raised.body);
    // Every version of the article is now above the uploader's level 0 (the first revision raised too, as an
    // older 2.x article's history can be).
    const pool = await target.context.db.pool();
    await pool.query(`UPDATE article_revisions SET visibility = '3' WHERE article_id = $1`, [article.id]);
    for (const cookie of [null, guest]) assert.equal((await readImage(target, image.id, cookie)).statusCode, 404);
    // Its uploader still reads it (SEC-9), and members at level 3 read it like the article.
    assert.equal((await readImage(target, image.id, reader)).statusCode, 200);
    assert.equal((await readImage(target, image.id, scribe)).statusCode, 200);
  });

  it('keeps a deleted member\'s uploads as a deleted member\'s (UPL-1)', async () => {
    const { target, admin, other, guest, ids } = await server();
    const used = await uploaded(target, other);
    assert.equal((await writeArticle(target, other, showing(used.url))).statusCode, 201);
    const unused = await uploaded(target, other);
    const removed = await target.app.inject({ method: 'DELETE', url: `/api/admin/members/${ids.other}`, headers: { 'x-agt-request': '1', cookie: admin } });
    assert.equal(removed.statusCode, 204, removed.body);
    const pool = await target.context.db.pool();
    const rows = await pool.query('SELECT id::text, uploader_type, uploaded_by FROM article_images ORDER BY id');
    assert.deepEqual(rows.rows.map((row) => [row.uploader_type, row.uploaded_by]), [['member', null], ['member', null]]);
    // The article's readers still read its image; nobody can take the unused one into an article.
    assert.equal((await readImage(target, used.id, guest)).statusCode, 200);
    assert.equal((await writeArticle(target, guest, showing(unused.url))).statusCode, 400);
  });

  it('expires uploads unused for more than 24 hours, as a data write (UPL-3)', async () => {
    const { target, scribe } = await server();
    const unused = await uploaded(target, scribe);
    const used = await uploaded(target, scribe);
    const article = JSON.parse((await writeArticle(target, scribe, showing(used.url))).body) as { id: string; version: number };
    const images = new ImageService(target.context);
    const later = (hours: number) => new Date(Date.now() + hours * 3_600_000);
    assert.deepEqual(await withDataWrite(target.context.db, () => images.expireUnused(new Date())), { deleted: 0, bytes: 0 });
    assert.deepEqual(await withDataWrite(target.context.db, () => images.expireUnused(later(unusedImageHours + 1))), { deleted: 1, bytes: png.length });
    assert.deepEqual(storedFiles(target), [`${used.id}.png`]);
    assert.equal((await readImage(target, unused.id, scribe)).statusCode, 404);
    // A used image never expires; once its article is deleted, it does 24 hours later.
    assert.equal((await withDataWrite(target.context.db, () => images.expireUnused(later(1000)))).deleted, 0);
    const removed = await target.app.inject({ method: 'DELETE', url: `/api/articles/${article.id}?version=${article.version}`, headers: { 'x-agt-request': '1', cookie: scribe } });
    assert.equal(removed.statusCode, 204, removed.body);
    assert.equal((await withDataWrite(target.context.db, () => images.expireUnused(later(unusedImageHours - 1)))).deleted, 0);
    assert.equal((await withDataWrite(target.context.db, () => images.expireUnused(later(unusedImageHours + 1)))).deleted, 1);
    assert.deepEqual(storedFiles(target), []);

    // The job skips a run it is not admitted to (during a restore) and logs what it deleted.
    const messages: string[] = [];
    const log = { info: (_details: object, message: string) => messages.push(message), error: (_details: object, message: string) => messages.push(message) };
    const skipped = startImageExpiry({ expireUnused: async () => { throw new Error('ran'); } }, (work) => work(), async () => null, log);
    await skipped.first;
    skipped.stop();
    const ran = startImageExpiry({ expireUnused: async () => ({ deleted: 2, bytes: 140 }) }, (work) => work(), async () => ({ release: () => undefined }), log);
    await ran.first;
    ran.stop();
    assert.deepEqual(messages, [`Deleted 2 image uploads (140 bytes) unused for more than ${unusedImageHours} hours.`]);
  });

  it('waits for a backup before it deletes, so the archive still holds the expired upload (UPL-3, BAK-8)', async () => {
    // The dump (not the tools' version check, which runs on the control connection) waits while the
    // backup holds the write lock, until the test lets it run.
    let release = () => {};
    const dumping = new Promise<void>((resolve) => { release = resolve; });
    let reached = () => {};
    const dumpStarted = new Promise<void>((resolve) => { reached = resolve; });
    const { target, admin, scribe } = await server('', {
      backupTools: (real) => async (tool, args, options) => {
        if (tool === 'pg_dump' && args.includes('--format=custom')) { reached(); await dumping; }
        return real(tool, args, options);
      },
    });
    const image = await uploaded(target, scribe);
    const pool = await target.context.db.pool();
    await pool.query(`UPDATE article_images SET unused_since = now() - interval '2 days' WHERE id = $1`, [image.id]);
    const backup = target.app.inject({ method: 'GET', url: '/api/admin/backup', headers: { cookie: admin } });
    await dumpStarted;

    // The job as server/index.ts starts it: admitted during a backup, its data write then waits for
    // the backup's write lock (BAK-8, BAK-12).
    const messages: string[] = [];
    const log = { info: (_details: object, message: string) => messages.push(message), error: (_details: object, message: string) => messages.push(message) };
    const job = startImageExpiry(
      new ImageService(target.context),
      (work) => withDataWrite(target.context.db, work),
      () => target.context.operations.admit({ routeKey: 'job image-expiry' }),
      log,
    );
    try {
      await waitingOnLock(target);
      assert.deepEqual(storedFiles(target), [`${image.id}.png`], 'nothing is deleted while the backup runs');
      release();
      const archive = await backup;
      assert.equal(archive.statusCode, 200, archive.body);
      assert.ok((await unzip(archive.rawPayload)).has(`uploads/${image.id}.png`), 'the backup holds the upload');
      await job.first;
    } finally {
      release();
      job.stop();
    }
    assert.deepEqual(messages, [`Deleted 1 image upload (${png.length} bytes) unused for more than ${unusedImageHours} hours.`]);
    assert.deepEqual(storedFiles(target), []);
  });

  it('never deletes an upload that a save is starting to use, however the two interleave (UPL-2, BAK-12)', async () => {
    const { target, scribe } = await server();
    const image = await uploaded(target, scribe);
    const pool = await target.context.db.pool();
    await pool.query(`UPDATE article_images SET unused_since = now() - interval '2 days' WHERE id = $1`, [image.id]);
    // A save holds the upload row and is clearing unused_since when the expiry job runs: the job waits for it,
    // then finds the upload used.
    const save = await pool.connect();
    try {
      await save.query('BEGIN');
      await save.query('SELECT id FROM article_images WHERE id = $1 FOR UPDATE', [image.id]);
      await save.query('UPDATE article_images SET unused_since = NULL WHERE id = $1', [image.id]);
      const expiry = withDataWrite(target.context.db, () => new ImageService(target.context).expireUnused(new Date()));
      // Until the job's lock of the unused rows (UPL-2: in ID order, before its DELETE) waits for the save's row lock.
      for (let tries = 0; ; tries += 1) {
        const waiting = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database() AND query LIKE 'SELECT id FROM article_images%FOR UPDATE'`);
        if (waiting.rows[0].n > 0) break;
        assert.ok(tries < 500, 'the expiry job never waited for the save');
        await new Promise((resolve) => setImmediate(resolve));
      }
      await save.query('COMMIT');
      assert.deepEqual(await expiry, { deleted: 0, bytes: 0 });
    } finally {
      save.release();
    }
    assert.deepEqual(storedFiles(target), [`${image.id}.png`]);
  });
});

function unzip(archive: Buffer): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(archive, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error);
      const files = new Map<string, Buffer>();
      zip.on('entry', (entry: yauzl.Entry) => {
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return reject(streamError);
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => { files.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry(); });
        });
      });
      zip.on('end', () => resolve(files));
      zip.readEntry();
    });
  });
}

async function zip(files: Map<string, Buffer>) {
  const { default: yazl } = await import('yazl');
  const archive = new yazl.ZipFile();
  for (const [path, data] of files) archive.addBuffer(data, path);
  archive.end();
  const chunks: Buffer[] = [];
  for await (const chunk of archive.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function restore(target: TestServer, admin: string, action: 'preview' | 'restore', archive: Buffer) {
  const boundary = '----agtrestore';
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="action"\r\n\r\n${action}\r\n--${boundary}\r\nContent-Disposition: form-data; name="backup"; filename="backup.zip"\r\nContent-Type: application/zip\r\n\r\n`),
    archive,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return target.app.inject({ method: 'POST', url: '/api/admin/restore', headers: { 'x-agt-request': '1', cookie: admin, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body });
}

async function signInAgain(target: TestServer, username: string, password: string, path: string, cookie: string) {
  const reply = await target.app.inject({ method: 'POST', url: path, headers: csrf, payload: { username, password } });
  assert.equal(reply.statusCode, 200, reply.body);
  return cookieFrom(reply, cookie);
}

describe('backups with images (BAK-2, BAK-3, BAK-4, BAK-10)', () => {
  it('backs up every image file and restores them with the database', async () => {
    const { target, admin, scribe } = await server();
    const image = await uploaded(target, scribe);
    const article = JSON.parse((await writeArticle(target, scribe, showing(image.url))).body) as { id: string; version: number };
    const pending = await uploaded(target, scribe, gif);

    const backup = await target.app.inject({ method: 'GET', url: '/api/admin/backup', headers: { cookie: admin } });
    assert.equal(backup.statusCode, 200, backup.body);
    const files = await unzip(backup.rawPayload);
    assert.deepEqual(files.get(`uploads/${image.id}.png`), png);
    assert.deepEqual(files.get(`uploads/${pending.id}.gif`), gif);
    const manifest = JSON.parse(files.get('manifest.json')!.toString()) as { files: Array<{ path: string }> };
    assert.ok(manifest.files.some((file) => file.path === `uploads/${image.id}.png`));

    // Change the live data: delete the article, expire its image (UPL-3), upload another.
    assert.equal((await target.app.inject({ method: 'DELETE', url: `/api/articles/${article.id}?version=${article.version}`, headers: { 'x-agt-request': '1', cookie: scribe } })).statusCode, 204);
    const pool = await target.context.db.pool();
    await pool.query(`UPDATE article_images SET unused_since = now() - interval '2 days' WHERE id = $1`, [image.id]);
    assert.equal((await withDataWrite(target.context.db, () => new ImageService(target.context).expireUnused(new Date()))).deleted, 1);
    const later = await uploaded(target, scribe, jpeg);
    assert.deepEqual(storedFiles(target), [`${pending.id}.gif`, `${later.id}.jpg`].sort());

    const preview = await restore(target, admin, 'preview', backup.rawPayload);
    assert.equal(preview.statusCode, 200, preview.body);
    assert.equal(JSON.parse(preview.body).counts.article_images, 2);
    const restored = await restore(target, admin, 'restore', backup.rawPayload);
    assert.equal(restored.statusCode, 200, restored.body);
    assert.deepEqual(JSON.parse(restored.body).warningCodes, []);
    assert.deepEqual(storedFiles(target), [`${image.id}.png`, `${pending.id}.gif`].sort());
    // Nothing is left beside the uploads folder (BAK-4 step 6.2).
    assert.deepEqual(readdirSync(target.dataDir).filter((name) => name.startsWith('uploads.')), []);
    assert.equal((await readImage(target, image.id)).statusCode, 200);
    const member = await signInAgain(target, 'scribe', memberPassword, '/api/member/login', 'agt_knowledge_base_member_session');
    assert.equal((await readImage(target, pending.id, member)).statusCode, 200);
    // The pre-restore backup kept the replaced uploads.
    const preRestore = readdirSync(join(target.dataDir, 'backups')).find((name) => name.startsWith('pre-restore-backup-') && name.endsWith('.zip'))!;
    const { readFileSync } = await import('node:fs');
    const kept = await unzip(readFileSync(join(target.dataDir, 'backups', preRestore)));
    assert.deepEqual(kept.get(`uploads/${later.id}.jpg`), jpeg);
  });

  it('refuses an archive without an image file its rows refer to, with a file no row refers to, or with a damaged one', async () => {
    const { target, admin, scribe } = await server();
    const image = await uploaded(target, scribe);
    const backup = await target.app.inject({ method: 'GET', url: '/api/admin/backup', headers: { cookie: admin } });
    const files = await unzip(backup.rawPayload);
    const path = `uploads/${image.id}.png`;
    const withManifest = async (change: (entries: Map<string, Buffer>) => void) => {
      const entries = new Map(files);
      change(entries);
      const { createHash } = await import('node:crypto');
      const manifest = JSON.parse(entries.get('manifest.json')!.toString());
      manifest.files = [...entries].filter(([name]) => name !== 'manifest.json')
        .map(([name, data]) => ({ path: name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') }));
      entries.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
      return zip(entries);
    };
    const cases: Array<[string, (entries: Map<string, Buffer>) => void]> = [
      ['missing_image', (entries) => { entries.delete(path); }],
      ['missing_image', (entries) => { entries.set('uploads/0b6c2f1e-7d4a-4c1e-9a52-3f0e8d2b6a71.png', png); }],
      ['invalid_image', (entries) => { entries.set(path, Buffer.concat([png, Buffer.from('x')])); }],
    ];
    for (const [reason, change] of cases) {
      const reply = await restore(target, admin, 'preview', await withManifest(change));
      assert.equal(reply.statusCode, 422, reply.body);
      assert.equal(JSON.parse(reply.body).params.reason, reason);
    }
    // An SVG under an image name is not even extracted: only uploads/<uuid>.<png|jpg|webp|gif> is allowed (SEC-10).
    const svgArchive = await withManifest((entries) => { entries.set(`uploads/${image.id}.svg`, svg); });
    assert.equal(JSON.parse((await restore(target, admin, 'preview', svgArchive)).body).params.reason, 'unsafe_zip');
  });

  it('puts the previous uploads back when the restore fails after replacing them (BAK-10)', async () => {
    let failAfterSwap = false;
    const created = await createTestServer({
      backupTools: (real) => async (tool, args, options) => {
        const result = await real(tool, args, options);
        if (failAfterSwap && tool === 'pg_restore' && args.includes('--clean')) {
          failAfterSwap = false;
          // The staged folder loses a file, so the step 5 health check fails after the swap.
          const staged = readdirSync(created.dataDir).find((name) => name.startsWith('uploads.restore-new-'))!;
          for (const file of readdirSync(join(created.dataDir, staged))) rmSync(join(created.dataDir, staged, file));
        }
        return result;
      },
    });
    servers.push(created);
    const setup = await created.app.inject({
      method: 'POST', url: '/api/setup', headers: csrf,
      payload: { setupPassword: 'test-setup-password-1A!', username: 'keeper', password: adminPassword },
    });
    const admin = cookieFrom(setup, 'agt_knowledge_base_session');
    await created.app.inject({
      method: 'POST', url: '/api/admin/members', headers: { ...csrf, cookie: admin },
      payload: { username: 'scribe', displayName: 'scribe', role: 'Moderator', securityLevel: 5, password: memberPassword },
    });
    const scribe = await signInAgain(created, 'scribe', memberPassword, '/api/member/login', 'agt_knowledge_base_member_session');
    const inBackup = await uploaded(created, scribe);
    assert.equal((await writeArticle(created, scribe, showing(inBackup.url))).statusCode, 201);
    const backup = await created.app.inject({ method: 'GET', url: '/api/admin/backup', headers: { cookie: admin } });
    const live = await uploaded(created, scribe, gif);
    const before = storedFiles(created);

    failAfterSwap = true;
    const reply = await restore(created, admin, 'restore', backup.rawPayload);
    assert.equal(reply.statusCode, 500, reply.body);
    assert.equal(JSON.parse(reply.body).message, 'The restore failed and was rolled back. Nothing was changed.');
    assert.deepEqual(storedFiles(created), before);
    assert.deepEqual(readdirSync(created.dataDir).filter((name) => name.startsWith('uploads.')), []);
    // The rollback restores the pre-restore dump, which has no session rows, so the member signs in again.
    const again = await signInAgain(created, 'scribe', memberPassword, '/api/member/login', 'agt_knowledge_base_member_session');
    assert.equal((await readImage(created, live.id, again)).statusCode, 200);
    assert.equal(created.operations.state, 'idle');
  });
});

function adminGet(target: TestServer, admin: string | null, url: string) {
  return target.app.inject({ method: 'GET', url, headers: admin ? { cookie: admin } : {} });
}

function adminDelete(target: TestServer, admin: string, id: string) {
  return target.app.inject({ method: 'DELETE', url: `/api/admin/images/${id}`, headers: { 'x-agt-request': '1', cookie: admin } });
}

function cleanUp(target: TestServer, admin: string) {
  return target.app.inject({ method: 'POST', url: '/api/admin/images/cleanup', headers: { 'x-agt-request': '1', cookie: admin } });
}

async function auditEntries(target: TestServer, action: string) {
  await target.logs.flush();
  const pool = await target.context.db.pool();
  const result = await pool.query<{ target_type: string | null; target_id: string | null; outcome: string; details: Record<string, unknown> }>(
    'SELECT target_type, target_id, outcome, details FROM logs.audit_log WHERE action = $1 ORDER BY at', [action],
  );
  return result.rows;
}

interface AdminImageItem {
  id: string; mimeType: string; sizeBytes: number; sha256: string; createdAt: string; unusedSince: string | null;
  uploader: { type: string; id?: string; username?: string }; useCount: number;
  uses: Array<{ targetType: string; targetId: string; title: string; url: string }>;
}

/** Locks upload rows on a connection of its own, in a transaction the caller ends. */
async function holdRows(target: TestServer, ids: string[]) {
  const client = await (await target.context.db.pool()).connect();
  await client.query('BEGIN');
  await client.query('SELECT 1 FROM article_images WHERE id = ANY($1::uuid[]) FOR UPDATE', [ids]);
  return client;
}

/** Resolves once another connection of this database waits for a row lock. */
async function waitingOnLock(target: TestServer) {
  const pool = await target.context.db.pool();
  for (;;) {
    const result = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    if (result.rows[0].n > 0) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('the Images tab (UPL-4, UPL-6)', () => {
  it('lets only the Admin in, with the CSRF header on its writes', async () => {
    const { target, admin, scribe } = await server();
    const image = await uploaded(target, scribe);
    for (const url of ['/api/admin/images', '/api/admin/images/summary', `/api/admin/images/${image.id}/file`]) {
      assert.equal((await adminGet(target, null, url)).statusCode, 401, url);
      // A member cookie is never accepted on an admin route.
      assert.equal((await adminGet(target, scribe, url)).statusCode, 401, url);
      assert.equal((await adminGet(target, admin, url)).statusCode, 200, url);
    }
    for (const [method, url] of [['DELETE', `/api/admin/images/${image.id}`], ['POST', '/api/admin/images/cleanup']] as const) {
      assert.equal((await target.app.inject({ method, url, headers: { cookie: admin } })).statusCode, 403, url);
      assert.equal((await target.app.inject({ method, url, headers: { 'x-agt-request': '1', cookie: scribe } })).statusCode, 401, url);
    }
    // Nothing was deleted by the refused requests.
    assert.deepEqual(storedFiles(target), [`${image.id}.png`]);
  });

  it('lists every upload newest first with its uploader and uses, whatever their level, and pages with a cursor', async () => {
    const { target, admin, scribe, other, ids } = await server();
    const secret = await uploaded(target, scribe);
    const article = JSON.parse((await writeArticle(target, scribe, showing(secret.url), 5)).body) as { id: string };
    const pending = await uploaded(target, other, gif);
    const reply = await adminGet(target, admin, '/api/admin/images');
    assert.equal(reply.statusCode, 200, reply.body);
    const list = JSON.parse(reply.body) as { items: AdminImageItem[]; nextCursor: string | null };
    assert.deepEqual(list.items.map((item) => item.id), [pending.id, secret.id]);
    assert.equal(list.nextCursor, null);
    const [newest, used] = list.items;
    assertMatches(newest, { mimeType: 'image/gif', sizeBytes: gif.length, useCount: 0, uses: [], uploader: { type: 'member', id: ids.other, username: 'other' } });
    assert.ok(newest.unusedSince);
    assert.match(newest.sha256, /^[0-9a-f]{64}$/);
    assertMatches(used, {
      mimeType: 'image/png', sizeBytes: png.length, unusedSince: null, useCount: 1,
      uses: [{ targetType: 'article', targetId: article.id, title: 'Portal glyphs', url: `/?article=${article.id}` }],
      uploader: { type: 'member', id: ids.scribe, username: 'scribe' },
    });

    // Filters, and one page at a time (API-8).
    const unused = JSON.parse((await adminGet(target, admin, '/api/admin/images?unused=true')).body) as { items: AdminImageItem[] };
    assert.deepEqual(unused.items.map((item) => item.id), [pending.id]);
    const own = JSON.parse((await adminGet(target, admin, `/api/admin/images?uploader=${ids.scribe.toUpperCase()}`)).body) as { items: AdminImageItem[] };
    assert.deepEqual(own.items.map((item) => item.id), [secret.id]);
    const first = JSON.parse((await adminGet(target, admin, '/api/admin/images?limit=1')).body) as { items: AdminImageItem[]; nextCursor: string };
    assert.deepEqual(first.items.map((item) => item.id), [pending.id]);
    const second = JSON.parse((await adminGet(target, admin, `/api/admin/images?limit=1&cursor=${first.nextCursor}`)).body) as { items: AdminImageItem[]; nextCursor: string | null };
    assert.deepEqual([second.items.map((item) => item.id), second.nextCursor], [[secret.id], null]);
    for (const bad of ['cursor=nope', 'uploader=not-a-member', 'unused=yes', 'limit=0']) {
      assert.equal((await adminGet(target, admin, `/api/admin/images?${bad}`)).statusCode, 400, bad);
    }

    // A deleted member's upload.
    assert.equal((await target.app.inject({ method: 'DELETE', url: `/api/admin/members/${ids.other}`, headers: { 'x-agt-request': '1', cookie: admin } })).statusCode, 204);
    const after = JSON.parse((await adminGet(target, admin, '/api/admin/images')).body) as { items: AdminImageItem[] };
    assert.deepEqual(after.items[0].uploader, { type: 'deleted_member' });
    // The list and the previews are not audited (UPL-6).
    assert.deepEqual(await auditEntries(target, 'listAdminImages'), []);
  });

  it('counts the uploads and their bytes, and serves any upload\'s file to the Admin only', async () => {
    const { target, admin, scribe } = await server();
    const secret = await uploaded(target, scribe);
    assert.equal((await writeArticle(target, scribe, showing(secret.url), 5)).statusCode, 201);
    const pending = await uploaded(target, scribe, jpeg);
    const summary = JSON.parse((await adminGet(target, admin, '/api/admin/images/summary')).body);
    assert.deepEqual(summary, { count: 2, totalBytes: png.length + jpeg.length, unusedCount: 1, unusedBytes: jpeg.length });
    for (const [image, file, type] of [[secret, png, 'image/png'], [pending, jpeg, 'image/jpeg']] as const) {
      const reply = await adminGet(target, admin, `/api/admin/images/${image.id}/file`);
      assert.equal(reply.statusCode, 200);
      assert.deepEqual(reply.rawPayload, file);
      assert.equal(reply.headers['content-type'], type);
      assert.equal(reply.headers['content-disposition'], 'inline');
      assert.match(String(reply.headers['cache-control']), /no-store/);
    }
    for (const id of ['not-an-id', '0b6c2f1e-7d4a-4c1e-9a52-3f0e8d2b6a71']) assert.equal((await adminGet(target, admin, `/api/admin/images/${id}/file`)).statusCode, 404);
    assert.deepEqual(await auditEntries(target, 'getAdminImageFile'), []);
  });

  it('deletes an image whatever uses it, keeping the article\'s text and version, and audits it without contents', async () => {
    const { target, admin, scribe } = await server();
    const image = await uploaded(target, scribe);
    const created = JSON.parse((await writeArticle(target, scribe, showing(image.url))).body) as { id: string; version: number; content: string };
    const removed = await adminDelete(target, admin, image.id);
    assert.equal(removed.statusCode, 204, removed.body);
    assert.deepEqual(storedFiles(target), []);
    assert.equal((await readImage(target, image.id, scribe)).statusCode, 404);
    const pool = await target.context.db.pool();
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM upload_uses')).rows[0].n, 0);
    // SEC-12: the Markdown is unchanged, and so is the version; the article can still be saved with the address.
    const article = await target.app.inject({ method: 'GET', url: `/api/articles/${created.id}`, headers: { cookie: scribe } });
    assertMatches(JSON.parse(article.body), { content: created.content, version: created.version });
    assert.equal((await writeArticle(target, scribe, `${created.content}\nA line below the missing image.`, 'Public', created.id, created.version)).statusCode, 200);
    // UPL-6: the ID, type, size and use count.
    assert.deepEqual(await auditEntries(target, 'deleteAdminImage'), [
      { target_type: 'image', target_id: image.id, outcome: 'success', details: { mimeType: 'image/png', sizeBytes: png.length, useCount: 1 } },
    ]);
    for (const id of [image.id, 'not-an-id']) assert.equal((await adminDelete(target, admin, id)).statusCode, 404);
  });

  // UPL-2: every write that locks an upload and its uses takes the upload rows first, in ID order, like
  // lockForSave(). Each test holds one upload row on its own connection, lets the route queue behind it, and
  // checks what the route has already locked, so a different lock order fails here instead of deadlocking.
  it('releases an article\'s images by locking the upload rows before their uses', async () => {
    const { target, scribe } = await server();
    const image = await uploaded(target, scribe);
    const created = JSON.parse((await writeArticle(target, scribe, showing(image.url))).body) as { id: string; version: number };
    const holder = await holdRows(target, [image.id]);
    try {
      const removed = target.app.inject({ method: 'DELETE', url: `/api/articles/${created.id}?version=${created.version}`, headers: { 'x-agt-request': '1', cookie: scribe } });
      await waitingOnLock(target);
      // The article delete waits for the upload row and has not touched its uses yet.
      await holder.query('SELECT 1 FROM upload_uses WHERE upload_id = $1 FOR UPDATE NOWAIT', [image.id]);
      await holder.query('ROLLBACK');
      assert.equal((await removed).statusCode, 204);
    } finally {
      holder.release();
    }
    assert.deepEqual(await imageState(target, image.id), { unused: true, uses: [] });
  });

  for (const [name, request] of [
    ['the clean-up', (target: TestServer, admin: string) => cleanUp(target, admin)],
    ['the expiry job', async (target: TestServer) => {
      await withDataWrite(target.context.db, () => new ImageService(target.context).expireUnused(new Date(Date.now() + 25 * 3_600_000)));
      return { statusCode: 200 };
    }],
  ] as const) {
    it(`locks unused uploads in ID order in ${name}, as a save does`, async () => {
      const { target, admin, scribe } = await server();
      // Two uploads whose lower ID was stored second, so a scan in storage order would lock the higher ID first.
      let pair: [string, string] | null = null;
      while (!pair) {
        const first = await uploaded(target, scribe);
        const second = await uploaded(target, scribe, gif);
        if (second.id < first.id) pair = [second.id, first.id];
      }
      const [lower, higher] = pair;
      const holder = await holdRows(target, [higher]);
      try {
        const running = request(target, admin);
        await waitingOnLock(target);
        // It holds the lower ID and waits for the higher one, never the other way round.
        await rejectsMatching(holder.query('SELECT 1 FROM article_images WHERE id = $1 FOR UPDATE NOWAIT', [lower]), { code: '55P03' });
        await holder.query('ROLLBACK');
        assert.equal((await running).statusCode, 200);
      } finally {
        holder.release();
      }
      assert.ok(!storedFiles(target).some((file) => file.startsWith(lower) || file.startsWith(higher)));
    });
  }

  it('removes every unused upload, however recent, and keeps used ones', async () => {
    const { target, admin, scribe } = await server();
    const used = await uploaded(target, scribe);
    assert.equal((await writeArticle(target, scribe, showing(used.url))).statusCode, 201);
    const fresh = await uploaded(target, scribe, gif);
    const older = await uploaded(target, scribe, jpeg);
    const reply = await cleanUp(target, admin);
    assert.equal(reply.statusCode, 200, reply.body);
    assert.deepEqual(JSON.parse(reply.body), { deleted: 2, bytes: gif.length + jpeg.length });
    assert.deepEqual(storedFiles(target), [`${used.id}.png`]);
    for (const id of [fresh.id, older.id]) assert.equal((await readImage(target, id, scribe)).statusCode, 404);
    assert.deepEqual(JSON.parse((await cleanUp(target, admin)).body), { deleted: 0, bytes: 0 });
    assert.deepEqual((await auditEntries(target, 'cleanUpAdminImages')).map((entry) => entry.details), [
      { deleted: 2, bytes: gif.length + jpeg.length },
      { deleted: 0, bytes: 0 },
    ]);
  });
});

interface MemberImageItem {
  id: string; mimeType: string; sizeBytes: number; createdAt: string; unusedSince: string | null; inUse: boolean;
  uses: Array<{ targetType: string; targetId: string; title: string; url: string }>;
}

function myImages(target: TestServer, member: string | null, query = '') {
  return target.app.inject({ method: 'GET', url: `/api/member/images${query}`, headers: member ? { cookie: member } : {} });
}

function deleteMine(target: TestServer, member: string, id: string) {
  return target.app.inject({ method: 'DELETE', url: `/api/member/images/${id}`, headers: { 'x-agt-request': '1', cookie: member } });
}

describe('My images (UPL-5, UPL-6)', () => {
  it('needs a member session, never the Admin\'s, and the CSRF header on deletes', async () => {
    const { target, admin, reader } = await server();
    const image = await uploaded(target, reader);
    assert.equal((await myImages(target, null)).statusCode, 401);
    assert.equal((await myImages(target, admin)).statusCode, 401);
    assert.equal((await target.app.inject({ method: 'DELETE', url: `/api/member/images/${image.id}`, headers: { cookie: reader } })).statusCode, 403);
    assert.equal((await target.app.inject({ method: 'DELETE', url: `/api/member/images/${image.id}`, headers: { 'x-agt-request': '1', cookie: admin } })).statusCode, 401);
    assert.deepEqual(storedFiles(target), [`${image.id}.png`]);
  });

  it('lists only the member\'s own uploads, newest first, with only the uses they may read', async () => {
    const { target, scribe, reader } = await server();
    const mine = await uploaded(target, reader);
    const created = JSON.parse((await writeArticle(target, reader, showing(mine.url))).body) as { id: string; version: number; content: string };
    const unused = await uploaded(target, reader, gif);
    const theirs = await uploaded(target, scribe, jpeg);
    const list = JSON.parse((await myImages(target, reader)).body) as { items: MemberImageItem[]; nextCursor: string | null };
    assert.deepEqual(list.items.map((item) => item.id), [unused.id, mine.id]);
    assert.deepEqual(Object.keys(list.items[0]).sort(), ['createdAt', 'id', 'inUse', 'mimeType', 'sizeBytes', 'unusedSince', 'uses']);
    assertMatches(list.items[0], { mimeType: 'image/gif', sizeBytes: gif.length, inUse: false, uses: [] });
    assert.ok(list.items[0].unusedSince);
    assertMatches(list.items[1], { unusedSince: null, inUse: true, uses: [{ targetType: 'article', targetId: created.id, title: 'Portal glyphs', url: `/?article=${created.id}` }] });
    const unusedOnly = JSON.parse((await myImages(target, reader, '?unused=true')).body) as { items: MemberImageItem[] };
    assert.deepEqual(unusedOnly.items.map((item) => item.id), [unused.id]);
    const first = JSON.parse((await myImages(target, reader, '?limit=1')).body) as { items: MemberImageItem[]; nextCursor: string };
    const second = JSON.parse((await myImages(target, reader, `?limit=1&cursor=${first.nextCursor}`)).body) as { items: MemberImageItem[]; nextCursor: string | null };
    assert.deepEqual([first.items[0].id, second.items[0].id, second.nextCursor], [unused.id, mine.id, null]);
    for (const bad of ['?cursor=nope', '?unused=1', '?limit=500', `?uploader=${theirs.id}`]) assert.equal((await myImages(target, reader, bad)).statusCode, 400, bad);

    // A Moderator raises the article above the reader's level: still in use, but the use is not listed (SEC-9).
    assert.equal((await writeArticle(target, scribe, created.content, 5, created.id, created.version)).statusCode, 200);
    const raised = JSON.parse((await myImages(target, reader)).body) as { items: MemberImageItem[] };
    assertMatches(raised.items[1], { id: mine.id, inUse: true, uses: [] });
    assert.ok(!(await myImages(target, reader)).body.includes(theirs.id));
    assert.deepEqual(await auditEntries(target, 'listMemberImages'), []);
  });

  it('deletes the member\'s unused uploads and those used only in articles they created, which keep their text', async () => {
    const { target, scribe, reader } = await server();
    const unused = await uploaded(target, reader, gif);
    assert.equal((await deleteMine(target, reader, unused.id)).statusCode, 204);
    const image = await uploaded(target, reader);
    const created = JSON.parse((await writeArticle(target, reader, showing(image.url))).body) as { id: string; version: number; content: string };
    // A Moderator's edit of the reader's article does not make it theirs (UPL-5).
    const edited = JSON.parse((await writeArticle(target, scribe, `${created.content}\nA Moderator's note.`, 'Public', created.id, created.version)).body) as { version: number; content: string };
    const removed = await deleteMine(target, reader, image.id);
    assert.equal(removed.statusCode, 204, removed.body);
    assert.deepEqual(storedFiles(target), []);
    const article = await target.app.inject({ method: 'GET', url: `/api/articles/${created.id}`, headers: { cookie: scribe } });
    assertMatches(JSON.parse(article.body), { content: edited.content, version: edited.version });
    assert.deepEqual(JSON.parse((await myImages(target, reader)).body).items, []);
    assert.deepEqual(await auditEntries(target, 'deleteMemberImage'), [
      { target_type: 'image', target_id: unused.id, outcome: 'success', details: { mimeType: 'image/gif', sizeBytes: gif.length, useCount: 0 } },
      { target_type: 'image', target_id: image.id, outcome: 'success', details: { mimeType: 'image/png', sizeBytes: png.length, useCount: 1 } },
    ]);
  });

  it('refuses an image another member\'s article uses with 409 image_in_use, and anyone else\'s with 404', async () => {
    const { target, admin, scribe, other } = await server();
    const theirs = JSON.parse((await writeArticle(target, other, 'Notes on the portal network, by another member.')).body) as { id: string; version: number };
    const image = await uploaded(target, scribe);
    // The scribe adds their image to another member's article.
    assert.equal((await writeArticle(target, scribe, showing(image.url), 'Public', theirs.id, theirs.version)).statusCode, 200);
    const refused = await deleteMine(target, scribe, image.id);
    assert.equal(refused.statusCode, 409, refused.body);
    assert.equal(JSON.parse(refused.body).error, 'image_in_use');
    assert.deepEqual(storedFiles(target), [`${image.id}.png`]);
    // Another member's upload, the Admin's view of it, a malformed ID: 404.
    for (const id of [image.id, 'not-an-id', '0b6c2f1e-7d4a-4c1e-9a52-3f0e8d2b6a71']) assert.equal((await deleteMine(target, other, id)).statusCode, 404, id);
    // Only the Admin can delete it.
    assert.equal((await adminDelete(target, admin, image.id)).statusCode, 204);
  });

  it('never leaves an article using a deleted image when the member\'s delete races their save (UPL-2)', async () => {
    const { target, scribe, other } = await server();
    for (let round = 0; round < 10; round += 1) {
      const theirs = JSON.parse((await writeArticle(target, other, `Another member's notes, round ${round}.`)).body) as { id: string; version: number };
      const image = await uploaded(target, scribe);
      const [saved, deleted] = await Promise.all([
        writeArticle(target, scribe, showing(image.url), 'Public', theirs.id, theirs.version),
        deleteMine(target, scribe, image.id),
      ]);
      // Either the delete wins and the save is refused, or the save wins and the delete answers 409.
      if (deleted.statusCode === 204) {
        assert.equal(saved.statusCode, 400, `round ${round}: ${saved.body}`);
      } else {
        assert.deepEqual([saved.statusCode, deleted.statusCode, JSON.parse(deleted.body).error], [200, 409, 'image_in_use'], `round ${round}`);
      }
    }
  });

  it('closes both routes with 403 member_images_closed while uploads.membersManage is off, and still takes uploads', async () => {
    const { target, admin, reader } = await server();
    const image = await uploaded(target, reader);
    assert.equal(JSON.parse((await target.app.inject({ method: 'GET', url: '/api/settings/public' })).body).uploads.membersManage, true);
    const off = await target.app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { ...csrf, cookie: admin }, payload: { values: { 'uploads.membersManage': false } } });
    assert.equal(off.statusCode, 200, off.body);
    assert.equal(JSON.parse((await target.app.inject({ method: 'GET', url: '/api/settings/public' })).body).uploads.membersManage, false);
    for (const reply of [await myImages(target, reader), await deleteMine(target, reader, image.id)]) {
      assert.equal(reply.statusCode, 403);
      assert.equal(JSON.parse(reply.body).error, 'member_images_closed');
    }
    assert.deepEqual(storedFiles(target).length, 1);
    await uploaded(target, reader, gif);
  });

  it('cannot change uploads.membersManage through the API while config.yaml sets it (CFG-8)', async () => {
    const { target, admin, reader } = await server('uploads:\n  membersManage: false\n');
    const refused = await target.app.inject({ method: 'PUT', url: '/api/admin/settings', headers: { ...csrf, cookie: admin }, payload: { values: { 'uploads.membersManage': true } } });
    assert.equal(refused.statusCode, 409, refused.body);
    assert.equal(JSON.parse(refused.body).error, 'defined_in_config');
    assert.equal((await myImages(target, reader)).statusCode, 403);
  });
});

describe('the 3.1.0 migration of 3.0.0 images (UPL-8)', () => {
  it('records the uses, the uploader type and the unused uploads, and forgets deleted uploaders', async () => {
    const database = await createTestDatabase();
    const client = new pg.Client({ ...connectionParameters({ connectionString: testDatabaseUrl(), ssl: false }), database: database.name });
    await client.connect();
    try {
      const at = MIGRATIONS.findIndex((migration) => migration.name === 'upload_uses');
      for (const migration of MIGRATIONS.slice(0, at)) await client.query(migration.sql);
      // 3.0.0 data: an image attached to an article, a pending one, and a pending one of a deleted member.
      const member = '6f9d1c2a-5b3e-4d7f-8a91-2c4e6b8d0f13';
      const gone = '0b6c2f1e-7d4a-4c1e-9a52-3f0e8d2b6a71';
      const [article, attached, pending, orphan] = ['3c1a7e52-9d84-4b6f-a0c3-5e2f8d7b1a96', '1d2e3f40-5a6b-4c7d-8e9f-a0b1c2d3e4f5', '2e3f4051-6b7c-4d8e-9fa0-b1c2d3e4f5a6', '3f405162-7c8d-4e9f-a0b1-c2d3e4f5a6b7'];
      await client.query(`INSERT INTO app_users (user_id, display_name) VALUES ($1, 'scribe'), ($2, 'gone')`, [member, gone]);
      await client.query(`INSERT INTO local_users (id, username, password_hash, display_name, role, security_level) VALUES ($1, 'scribe', 'x', 'scribe', 'Editor', 0)`, [member]);
      await client.query(`INSERT INTO articles (id, title, content, tag_ids, visibility, created_by, modified_by) VALUES ($1, 'Portal glyphs', $2, '{}', '"Public"', $3, $3)`, [article, showing(`/api/images/${attached}`), member]);
      for (const [id, articleId, uploader] of [[attached, article, member], [pending, null, member], [orphan, null, gone]]) {
        await client.query(
          `INSERT INTO article_images (id, article_id, uploaded_by, mime_type, size_bytes, sha256, created_at) VALUES ($1, $2, $3, 'image/png', 70, $4, now() - interval '3 days')`,
          [id, articleId, uploader, 'a'.repeat(64)],
        );
      }
      const before = new Date((await client.query<{ now: Date }>('SELECT now()')).rows[0].now);
      await client.query(MIGRATIONS[at].sql);
      const rows = await client.query<{ id: string; uploader_type: string; uploaded_by: string | null; unused_since: Date | null }>(
        'SELECT id::text, uploader_type, uploaded_by, unused_since FROM article_images ORDER BY id',
      );
      assert.deepEqual(rows.rows.map((row) => [row.id, row.uploader_type, row.uploaded_by, row.unused_since !== null]), [
        [attached, 'member', member, false],
        [pending, 'member', member, true],
        [orphan, 'member', null, true],
      ]);
      // Unused uploads expire 24 hours after the upgrade, not 24 hours after they were uploaded.
      for (const row of rows.rows.filter((row) => row.unused_since)) assert.ok(row.unused_since!.getTime() >= before.getTime());
      const uses = await client.query('SELECT upload_id::text, target_type, target_id::text FROM upload_uses');
      assert.deepEqual(uses.rows, [{ upload_id: attached, target_type: 'article', target_id: article }]);
    } finally {
      await client.end();
      await database.drop();
    }
  });
});
