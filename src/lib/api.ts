/**
 * API types shared by the server and the browser (REPO-3). The server's
 * `domain.ts` re-exports them; keep request shapes here, next to `validation.ts`.
 */

/** Member roles. The installation Admin is not a member and has no role. */
export const roles = ['Editor', 'Moderator'] as const;
export type Role = typeof roles[number];

export type LegacyArticleVisibility = 'Public' | 'Internal' | 'Admin';
export type AgtArticleVisibility = 0 | 1 | 2 | 3 | 4 | 5;
export type ArticleVisibility = LegacyArticleVisibility | AgtArticleVisibility;
export type ArticleVisibilityFilter = 'all' | 'public' | 'internal' | 'admin' | `${AgtArticleVisibility}`;

/**
 * A member's security level on the AGT scale (#70): a member at level N reads
 * every article whose visibility level is N or lower. Visitors who are not
 * signed in have level 0.
 */
export const securityLevels = [0, 1, 2, 3, 4, 5] as const;
export type SecurityLevel = typeof securityLevels[number];

/** Whether a value is a security level (an integer 0-5). */
export function isSecurityLevel(value: unknown): value is SecurityLevel {
  return typeof value === 'number' && (securityLevels as readonly number[]).includes(value);
}

/**
 * The security level an article's visibility needs: the AGT number itself, and
 * for the legacy text levels Public 0, Internal 1 and Admin 5. The SQL in
 * `server/repository/articles.ts` (`visibilityLevelSql`) mirrors this mapping.
 */
export function visibilityLevel(visibility: ArticleVisibility): SecurityLevel {
  if (typeof visibility === 'number') return visibility;
  return visibility === 'Public' ? 0 : visibility === 'Internal' ? 1 : 5;
}

/** Whether a member at `level` may read, or assign, an article visibility. */
export function securityLevelAllows(level: SecurityLevel, visibility: ArticleVisibility) {
  return visibilityLevel(visibility) <= level;
}

export interface TagWrite {
  name: string;
  color: string;
}

export interface ListArticlesQuery {
  search: string;
  tagId: string;
  visibility: ArticleVisibilityFilter;
  pinned: 'all' | 'pinned';
  protection: 'all' | 'protected' | 'unprotected';
  verification: 'all' | 'verified' | 'unverified';
  sort: 'createdAt' | 'modifiedAt' | 'title' | 'relevance';
  direction: 'asc' | 'desc';
  /** Items per page: 1–200, default 50 (API-8). */
  limit: number;
  /** The opaque `nextCursor` of the previous page, or '' for the first page. */
  cursor: string;
}

export interface ArticleWrite {
  title: string;
  content: string;
  tagIds: string[];
  visibility?: ArticleVisibility;
  /** The thumbnail's upload (3.1.0): left out keeps none on create; `null` removes it. */
  thumbnailImageId?: string | null;
  version?: number;
}

/** Whether a value is a UUIDv4, the only ID format the app generates and accepts (DATA-6). */
export function isUuidV4(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

// --- Response types the browser reads -------------------------------------------

export interface SessionUser {
  id: string;
  /** The same as `id`; deprecated since 2.2.0, removed in 4.0.0 (VER-10). */
  sub: string;
  /** The local username, or the Traveller Name of a member who signs in with their AGT account. */
  username: string;
  displayName: string;
  email?: string;
  role: Role;
  /** The articles the member may read and assign: visibility levels up to this one (#70). */
  securityLevel: SecurityLevel;
  /** How the member signs in: a local password or their AGT account (AGT IAM). */
  authSource: 'local' | 'agt_iam';
}

/** The settings the public UI needs, from `GET /api/settings/public`, grouped as in config.yaml. */
/** The answer to an image upload (`POST /api/images`, #74). */
export interface UploadedImage {
  id: string;
  /** The path to put in article Markdown: `/api/images/{id}`. */
  url: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  size: number;
}

/** An upload on the member's My images page (spec UPL-5). */
export interface MemberImage {
  id: string;
  mimeType: UploadedImage['mimeType'];
  sizeBytes: number;
  createdAt: string;
  /** Since when no article uses it, or null; it is deleted 24 hours later (UPL-3). */
  unusedSince: string | null;
  /** Whether any article uses it, including ones the member may not read. */
  inUse: boolean;
  /** At most 20 uses, only in articles the member may read (SEC-9). */
  uses: Array<{ targetType: 'article'; targetId: string; title: string; url: string }>;
}

export interface MemberImageList {
  items: MemberImage[];
  nextCursor: string | null;
}

/** #88: a member's answer to "Was this helpful?". */
export type VoteValue = 'yes' | 'no';

export interface ArticleVote {
  value: VoteValue | null;
}

/** #88: an article on the Moderators' Feedback page, with its answers counted. */
export interface FeedbackItem {
  id: string;
  title: string;
  yes: number;
  no: number;
}

export interface FeedbackList {
  items: FeedbackItem[];
  nextCursor: string | null;
}

export interface ApplicationSettings {
  site: { title: string; subtitle: string; supportUrl: string };
  articles: { defaultVisibility: ArticleVisibility };
  access: { allowPublicBrowsing: boolean };
  /** `signIn`: members can sign in with their AGT account; `url`: AGT IAM's address while `signIn` is true (IAM-10). */
  iam: { signIn: boolean; url?: string };
  /** `maxImageBytes`: the largest image a member may upload into an article (#74); `membersManage`: My images is open (UPL-5). */
  uploads: { maxImageBytes: number; membersManage: boolean };
  /** Remember me (MEM-11): whether sign-in offers Keep me signed in on this device, and for how many days. */
  rememberMe: { enabled: boolean; days: number };
}

export interface CanonicalTag {
  id: string;
  name: string;
  color: string;
}

export interface OrphanTagReference {
  articleId: string;
  articleTitle: string;
  version: number;
  missingTagIds: string[];
}

export interface ArticleSummary {
  id: string;
  title: string;
  excerpt: string;
  tags: CanonicalTag[];
  visibility: ArticleVisibility;
  isPinned: boolean;
  isProtected: boolean;
  isVerified: boolean;
  createdAt: string;
  createdBy: string;
  createdByName: string;
  modifiedAt: string;
  modifiedBy: string;
  modifiedByName: string;
  version: number;
  /** The thumbnail's URL path (`/api/images/<id>`), or null: none, or its image was deleted (3.1.0). */
  thumbnail: string | null;
}

export interface Article extends ArticleSummary {
  content: string;
}

export interface ArticleRevision {
  articleId: string;
  title: string;
  content: string;
  tags: CanonicalTag[];
  visibility: ArticleVisibility;
  isPinned: boolean;
  isProtected: boolean;
  isVerified: boolean;
  revisedAt: string;
  revisedBy: string;
  revisedByName: string;
  version: number;
  /** The thumbnail of this revision, as `ArticleSummary.thumbnail`. */
  thumbnail: string | null;
}

/** `relevance` (#82) only with a search term: the best match first. */
export type ArticleSort = 'createdAt' | 'modifiedAt' | 'title' | 'relevance';
export type SortDirection = 'asc' | 'desc';

export interface ArticleListResponse {
  items: ArticleSummary[];
  /** Pass as `cursor` for the next page; null on the last page (API-8). */
  nextCursor: string | null;
  total: number;
}

export interface ArticleListParams {
  search?: string;
  tagId?: string;
  visibility?: ArticleVisibilityFilter;
  pinned?: 'all' | 'pinned';
  protection?: 'all' | 'protected' | 'unprotected';
  verification?: 'all' | 'verified' | 'unverified';
  sort?: ArticleSort;
  direction?: SortDirection;
  /** Articles per page, 1–200. */
  limit?: number;
  /** The `nextCursor` of the previous page. */
  cursor?: string;
}
