import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertMatches, assertEquals, match, rejectsMatching } from './helpers.js';
import { ArticleService } from '../article-service.js';
import {
  articleVisibilityFromFilter,
  canAssignArticleVisibility,
  canViewArticleVisibility,
  securityLevels,
  ConflictError,
  ForbiddenError,
  type Actor,
  type ArticleCursor,
  type ArticlePage,
  type ArticlePageQuery,
  type ArticleRecord,
  type ArticleRevisionRecord,
  type ArticleWrite,
  type CanonicalTag,
  type ListArticlesQuery,
  type Viewer,
} from '../domain.js';
import type { ArticleRepository } from '../repository.js';

const moderator: Actor = { sub: 'moderator-sub', displayName: 'Atlas', role: 'Moderator', securityLevel: 5 };
const editor: Actor = { sub: 'editor-sub', displayName: 'Apollo', role: 'Editor', securityLevel: 1 };
const tagCatalog: Record<string, CanonicalTag> = {
  ships: { id: '10000000-0000-4000-8000-000000000001', name: 'ships', color: '#AABBCC' },
  portals: { id: '10000000-0000-4000-8000-000000000002', name: 'portals', color: '#B5C3B7' },
};

function tagsForIds(tagIds: string[]) {
  return tagIds.flatMap((tagId) => {
    const tag = Object.values(tagCatalog).find((candidate) => candidate.id === tagId);
    return tag ? [tag] : [];
  });
}

class MemoryRepository implements ArticleRepository {
  records = new Map<string, ArticleRecord>();
  revisions = new Map<string, ArticleRevisionRecord[]>();
  clock = 0;

  private time() { return new Date(Date.UTC(2026, 0, 1, 0, 0, this.clock++)).toISOString(); }

  private recordRevision(record: ArticleRecord) {
    const revision: ArticleRevisionRecord = {
      articleId: record.id,
      title: record.title,
      content: record.content,
      tags: record.tags,
      visibility: record.visibility,
      isPinned: record.isPinned,
      isProtected: record.isProtected,
      isVerified: record.isVerified,
      revisedAt: record.modifiedAt,
      revisedBy: record.modifiedBy,
      revisedByName: record.modifiedByName,
      version: record.version,
      thumbnail: record.thumbnail,
    };
    const history = [revision, ...(this.revisions.get(record.id) ?? [])]
      .sort((left, right) => right.version - left.version);
    this.revisions.set(record.id, history);
  }

  async list(query: ArticlePageQuery, viewer: Viewer): Promise<ArticlePage> {
    let items = [...this.records.values()];
    const search = query.search.toLowerCase();
    if (search) items = items.filter((item) => `${item.title} ${item.content}`.toLowerCase().includes(search));
    if (query.tagId) items = items.filter((item) => item.tags.some((tag) => tag.id === query.tagId));
    const visibilityFilter = articleVisibilityFromFilter(query.visibility);
    if (visibilityFilter !== null) items = items.filter((item) => item.visibility === visibilityFilter);
    if (query.pinned === 'pinned') items = items.filter((item) => item.isPinned);
    if (query.protection !== 'all') items = items.filter((item) => item.isProtected === (query.protection === 'protected'));
    if (query.verification !== 'all') items = items.filter((item) => item.isVerified === (query.verification === 'verified'));
    items = items.filter((item) => canViewArticleVisibility(viewer, item.visibility));
    const relevance = query.sort === 'relevance';
    const key = (item: { isPinned: boolean; id: string; title: string; createdAt: string; modifiedAt: string }) => ({
      isPinned: item.isPinned,
      // Relevance here: a title match ranks above a content match, as weights A and B do in PostgreSQL.
      value: query.sort === 'title' ? item.title.toLowerCase()
        : query.sort === 'relevance' ? (item.title.toLowerCase().includes(search) ? '1' : '0.5')
          : item[query.sort],
      id: item.id,
    });
    // The repository's order: pinned first (not for relevance), then the sort key, then the ID.
    const compare = (left: ArticleCursor, right: ArticleCursor) => {
      if (!relevance && left.isPinned !== right.isPinned) return left.isPinned ? -1 : 1;
      const result = left.value.localeCompare(right.value) || left.id.localeCompare(right.id);
      return query.direction === 'asc' && !relevance ? result : -result;
    };
    items.sort((left, right) => compare(key(left), key(right)));
    const total = items.length;
    const after = query.after;
    if (after) items = items.filter((item) => compare(key(item), after) > 0);
    const page = items.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map(({ content, ...item }) => ({ ...item, excerpt: content.slice(0, 240) })),
      next: items.length > query.limit && last ? key(last) : null,
      total,
    };
  }

  async get(id: string, viewer: Viewer) {
    const article = this.records.get(id);
    if (!article) return null;
    return canViewArticleVisibility(viewer, article.visibility) ? article : null;
  }
  async listRevisions(id: string, viewer: Viewer, page: { limit: number; before: number | null }) {
    return (this.revisions.get(id) ?? [])
      .filter((revision) => canViewArticleVisibility(viewer, revision.visibility) && (page.before === null || revision.version < page.before))
      .slice(0, page.limit);
  }
  async getRevision(id: string, version: number) {
    return this.revisions.get(id)?.find((revision) => revision.version === version) ?? null;
  }

  async create(input: ArticleWrite, actor: Actor) {
    const id = `00000000-0000-4000-8000-${String(this.records.size + 1).padStart(12, '0')}`;
    const now = this.time();
    const record: ArticleRecord = {
      id, title: input.title, content: input.content, tags: tagsForIds(input.tagIds),
      visibility: input.visibility ?? 'Internal', isPinned: false, isProtected: false, isVerified: false,
      createdAt: now, createdBy: actor.sub, createdByName: actor.displayName,
      modifiedAt: now, modifiedBy: actor.sub, modifiedByName: actor.displayName, version: 1,
      thumbnail: input.thumbnailImageId ? `/api/images/${input.thumbnailImageId}` : null,
    };
    this.records.set(id, record);
    this.recordRevision(record);
    return record;
  }

  async update(id: string, input: ArticleWrite & { version: number }, actor: Actor) {
    const current = this.records.get(id);
    if (!current || current.version !== input.version || (current.isProtected && actor.role !== 'Moderator')) return null;
    const updated: ArticleRecord = {
      ...current,
      title: input.title,
      content: input.content,
      tags: tagsForIds(input.tagIds),
      visibility: input.visibility ?? 'Internal',
      thumbnail: input.thumbnailImageId === undefined ? current.thumbnail : input.thumbnailImageId ? `/api/images/${input.thumbnailImageId}` : null,
      modifiedAt: this.time(),
      modifiedBy: actor.sub,
      modifiedByName: actor.displayName,
      version: current.version + 1,
    };
    this.records.set(id, updated);
    this.recordRevision(updated);
    return updated;
  }

  async setProtection(id: string, isProtected: boolean, version: number, actor: Actor) {
    const current = this.records.get(id);
    if (!current || current.version !== version) return null;
    const updated = { ...current, isProtected, modifiedAt: this.time(), modifiedBy: actor.sub, modifiedByName: actor.displayName, version: version + 1 };
    this.records.set(id, updated);
    this.recordRevision(updated);
    return updated;
  }

  async setPinned(id: string, isPinned: boolean, version: number, actor: Actor) {
    const current = this.records.get(id);
    if (!current || current.version !== version) return null;
    const updated = { ...current, isPinned, modifiedAt: this.time(), modifiedBy: actor.sub, modifiedByName: actor.displayName, version: version + 1 };
    this.records.set(id, updated);
    this.recordRevision(updated);
    return updated;
  }

  async setVerified(id: string, isVerified: boolean, version: number, actor: Actor) {
    const current = this.records.get(id);
    if (!current || current.version !== version) return null;
    const updated = { ...current, isVerified, modifiedAt: this.time(), modifiedBy: actor.sub, modifiedByName: actor.displayName, version: version + 1 };
    this.records.set(id, updated);
    this.recordRevision(updated);
    return updated;
  }

  async restore(id: string, revisionVersion: number, currentVersion: number, actor: Actor) {
    const current = this.records.get(id);
    const revision = await this.getRevision(id, revisionVersion);
    if (!current || !revision || current.version !== currentVersion) return null;
    const restored: ArticleRecord = {
      ...current,
      title: revision.title,
      content: revision.content,
      tags: revision.tags,
      visibility: revision.visibility,
      isPinned: revision.isPinned,
      isProtected: revision.isProtected,
      isVerified: revision.isVerified,
      thumbnail: revision.thumbnail,
      modifiedAt: this.time(),
      modifiedBy: actor.sub,
      modifiedByName: actor.displayName,
      version: current.version + 1,
    };
    this.records.set(id, restored);
    this.recordRevision(restored);
    return restored;
  }

  async delete(id: string, version: number) {
    if (this.records.get(id)?.version !== version) return false;
    return this.records.delete(id);
  }

  async removeOrphanTag() {
    return { status: 'not-orphan' as const };
  }
}

const query: ListArticlesQuery = { search: '', tagId: '', visibility: 'all', pinned: 'all', protection: 'all', verification: 'all', sort: 'title', direction: 'asc', limit: 10, cursor: '' };
const articleInput = (title: string, tags: string[] = [], visibility?: ArticleWrite['visibility']): ArticleWrite => ({
  title,
  tagIds: tags.map((tag) => tagCatalog[tag].id),
  content: `${title} contains enough persistent Markdown content.`,
  visibility,
});

describe('ArticleService authorization and persistence', () => {
  it('maintains server-owned creator and editor audit fields', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    const created = await service.create(articleInput('Portal Primer'), editor);
    assertMatches(created, { createdBy: editor.sub, modifiedBy: editor.sub, version: 1 });

    const updated = await service.update(created.id, { ...articleInput('Portal Primer Revised'), version: 1 }, moderator);
    assertMatches(updated, { createdBy: editor.sub, modifiedBy: moderator.sub, version: 2 });
  });

  it('rejects updates that do not change document fields', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    const created = await service.create(articleInput('Unchanged Guide'), editor);

    await rejectsMatching(service.update(
      created.id,
      { ...articleInput('Unchanged Guide'), version: created.version },
      editor,
    ), {
      statusCode: 400,
      error: 'no_changes',
      message: 'No changes were made to the article.',
    });
    assertMatches(repository.records.get(created.id), { version: 1 });
    assert.equal((await repository.listRevisions(created.id, 'System', { limit: 100, before: null })).length, 1);
  });

  it('allows Editors to edit open articles but blocks protected articles', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    const created = await service.create(articleInput('Open Guide'), editor);
    await service.update(created.id, { ...articleInput('Open Guide Updated'), version: 1 }, editor);
    const protectedArticle = await service.setProtection(created.id, true, 2, moderator);

    await assert.rejects(service.update(created.id, { ...articleInput('Forbidden Change'), version: protectedArticle.version }, editor), ForbiddenError);
    assertMatches(await service.update(created.id, { ...articleInput('Admin Change'), version: protectedArticle.version }, moderator), { title: 'Admin Change' });
  });

  it('restricts protection and deletion to Moderators and rejects stale writes', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    const created = await service.create(articleInput('Security Guide'), editor);
    await assert.rejects(service.setProtection(created.id, true, 1, editor), ForbiddenError);
    await assert.rejects(service.setPinned(created.id, true, 1, editor), ForbiddenError);
    await assert.rejects(service.setVerified(created.id, true, 1, editor), ForbiddenError);
    await assert.rejects(service.delete(created.id, 1, editor), ForbiddenError);
    await service.update(created.id, { ...articleInput('Security Guide v2'), version: 1 }, editor);
    await assert.rejects(service.update(created.id, { ...articleInput('Stale'), version: 1 }, editor), ConflictError);
  });

  it('allows only Moderators to change verification status', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    const created = await service.create(articleInput('Verification Guide'), editor);

    const verified = await service.setVerified(created.id, true, created.version, moderator);
    assertMatches(verified, { isVerified: true, modifiedBy: moderator.sub, version: 2 });
    await assert.rejects(service.setVerified(created.id, false, created.version, moderator), ConflictError);
    await assert.rejects(service.setVerified(created.id, false, verified.version, editor), ForbiddenError);
    assertMatches(await service.setVerified(created.id, false, verified.version, moderator), {
      isVerified: false,
      version: 3,
    });
  });

  it('searches, filters, sorts predictably, and paginates', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    await service.create(articleInput('Zeta Freighter', ['ships']), editor);
    await service.create(articleInput('Alpha Portal', ['portals']), editor);
    await service.create(articleInput('Beta Portal', ['portals']), editor);

    const filters = { ...query, search: 'portal', tagId: tagCatalog.portals.id, limit: 1 };
    const first = await service.list(filters, editor);
    assert.equal(first.total, 2);
    assert.deepEqual(first.items.map((article) => article.title), ['Alpha Portal']);
    assert.equal(typeof first.nextCursor, 'string');
    assert.ok(!('page' in first) && !('totalPages' in first));

    const second = await service.list({ ...filters, cursor: first.nextCursor! }, editor);
    assert.deepEqual(second.items.map((article) => article.title), ['Beta Portal']);
    assert.equal(second.nextCursor, null);
  });

  it('pages with cursors without repeating or skipping articles, pinned ones first', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    const titles = ['Delta', 'alpha', 'Echo', 'bravo', 'Charlie'];
    for (const title of titles) await service.create(articleInput(`${title} Portal`), editor);
    const echo = (await service.list({ ...query, search: 'echo' }, editor)).items[0];
    await service.setPinned(echo.id, true, echo.version, moderator);

    for (const direction of ['asc', 'desc'] as const) {
      const seen: string[] = [];
      let cursor = '';
      do {
        const page = await service.list({ ...query, direction, limit: 2, cursor }, editor);
        seen.push(...page.items.map((article) => article.title));
        cursor = page.nextCursor ?? '';
      } while (cursor);
      const rest = ['alpha Portal', 'bravo Portal', 'Charlie Portal', 'Delta Portal'];
      assert.deepEqual(seen, ['Echo Portal', ...(direction === 'asc' ? rest : rest.reverse())]);
    }
  });

  it('rejects a cursor that is malformed or was made for another sort order', async () => {
    const service = new ArticleService(new MemoryRepository());
    for (const title of ['Alpha Portal', 'Beta Portal']) await service.create(articleInput(title), editor);
    const { nextCursor } = await service.list({ ...query, limit: 1 }, editor);
    await rejectsMatching(service.list({ ...query, cursor: 'not-a-cursor' }, editor), { statusCode: 400, error: 'invalid_request' });
    await rejectsMatching(service.list({ ...query, sort: 'createdAt', cursor: nextCursor! }, editor), { statusCode: 400, error: 'invalid_request' });
    await rejectsMatching(service.list({ ...query, direction: 'desc', cursor: nextCursor! }, editor), { statusCode: 400, error: 'invalid_request' });
  });

  it('places pinned articles first and filters to pinned articles', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    await service.create(articleInput('Alpha Portal'), editor);
    const beta = await service.create(articleInput('Beta Portal'), editor);
    await service.setPinned(beta.id, true, beta.version, moderator);

    const result = await service.list(query, editor);
    assert.deepEqual(result.items.map((article) => article.title), ['Beta Portal', 'Alpha Portal']);

    const pinned = await service.list({ ...query, pinned: 'pinned' }, editor);
    assert.equal((pinned.items).length, 1);
    assertMatches(pinned.items[0], { title: 'Beta Portal', isPinned: true });
  });

  it('filters articles by verification status', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    await service.create(articleInput('Unverified Portal'), editor);
    const verified = await service.create(articleInput('Verified Portal'), editor);
    await service.setVerified(verified.id, true, verified.version, moderator);

    assertMatches(await service.list({ ...query, verification: 'verified' }, editor), {
      items: [match.objectContaining({ title: 'Verified Portal', isVerified: true })],
    });
    assertMatches(await service.list({ ...query, verification: 'unverified' }, editor), {
      items: [match.objectContaining({ title: 'Unverified Portal', isVerified: false })],
    });
  });

  it('defaults to Internal visibility and enforces role-based visibility', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    const internal = await service.create(articleInput('Internal Guide'), editor);
    const published = await service.create(articleInput('Public Guide', [], 'Public'), editor);
    const adminOnly = await service.create(articleInput('Admin Guide', [], 'Admin'), moderator);
    const agtPublic = await service.create(articleInput('AGT Public Guide', [], 0), editor);
    const privateArticle = await service.create(articleInput('Private Guide', [], 1), editor);
    const restricted = await service.create(articleInput('Restricted Guide', [], 2), moderator);

    assert.equal(internal.visibility, 'Internal');
    assert.throws(() => service.create(articleInput('Forbidden Admin Guide', [], 'Admin'), editor), ForbiddenError);
    assert.throws(() => service.create(articleInput('Forbidden Restricted Guide', [], 2), editor), ForbiddenError);
    await assert.rejects(service.update(internal.id, { ...articleInput('Hidden Guide', [], 'Admin'), version: internal.version }, editor), ForbiddenError);
    await rejectsMatching(service.get(internal.id, null), { statusCode: 404 });

    assertMatches(await service.list(query, null), {
      items: match.arrayContaining([
        match.objectContaining({ id: published.id }),
        match.objectContaining({ id: agtPublic.id }),
      ]),
    });
    assertMatches(await service.list(query, editor), {
      items: match.arrayContaining([match.objectContaining({ id: privateArticle.id })]),
    });
    assertMatches(await service.list(query, editor), {
      items: match.notArrayContaining([
        match.objectContaining({ id: adminOnly.id }),
        match.objectContaining({ id: restricted.id }),
      ]),
    });
    assertMatches(await service.list({ ...query, visibility: 'admin' }, moderator), {
      items: [match.objectContaining({ id: adminOnly.id })],
    });
    assertMatches(await service.list({ ...query, visibility: '2' }, moderator), {
      items: [match.objectContaining({ id: restricted.id })],
    });
  });

  it('lists every visibility level for the admin inventory without a member actor', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    await service.create(articleInput('Internal Guide'), editor);
    await service.create(articleInput('Legacy Moderator Guide', [], 'Admin'), moderator);
    await service.create(articleInput('SCC Guide', [], 5), moderator);

    const all = await service.listAll(query);
    assert.deepEqual(all.items.map((item) => item.title).sort(), ['Internal Guide', 'Legacy Moderator Guide', 'SCC Guide']);
    assertMatches(await service.list(query, editor), { total: 1 });
  });

  it('lets each security level read the visibility levels up to it, whatever the role (#70)', () => {
    // [visibility, the lowest level that reads it]: AGT numbers as they are, legacy Public 0, Internal 1, Admin 5.
    const needs = [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5], ['Public', 0], ['Internal', 1], ['Admin', 5]] as const;
    for (const [visibility, needed] of needs) {
      for (const level of securityLevels) {
        assert.equal(canViewArticleVisibility(level, visibility), level >= needed, `level ${level} reading ${visibility}`);
        assert.equal(canAssignArticleVisibility(level, visibility), level >= needed, `level ${level} assigning ${visibility}`);
      }
      // Visitors read at level 0; the admin inventory reads everything.
      assert.equal(canViewArticleVisibility(null, visibility), needed === 0);
      assert.equal(canViewArticleVisibility('System', visibility), true);
    }
  });

  it('limits a Moderator to their security level, and lets an Editor read up to theirs (#70)', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    const lowModerator: Actor = { ...moderator, securityLevel: 0 };
    const highEditor: Actor = { ...editor, securityLevel: 3 };
    const secret = await service.create(articleInput('Top Secret Guide', [], 3), highEditor);
    await rejectsMatching(service.get(secret.id, lowModerator), { statusCode: 404 });
    await rejectsMatching(service.setPinned(secret.id, true, secret.version, lowModerator), { statusCode: 404 });
    assert.throws(() => service.create(articleInput('Restricted Guide', [], 2), lowModerator), { statusCode: 403 });
    assert.throws(() => service.create(articleInput('SLT Guide', [], 4), highEditor), { statusCode: 403 });
    // A Moderator cannot restore a revision whose visibility is above their level.
    const lowered = await service.update(secret.id, { ...articleInput('Top Secret Guide', [], 0), version: secret.version }, highEditor);
    await rejectsMatching(service.restore(secret.id, 1, lowered.version, { ...moderator, securityLevel: 2 }), { statusCode: 403 });
    assertMatches(await service.get(secret.id, highEditor), { title: 'Top Secret Guide' });
  });

  it('keeps every dated revision, pages them, and restricts restoration to Moderators (#86)', async () => {
    const repository = new MemoryRepository();
    const service = new ArticleService(repository);
    let article = await service.create(articleInput('Portal Guide v1'), editor);
    for (let version = 2; version <= 7; version += 1) {
      article = await service.update(article.id, { ...articleInput(`Portal Guide v${version}`), version: article.version }, editor);
    }

    // The deprecated array form still answers the five newest.
    const history = await service.listRevisions(article.id, editor);
    assert.deepEqual(history.map((revision) => revision.version), [7, 6, 5, 4, 3]);
    assert.equal(history.every((revision) => revision.revisedAt.endsWith('Z')), true);
    // Pages reach every revision, without overlapping or skipping (API-8).
    const first = await service.listRevisionPage(article.id, editor, { limit: 4, cursor: '' });
    assert.deepEqual(first.items.map((revision) => revision.version), [7, 6, 5, 4]);
    const second = await service.listRevisionPage(article.id, editor, { limit: 4, cursor: first.nextCursor ?? '' });
    assert.deepEqual(second.items.map((revision) => revision.version), [3, 2, 1]);
    assert.equal(second.nextCursor, null);
    await rejectsMatching(service.listRevisionPage(article.id, editor, { limit: 4, cursor: 'not-a-cursor' }), { statusCode: 400, error: 'invalid_request' });
    await assert.rejects(service.restore(article.id, 4, article.version, editor), ForbiddenError);

    const restored = await service.restore(article.id, 2, article.version, moderator);
    assertMatches(restored, { title: 'Portal Guide v2', version: 8, modifiedBy: moderator.sub });
    await rejectsMatching(service.restore(article.id, 99, restored.version, moderator), { statusCode: 404 });
    await assert.rejects(service.restore(article.id, 4, 7, moderator), ConflictError);
    assertEquals(await service.listRevisions(article.id, moderator), match.arrayContaining([match.objectContaining({ version: 8, title: 'Portal Guide v2' })]),);
  });
});
