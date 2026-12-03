import type {
  Actor,
  ArticlePage,
  ArticlePageQuery,
  ArticleRecord,
  ArticleRevisionRecord,
  ArticleWrite,
  CanonicalTag,
  OrphanCleanupResult,
  Viewer,
  TagOrphan,
  TagWrite,
} from './domain.js';
import type { Database } from './db.js';

/** `GET /api/health`: a trivial query (SRV-11). */
export async function ping(db: Pick<Database, 'pool'>) {
  await (await db.pool()).query('SELECT 1');
}

export interface ArticleRepository {
  /** One page in the query's order, starting after `query.after` (or at `query.page`, deprecated). */
  list(query: ArticlePageQuery, viewer: Viewer): Promise<ArticlePage>;
  get(id: string, viewer: Viewer): Promise<ArticleRecord | null>;
  /**
   * Revisions newest first, only those whose own visibility the viewer may read (#86), at most `limit`, older
   * than `before` when it is given (a version number, for the next page).
   */
  listRevisions(id: string, viewer: Viewer, page: { limit: number; before: number | null }): Promise<ArticleRevisionRecord[]>;
  getRevision(id: string, version: number): Promise<ArticleRevisionRecord | null>;
  create(input: ArticleWrite, actor: Actor): Promise<ArticleRecord>;
  update(id: string, input: ArticleWrite & { version: number }, actor: Actor): Promise<ArticleRecord | null>;
  setPinned(id: string, isPinned: boolean, version: number, actor: Actor): Promise<ArticleRecord | null>;
  setProtection(id: string, isProtected: boolean, version: number, actor: Actor): Promise<ArticleRecord | null>;
  setVerified(id: string, isVerified: boolean, version: number, actor: Actor): Promise<ArticleRecord | null>;
  restore(id: string, revisionVersion: number, currentVersion: number, actor: Actor): Promise<ArticleRecord | null>;
  delete(id: string, version: number): Promise<boolean>;
  removeOrphanTag(id: string, tagId: string, version: number, actor: Actor): Promise<OrphanCleanupResult>;
}

export interface TagRepository {
  listTags(search: string): Promise<CanonicalTag[]>;
  createTag(input: TagWrite): Promise<CanonicalTag>;
  updateTag(id: string, input: TagWrite): Promise<CanonicalTag | null>;
  deleteTag(id: string): Promise<boolean>;
  listTagOrphans(): Promise<TagOrphan[]>;
}
