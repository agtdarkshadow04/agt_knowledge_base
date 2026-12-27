import assert from 'node:assert/strict';
import { isUuidV4 } from './api';
import { describe, it } from 'node:test';
import {
  parseAdminAccountPassword,
  parseAdminSetup,
  parseAdminUserCreate,
  parseAdminUserUpdate,
  parseArticleWrite,
  unsafeContent,
  parseCredentials,
  parseIamCredentials,
  parseListQuery,
  parseTagWrite,
  parseVerificationWrite,
  fieldMessages,
  validate,
} from './validation.js';

const tagId = '10000000-0000-4000-8000-000000000001';

describe('request validation', () => {
  it('accepts only the Editor and Moderator member roles for user management', () => {
    const user = { username: 'apollo', displayName: 'Apollo', password: 'Permanent123!' };
    assert.equal(parseAdminUserCreate({ ...user, role: 'Editor' }).role, 'Editor');
    assert.equal(parseAdminUserCreate({ ...user, role: 'Moderator' }).role, 'Moderator');
    for (const role of ['Admin', 'Standard', 'SuperAdmin']) {
      assert.throws(() => parseAdminUserCreate({ ...user, role }));
      assert.throws(() => parseAdminUserUpdate({ username: 'apollo', displayName: 'Apollo', role, isActive: true }));
    }
    assert.throws(() => parseAdminUserCreate({ ...user, role: 'Editor', isSuperAdmin: true }));
  });

  it('validates Admin setup, sign-in, and password-change requests', () => {
    // AUTH-3: trimmed, then stored as entered (no case folding), 1-64 code points.
    assert.equal(parseAdminSetup({ setupPassword: 'one-time', username: ' Atlas Prime ', password: 'Permanent123!', passwordConfirmation: 'Permanent123!' }).username, 'Atlas Prime');
    assert.equal(parseAdminSetup({ setupPassword: 'one-time', username: '\u{1F680}'.repeat(64), password: 'Permanent123!' }).username.length, 128);
    assert.throws(() => parseAdminSetup({ setupPassword: 'one-time', username: '\u{1F680}'.repeat(65), password: 'Permanent123!' }));
    assert.throws(() => parseAdminSetup({ setupPassword: 'one-time', username: '   ', password: 'Permanent123!' }));
    // AUTH-5: the confirmation is optional; when sent it must match.
    assert.equal(parseAdminSetup({ setupPassword: 'one-time', username: 'atlas', password: 'Permanent123!' }).password, 'Permanent123!');
    assert.throws(() => parseAdminSetup({ setupPassword: 'one-time', username: 'atlas', password: 'Permanent123!', passwordConfirmation: 'Other123!' }));
    assert.throws(() => parseAdminSetup({ setupPassword: '', username: 'atlas', password: 'Permanent123!', passwordConfirmation: 'Permanent123!' }));
    assert.throws(() => parseAdminSetup({ setupPassword: 'x', username: 'atlas', password: 'short', passwordConfirmation: 'short' }));
    assert.deepEqual(parseCredentials({ username: 'atlas', password: 'x' }), { username: 'atlas', password: 'x' });
    assert.throws(() => parseCredentials({ username: 'atlas' }));
    assert.throws(() => parseAdminAccountPassword({ currentPassword: 'old', password: 'Permanent123!', passwordConfirmation: 'Different123!' }));
  });

  it('accepts AGT credentials of 1-42 characters, any but control characters (issue #30)', () => {
    // Quotes, commas, plus signs and backslashes are kept exactly; nothing is trimmed.
    const tricky = { travellerName: ' O\'Brien, "Ace" + \\ ', password: '\'",+\\ pass ' };
    assert.deepEqual(parseIamCredentials(tricky), tricky);
    // 42 code points, even where each is two UTF-16 units.
    assert.deepEqual(parseIamCredentials({ travellerName: '🚀'.repeat(42), password: 'x'.repeat(42) }), { travellerName: '🚀'.repeat(42), password: 'x'.repeat(42) });
    for (const [field, value, code] of [
      ['travellerName', '', 'required'],
      ['travellerName', '   ', 'required'],
      ['password', '', 'required'],
      ['travellerName', '🚀'.repeat(43), 'too_long'],
      ['password', 'x'.repeat(43), 'too_long'],
      ['travellerName', 'Atlas\nWalker', 'invalid_format'],
      ['password', 'pass\r', 'invalid_format'],
      ['password', 'tab\there', 'invalid_format'],
    ] as const) {
      const checked = validate(parseIamCredentials, { travellerName: 'Atlas', password: 'x', [field]: value });
      assert.equal(checked.ok, false, `${field}: ${JSON.stringify(value)}`);
      if (!checked.ok) assert.deepEqual(checked.fields.map((error) => [error.field, error.code]), [[field, code]], `${field}: ${JSON.stringify(value)}`);
    }
    assert.throws(() => parseIamCredentials({ travellerName: 'Atlas', password: 'x', appId: 'other' }));
  });

  it('rejects executable MDX and raw HTML while accepting Markdown', () => {
    assert.equal(parseArticleWrite({ title: 'Safe guide', tagIds: [tagId], content: '# Safe\n\nPlain **Markdown** content.', visibility: 'Public' }).visibility, 'Public');
    assert.equal(parseArticleWrite({ title: 'Private guide', tagIds: [], content: '# Safe\n\nPrivate standard content.', visibility: 1 }).visibility, 1);
    assert.throws(() => parseArticleWrite({ title: 'Private guide', tagIds: [], content: '# Safe\n\nPrivate standard content.', visibility: '1' }));
    assert.throws(() => parseArticleWrite({ title: 'Unknown guide', tagIds: [], content: '# Safe\n\nUnknown standard content.', visibility: 6 }));
    assert.throws(() => parseArticleWrite({ title: 'Safe guide', tagIds: [], content: '# Safe\n\nPlain **Markdown** content.', visibility: 'private' }));
    assert.throws(() => parseArticleWrite({ title: 'Unsafe', tagIds: [], content: 'import Thing from "package"\n\nMore unsafe content.' }));
    assert.throws(() => parseArticleWrite({ title: 'Unsafe', tagIds: [], content: '<script>alert(1)</script> with enough content.' }));
  });

  it('names the first refused tag or statement and its line (#121)', () => {
    assert.equal(unsafeContent('# Safe\n\nPlain **Markdown**, a < b and a <- arrow.'), null);
    assert.deepEqual(unsafeContent('# Notes\n\nSome <u>underlined</u> text.'), { fieldCode: 'html_not_allowed', text: '<u>', line: 3 });
    assert.deepEqual(unsafeContent('Intro line\n  export const x = 1\n<div>'), { fieldCode: 'mdx_not_allowed', text: 'export', line: 2 });
    assert.deepEqual(unsafeContent('import Thing from "x"'), { fieldCode: 'mdx_not_allowed', text: 'import', line: 1 });
    assert.deepEqual(unsafeContent(`One\n<a title="${'x'.repeat(80)}">`), { fieldCode: 'html_not_allowed', text: `<a title="${'x'.repeat(49)}…`, line: 2 });
    // In code too: the rule is the API's, unchanged (SEC-12).
    assert.deepEqual(unsafeContent('Use `<br>` for a break.'), { fieldCode: 'html_not_allowed', text: '<br>', line: 1 });

    const checked = validate(parseArticleWrite, { title: 'Unsafe', tagIds: [], content: 'Line one\n\nLine <span class="x">three</span> here.' });
    assert.equal(checked.ok, false);
    if (!checked.ok) assert.deepEqual(checked.fields.map(({ field, code, params }) => ({ field, code, params })), [{ field: 'content', code: 'html_not_allowed', params: { tag: '<span class="x">', line: 3 } }]);
  });

  it('requires unique UUID tag IDs and canonical tag inputs', () => {
    const input = { title: 'Safe guide', content: '# Safe\n\nPlain **Markdown** content.' };
    assert.deepEqual(parseArticleWrite({ ...input, tagIds: [tagId] }).tagIds, [tagId]);
    assert.throws(() => parseArticleWrite({ ...input, tagIds: ['not-a-uuid'] }));
    assert.throws(() => parseArticleWrite({ ...input, tagIds: [tagId, tagId] }));
    assert.throws(() => parseArticleWrite({ ...input, tagIds: Array.from({ length: 13 }, (_, index) => `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`) }));

    assert.deepEqual(parseTagWrite({ name: 'Portal', color: '#A1B2C3' }), { name: 'Portal', color: '#A1B2C3' });
    assert.throws(() => parseTagWrite({ name: 'Portal', color: '#a1b2c3' }));
    assert.throws(() => parseTagWrite({ name: ' '.repeat(3), color: '#A1B2C3' }));
  });

  it('bounds pagination and only accepts allowlisted sort fields', () => {
    assert.partialDeepStrictEqual(parseListQuery({ visibility: 'internal', pinned: 'pinned', verification: 'verified', sort: 'title', direction: 'asc', limit: '20' }), { visibility: 'internal', pinned: 'pinned', verification: 'verified', sort: 'title', direction: 'asc', limit: 20 });
    assert.equal(parseListQuery({}).limit, 50);
    assert.equal('page' in parseListQuery({ page: '2' }), false);
    assert.throws(() => parseListQuery({ visibility: 'private' }));
    assert.equal(parseListQuery({ visibility: '5' }).visibility, '5');
    assert.throws(() => parseListQuery({ visibility: '6' }));
    assert.throws(() => parseListQuery({ pinned: 'true' }));
    assert.throws(() => parseListQuery({ verification: 'true' }));
    assert.throws(() => parseListQuery({ sort: 'created_at; DROP TABLE articles' }));
    assert.throws(() => parseListQuery({ limit: '5000' }));
    assert.throws(() => parseListQuery({ limit: '0' }));
    assert.equal(parseListQuery({ tagId }).tagId, tagId);
    assert.throws(() => parseListQuery({ tagId: 'portal' }));
  });

  it('requires a boolean verification value and positive article version', () => {
    assert.deepEqual(parseVerificationWrite({ isVerified: true, version: 2 }), { isVerified: true, version: 2 });
    assert.throws(() => parseVerificationWrite({ isVerified: 'true', version: 2 }));
    assert.throws(() => parseVerificationWrite({ isVerified: true, version: 0 }));
  });
});

describe('isUuidV4 (DATA-6)', () => {
  it('accepts only UUIDv4', () => {
    assert.equal(isUuidV4('10000000-0000-4000-8000-000000000001'), true);
    assert.equal(isUuidV4('10000000-0000-4000-B000-00000000000A'), true);
    assert.equal(isUuidV4('10000000-0000-1000-8000-000000000001'), false);
    assert.equal(isUuidV4('10000000-0000-4000-c000-000000000001'), false);
    assert.equal(isUuidV4('not-a-uuid'), false);
    assert.equal(isUuidV4(42), false);
  });
});

describe('form validation (FE-6)', () => {
  it('returns the parsed value or the same field errors the server sends', () => {
    assert.deepEqual(validate(parseTagWrite, { name: ' Guides ', color: '#FFB451' }), { ok: true, value: { name: 'Guides', color: '#FFB451' } });
    const result = validate(parseAdminUserCreate, { username: 'A', displayName: '', role: 'Editor', password: 'short' });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.deepEqual(result.fields.map((error) => [error.field, error.code]), [
      ['username', 'invalid_format'],
      ['displayName', 'required'],
      ['password', 'too_short'],
      ['password', 'invalid_format'],
      ['password', 'invalid_format'],
      ['password', 'invalid_format'],
    ]);
    assert.deepEqual(Object.keys(fieldMessages(result.fields)), ['username', 'displayName', 'password']);
  });

  it('rethrows errors that are not validation errors', () => {
    assert.throws(() => validate(() => { throw new Error('boom'); }, {}), /boom/);
  });

  it('keys nested fields by their top-level name', () => {
    assert.deepEqual(fieldMessages([{ field: 'tagIds.2', code: 'invalid_format', message: 'Invalid UUID' }, { field: 'tagIds', code: 'too_many', message: 'Too many' }]), { tagIds: 'Invalid UUID' });
  });
});
