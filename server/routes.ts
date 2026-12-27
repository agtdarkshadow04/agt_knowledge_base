import { Type, type TSchema } from '@sinclair/typebox';
import type { AuditInfo } from './audit.js';
import type { Actor } from './domain.js';
import * as S from './schemas.js';

export interface AdminIdentity {
  username: string;
}

export interface ApiRequest {
  /** The canonical route key the handlers switch on, e.g. `GET /api/articles/{id}`. */
  routeKey: string;
  pathParameters: Record<string, string>;
  query: Record<string, string>;
  /** The parsed JSON request body, already checked against the route's TypeBox schema. */
  body?: unknown;
  /** The restore upload (BAK-1), already in a temporary file the app deletes. */
  upload?: ApiRequestUpload;
  /** The session cookie of the request's route type, for the BAK-11 recovery session. */
  sessionToken?: string;
  /** The signed-in member, or null on public and admin routes and anonymous requests. */
  actor: Actor | null;
  /** The signed-in installation Admin; set only on admin routes. */
  admin?: AdminIdentity | null;
  requestId: string;
}

export interface ApiRequestUpload {
  /** The `action` form field of a restore (`preview` or `restore`); empty for an image. */
  action: string;
  /** Where the uploaded file was written. */
  file: string;
  /** The file name and type the client declared; never trusted, only compared with the contents (SEC-9). */
  fileName: string | null;
  mimeType: string | null;
}

export interface ApiResponse {
  statusCode: number;
  headers: Record<string, string>;
  /** A JSON value, serialized with the route's response schema, or a Buffer or stream sent as is. */
  body?: unknown;
  /** Clear the caller's Admin session cookie (a restore replaced the Admin account). */
  endsAdminSession?: boolean;
  /** The target and change summary for the audit entry (LOG-14). */
  audit?: AuditInfo;
}

/**
 * - `none`: no credentials are checked (public reads, member sign-in, Admin setup and sign-in).
 * - `member`: the member session cookie is required; the Admin cookie is ignored.
 * - `admin`: the Admin session cookie is required; the member cookie is ignored.
 * - `viewer` (spec MEM-5): a valid member session cookie makes the request a member's, anything else a
 *   visitor's; the Admin cookie is never read (images, #74, which are read like their articles, SEC-9).
 */
export type RouteAuth = 'none' | 'member' | 'admin' | 'viewer';
/** Rate-limit buckets, each counted separately; `rateLimitRule()` in app.ts maps them to `rateLimits.*`. */
export type RateLimitName = 'login' | 'iamLogin' | 'memberPassword' | 'adminLogin' | 'setup' | 'adminPassword' | 'adminUploads' | 'imageUploads' | 'votes';
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RouteDefinition {
  method: HttpMethod;
  path: string;
  auth: RouteAuth;
  operationId: string;
  /** One OpenAPI tag: `auth`, `public`, `admin`, or a resource name (API-11). */
  tag: 'auth' | 'public' | 'articles' | 'images' | 'tags' | 'feedback' | 'admin';
  summary: string;
  description?: string;
  /** A deprecated path, kept until the major version its summary names; `replacedBy` names the route that replaces it (VER-10). */
  replacedBy?: string;
  /**
   * The audit log's `action` when it is not the `operationId`: a route that moved keeps the action its old path
   * logged, so the Admin's audit filters find every entry of one operation, before and after the move (LOG-10).
   */
  auditAction?: string;
  /** A deprecated route whose response differs from its replacement's, so it has its own handler case. */
  ownHandler?: boolean;
  params?: TSchema;
  querystring?: TSchema;
  body?: TSchema;
  /** The body may be left out; a missing body is checked as `{}` (#79: a plain sign-out has none). */
  optionalBody?: boolean;
  /** Success responses by status code. */
  response: Record<number, TSchema>;
  /** Largest accepted body in bytes, `backup` for the effective `backup.maxZipBytes`, or `image` for `uploads.maxImageBytes`. */
  maxBodyBytes?: number | 'backup' | 'image';
  /** Rate limit applied before authentication and body parsing. */
  rateLimit?: RateLimitName;
  /**
   * Whether the route changes the main database (BAK-8): its handler runs in
   * `withDataWrite()`. Session rows alone are not data writes.
   */
  writesData: boolean;
  /** A `multipart/form-data` upload of one file, read into a temporary file: a restore's `backup` (BAK-1) or an article `image` (SEC-9). */
  multipart?: 'backup' | 'image';
  /** A GET route that is audited anyway: a sensitive read such as a download or an export (LOG-11). */
  audit?: boolean;
}

export const defaultMaxBodyBytes = 1_000_000;
/** The highest `backup.maxZipBytes` can be set to; the effective value is checked per request. */
export const maxBackupBodyBytes = 2 * 1024 * 1024 * 1024;

const moderatorOnly = 'Moderators only.';

// The single list of API routes. Every path is under /api/ (API-1).
const routes: RouteDefinition[] = [
  { method: 'GET', path: '/api/health', writesData: false, auth: 'none', operationId: 'getHealth', tag: 'public', summary: 'Check that the API and its database answer.', response: { 200: S.Health } },

  { method: 'POST', path: '/api/member/login', writesData: true, auth: 'none', rateLimit: 'login', operationId: 'createMemberSession', tag: 'auth', summary: 'Sign in a member by username or email and set the member session cookie.', body: S.MemberCredentials, response: { 200: S.MemberUser } },
  { method: 'POST', path: '/api/member/iam/login', writesData: true, auth: 'none', rateLimit: 'iamLogin', operationId: 'createMemberIamSession', tag: 'auth', summary: 'Sign in a member with their AGT account through AGT IAM and set the member session cookie.', description: 'Available while `iam.enabled` is on and AGT IAM is configured. The first sign-in creates the member; each sign-in sets the role from the AGT IAM permission tier.', body: S.IamCredentials, response: { 200: S.MemberUser } },
  { method: 'POST', path: '/api/member/logout', writesData: false, auth: 'member', operationId: 'deleteMemberSession', tag: 'auth', summary: 'Sign the member out and clear the member session cookie.', description: 'With `{ "allDevices": true }` every session of the member ends, on every device (#79).', body: S.MemberLogoutBody, optionalBody: true, response: { 204: S.NoContent } },
  { method: 'GET', path: '/api/member/session', writesData: false, auth: 'member', operationId: 'getMemberSession', tag: 'auth', summary: 'Return the signed-in member.', response: { 200: S.MemberUser } },
  { method: 'POST', path: '/api/member/password', writesData: true, auth: 'member', rateLimit: 'memberPassword', operationId: 'changeMemberPassword', tag: 'auth', summary: 'Change the signed-in member\'s own password; ends their other sessions.', description: 'Local members only: an AGT member answers `409 managed_by_iam`. A wrong current password answers `401 invalid_credentials`.', body: S.MemberPasswordChangeBody, response: { 200: S.MemberUser } },
  { method: 'GET', path: '/api/settings/public', writesData: false, auth: 'none', operationId: 'getPublicSettings', tag: 'public', summary: 'Return the settings the public UI needs.', response: { 200: S.PublicSettings } },

  { method: 'GET', path: '/api/articles', writesData: false, auth: 'none', operationId: 'listPublicArticles', tag: 'articles', summary: 'List public articles, newest pinned first, one page at a time.', querystring: S.ArticleListQuery, response: { 200: S.PublicArticleList } },
  { method: 'POST', path: '/api/member/articles', writesData: true, auth: 'member', operationId: 'createMemberArticle', auditAction: 'createArticle', tag: 'articles', summary: 'Create an article.', body: S.ArticleWriteBody, response: { 201: S.Article } },
  { method: 'POST', path: '/api/articles', writesData: true, auth: 'member', replacedBy: 'POST /api/member/articles', operationId: 'createArticle', tag: 'articles', summary: 'Deprecated: use POST /api/member/articles. Removed in 4.0.0.', description: 'Create an article.', body: S.ArticleWriteBody, response: { 201: S.Article } },
  { method: 'GET', path: '/api/articles/{id}', writesData: false, auth: 'none', operationId: 'getPublicArticle', tag: 'articles', summary: 'Return a public article.', params: S.IdParams, response: { 200: S.PublicArticle } },
  { method: 'PUT', path: '/api/member/articles/{id}', writesData: true, auth: 'member', operationId: 'updateMemberArticle', auditAction: 'updateArticle', tag: 'articles', summary: 'Replace an article\'s title, content, tags and visibility.', description: 'Answers 409 when `version` is not the current version.', params: S.IdParams, body: S.ArticleWriteBody, response: { 200: S.Article } },
  { method: 'PUT', path: '/api/articles/{id}', writesData: true, auth: 'member', replacedBy: 'PUT /api/member/articles/{id}', operationId: 'updateArticle', tag: 'articles', summary: 'Deprecated: use PUT /api/member/articles/{id}. Removed in 4.0.0.', description: 'Answers 409 when `version` is not the current version.', params: S.IdParams, body: S.ArticleWriteBody, response: { 200: S.Article } },
  { method: 'DELETE', path: '/api/member/articles/{id}', writesData: true, auth: 'member', operationId: 'deleteMemberArticle', auditAction: 'deleteArticle', tag: 'articles', summary: 'Delete an article.', description: `${moderatorOnly} Answers 409 when \`version\` is not the current version.`, params: S.IdParams, querystring: S.VersionQuery, response: { 204: S.NoContent } },
  { method: 'DELETE', path: '/api/articles/{id}', writesData: true, auth: 'member', replacedBy: 'DELETE /api/member/articles/{id}', operationId: 'deleteArticle', tag: 'articles', summary: 'Deprecated: use DELETE /api/member/articles/{id}. Removed in 4.0.0.', description: `${moderatorOnly} Answers 409 when \`version\` is not the current version.`, params: S.IdParams, querystring: S.VersionQuery, response: { 204: S.NoContent } },
  { method: 'GET', path: '/api/articles/{id}/revisions', writesData: false, auth: 'member', replacedBy: 'GET /api/member/articles/{id}/revisions', ownHandler: true, operationId: 'listArticleRevisions', tag: 'articles', summary: 'Deprecated: use GET /api/member/articles/{id}/revisions, which pages through every revision. Removed in 4.0.0.', description: 'The five most recent revisions the member may read.', params: S.IdParams, response: { 200: Type.Array(S.Revision) } },
  { method: 'POST', path: '/api/member/articles/{id}/revisions/{version}/restore', writesData: true, auth: 'member', operationId: 'restoreMemberArticleRevision', auditAction: 'restoreArticleRevision', tag: 'articles', summary: 'Restore a revision as the new latest version.', description: moderatorOnly, params: S.RevisionParams, body: S.RestoreRevisionBody, response: { 200: S.Article } },
  { method: 'POST', path: '/api/articles/{id}/revisions/{version}/restore', writesData: true, auth: 'member', replacedBy: 'POST /api/member/articles/{id}/revisions/{version}/restore', operationId: 'restoreArticleRevision', tag: 'articles', summary: 'Deprecated: use POST /api/member/articles/{id}/revisions/{version}/restore. Removed in 4.0.0.', description: moderatorOnly, params: S.RevisionParams, body: S.RestoreRevisionBody, response: { 200: S.Article } },
  { method: 'POST', path: '/api/member/articles/{id}/protection', writesData: true, auth: 'member', operationId: 'setMemberArticleProtection', auditAction: 'setArticleProtection', tag: 'articles', summary: 'Protect or unprotect an article.', description: `${moderatorOnly} Answers 409 when \`version\` is not the current version.`, params: S.IdParams, body: S.ProtectionBody, response: { 200: S.Article } },
  { method: 'POST', path: '/api/articles/{id}/protection', writesData: true, auth: 'member', replacedBy: 'POST /api/member/articles/{id}/protection', operationId: 'setArticleProtection', tag: 'articles', summary: 'Deprecated: use POST /api/member/articles/{id}/protection. Removed in 4.0.0.', description: `${moderatorOnly} Answers 409 when \`version\` is not the current version.`, params: S.IdParams, body: S.ProtectionBody, response: { 200: S.Article } },
  { method: 'PATCH', path: '/api/articles/{id}/protection', writesData: true, auth: 'member', replacedBy: 'POST /api/member/articles/{id}/protection', operationId: 'setArticleProtectionDeprecated', tag: 'articles', summary: 'Deprecated: use POST /api/member/articles/{id}/protection. Removed in 4.0.0.', description: moderatorOnly, params: S.IdParams, body: S.ProtectionBody, response: { 200: S.Article } },
  { method: 'POST', path: '/api/member/articles/{id}/pinning', writesData: true, auth: 'member', operationId: 'setMemberArticlePinning', auditAction: 'setArticlePinning', tag: 'articles', summary: 'Pin or unpin an article.', description: `${moderatorOnly} Answers 409 when \`version\` is not the current version.`, params: S.IdParams, body: S.PinningBody, response: { 200: S.Article } },
  { method: 'POST', path: '/api/articles/{id}/pinning', writesData: true, auth: 'member', replacedBy: 'POST /api/member/articles/{id}/pinning', operationId: 'setArticlePinning', tag: 'articles', summary: 'Deprecated: use POST /api/member/articles/{id}/pinning. Removed in 4.0.0.', description: `${moderatorOnly} Answers 409 when \`version\` is not the current version.`, params: S.IdParams, body: S.PinningBody, response: { 200: S.Article } },
  { method: 'PATCH', path: '/api/articles/{id}/pinning', writesData: true, auth: 'member', replacedBy: 'POST /api/member/articles/{id}/pinning', operationId: 'setArticlePinningDeprecated', tag: 'articles', summary: 'Deprecated: use POST /api/member/articles/{id}/pinning. Removed in 4.0.0.', description: moderatorOnly, params: S.IdParams, body: S.PinningBody, response: { 200: S.Article } },
  { method: 'POST', path: '/api/member/articles/{id}/verification', writesData: true, auth: 'member', operationId: 'setMemberArticleVerification', auditAction: 'setArticleVerification', tag: 'articles', summary: 'Mark an article verified or unverified.', description: `${moderatorOnly} Answers 409 when \`version\` is not the current version.`, params: S.IdParams, body: S.VerificationBody, response: { 200: S.Article } },
  { method: 'POST', path: '/api/articles/{id}/verification', writesData: true, auth: 'member', replacedBy: 'POST /api/member/articles/{id}/verification', operationId: 'setArticleVerification', tag: 'articles', summary: 'Deprecated: use POST /api/member/articles/{id}/verification. Removed in 4.0.0.', description: `${moderatorOnly} Answers 409 when \`version\` is not the current version.`, params: S.IdParams, body: S.VerificationBody, response: { 200: S.Article } },
  { method: 'PATCH', path: '/api/articles/{id}/verification', writesData: true, auth: 'member', replacedBy: 'POST /api/member/articles/{id}/verification', operationId: 'setArticleVerificationDeprecated', tag: 'articles', summary: 'Deprecated: use POST /api/member/articles/{id}/verification. Removed in 4.0.0.', description: moderatorOnly, params: S.IdParams, body: S.VerificationBody, response: { 200: S.Article } },
  { method: 'DELETE', path: '/api/member/articles/{id}/orphan-tags/{tagId}', writesData: true, auth: 'member', operationId: 'removeMemberOrphanTag', auditAction: 'removeOrphanTag', tag: 'articles', summary: 'Remove a tag ID that no longer exists from an article.', description: moderatorOnly, params: S.ArticleTagParams, querystring: S.VersionQuery, response: { 200: S.Article } },
  { method: 'DELETE', path: '/api/articles/{id}/orphan-tags/{tagId}', writesData: true, auth: 'member', replacedBy: 'DELETE /api/member/articles/{id}/orphan-tags/{tagId}', operationId: 'removeOrphanTag', tag: 'articles', summary: 'Deprecated: use DELETE /api/member/articles/{id}/orphan-tags/{tagId}. Removed in 4.0.0.', description: moderatorOnly, params: S.ArticleTagParams, querystring: S.VersionQuery, response: { 200: S.Article } },

  { method: 'POST', path: '/api/member/images', writesData: true, auth: 'member', rateLimit: 'imageUploads', maxBodyBytes: 'image', multipart: 'image', operationId: 'uploadMemberImage', auditAction: 'uploadImage', tag: 'images', summary: 'Upload an image to show in an article.', description: 'A `multipart/form-data` body with the `image` file: PNG, JPEG, WebP or GIF, at most `uploads.maxImageBytes` (SEC-9). The member who uploaded it may always read it; others only once an article shows it. Uploads no article uses are deleted 24 hours after they became unused (UPL-3).', body: S.ImageUpload, response: { 201: S.UploadedImage } },
  { method: 'POST', path: '/api/images', writesData: true, auth: 'member', replacedBy: 'POST /api/member/images', rateLimit: 'imageUploads', maxBodyBytes: 'image', multipart: 'image', operationId: 'uploadImage', tag: 'images', summary: 'Deprecated: use POST /api/member/images. Removed in 4.0.0.', description: 'A `multipart/form-data` body with the `image` file: PNG, JPEG, WebP or GIF, at most `uploads.maxImageBytes` (SEC-9). The member who uploaded it may always read it; others only once an article shows it. Uploads no article uses are deleted 24 hours after they became unused (UPL-3).', body: S.ImageUpload, response: { 201: S.UploadedImage } },
  { method: 'GET', path: '/api/images/{id}', writesData: false, auth: 'viewer', operationId: 'getImage', tag: 'images', summary: 'Return an image shown in an article the reader may read.', description: 'Readable by the member who uploaded it, and by whoever may read an article version that shows it: visitors at level 0 while public browsing is on, members up to their security level (SEC-9). Anything else answers 404. Sent with the type its contents were detected as and `Content-Disposition: inline`; like every API response, never cached (SEC-3).', params: S.IdParams, response: { 200: S.ImageFile } },

  { method: 'GET', path: '/api/tags', writesData: false, auth: 'none', operationId: 'listPublicTags', tag: 'tags', summary: 'List or search the tag catalog.', querystring: S.TagListQuery, response: { 200: Type.Array(S.Tag) } },
  { method: 'POST', path: '/api/member/tags', writesData: true, auth: 'member', operationId: 'createMemberTag', auditAction: 'createTag', tag: 'tags', summary: 'Create a tag.', description: moderatorOnly, body: S.TagWriteBody, response: { 201: S.Tag } },
  { method: 'POST', path: '/api/tags', writesData: true, auth: 'member', replacedBy: 'POST /api/member/tags', operationId: 'createTag', tag: 'tags', summary: 'Deprecated: use POST /api/member/tags. Removed in 4.0.0.', description: moderatorOnly, body: S.TagWriteBody, response: { 201: S.Tag } },
  { method: 'GET', path: '/api/member/tags/orphans', writesData: false, auth: 'member', operationId: 'listMemberOrphanTags', auditAction: 'listOrphanTags', tag: 'tags', summary: 'List articles that refer to tags that no longer exist.', description: moderatorOnly, response: { 200: Type.Array(S.TagOrphan) } },
  { method: 'GET', path: '/api/tags/orphans', writesData: false, auth: 'member', replacedBy: 'GET /api/member/tags/orphans', operationId: 'listOrphanTags', tag: 'tags', summary: 'Deprecated: use GET /api/member/tags/orphans. Removed in 4.0.0.', description: moderatorOnly, response: { 200: Type.Array(S.TagOrphan) } },
  { method: 'PUT', path: '/api/member/tags/{tagId}', writesData: true, auth: 'member', operationId: 'updateMemberTag', auditAction: 'updateTag', tag: 'tags', summary: 'Rename or recolour a tag.', description: moderatorOnly, params: S.TagIdParams, body: S.TagWriteBody, response: { 200: S.Tag } },
  { method: 'PUT', path: '/api/tags/{tagId}', writesData: true, auth: 'member', replacedBy: 'PUT /api/member/tags/{tagId}', operationId: 'updateTag', tag: 'tags', summary: 'Deprecated: use PUT /api/member/tags/{tagId}. Removed in 4.0.0.', description: moderatorOnly, params: S.TagIdParams, body: S.TagWriteBody, response: { 200: S.Tag } },
  { method: 'DELETE', path: '/api/member/tags/{tagId}', writesData: true, auth: 'member', operationId: 'deleteMemberTag', auditAction: 'deleteTag', tag: 'tags', summary: 'Delete a tag.', description: moderatorOnly, params: S.TagIdParams, response: { 204: S.NoContent } },
  { method: 'DELETE', path: '/api/tags/{tagId}', writesData: true, auth: 'member', replacedBy: 'DELETE /api/member/tags/{tagId}', operationId: 'deleteTag', tag: 'tags', summary: 'Deprecated: use DELETE /api/member/tags/{tagId}. Removed in 4.0.0.', description: moderatorOnly, params: S.TagIdParams, response: { 204: S.NoContent } },

  { method: 'GET', path: '/api/member/articles/{id}/revisions', writesData: false, auth: 'member', operationId: 'listMemberArticleRevisions', tag: 'articles', summary: 'List the revisions of an article the member may read, newest first, one page at a time.', params: S.IdParams, querystring: S.RevisionListQuery, response: { 200: S.RevisionPage } },
  // My images (spec UPL-5): closed with 403 member_images_closed while uploads.membersManage is off.
  { method: 'GET', path: '/api/member/articles/{id}/vote', writesData: false, auth: 'member', operationId: 'getMemberArticleVote', tag: 'feedback', summary: 'Read the member\'s own answer to "Was this helpful?" for an article they may read.', params: S.IdParams, response: { 200: S.ArticleVote } },
  { method: 'PUT', path: '/api/member/articles/{id}/vote', writesData: true, auth: 'member', rateLimit: 'votes', operationId: 'setMemberArticleVote', tag: 'feedback', summary: 'Answer "Was this helpful?" for an article the member may read, or change the answer.', description: 'One answer per member and article (#88). `404 not_found` for an article the member may not read.', params: S.IdParams, body: S.VoteBody, response: { 200: S.ArticleVote } },
  { method: 'DELETE', path: '/api/member/articles/{id}/vote', writesData: true, auth: 'member', rateLimit: 'votes', operationId: 'deleteMemberArticleVote', tag: 'feedback', summary: 'Take back the member\'s answer to "Was this helpful?" for an article.', description: 'Answers `204` whether or not there was an answer; `404 not_found` for an article the member may not read.', params: S.IdParams, response: { 204: S.NoContent } },
  { method: 'GET', path: '/api/member/feedback', writesData: false, auth: 'member', operationId: 'listArticleFeedback', tag: 'feedback', summary: 'List the articles the Moderator may read that have answers, with their Yes and No counts, most No first.', description: `${moderatorOnly} Voters are never listed (#88).`, querystring: S.FeedbackListQuery, response: { 200: S.FeedbackList } },
  { method: 'GET', path: '/api/member/images', writesData: false, auth: 'member', operationId: 'listMemberImages', tag: 'images', summary: 'List the member\'s own uploaded images, newest first, one page at a time.', description: 'Each image lists only the articles the member may read that use it (SEC-9). `403 member_images_closed` while `uploads.membersManage` is off.', querystring: S.MemberImageListQuery, response: { 200: S.MemberImageList } },
  { method: 'DELETE', path: '/api/member/images/{id}', writesData: true, auth: 'member', operationId: 'deleteMemberImage', tag: 'images', summary: 'Delete one of the member\'s own uploaded images.', description: 'Allowed while the image is unused or used only in articles the member created, which keep their text; `409 image_in_use` otherwise, and `404 not_found` for anyone else\'s image. `403 member_images_closed` while `uploads.membersManage` is off.', params: S.IdParams, response: { 204: S.NoContent } },
  { method: 'GET', path: '/api/member/articles', writesData: false, auth: 'member', operationId: 'listMemberArticles', tag: 'articles', summary: 'List the articles the signed-in member may read.', querystring: S.ArticleListQuery, response: { 200: S.ArticleList } },
  { method: 'GET', path: '/api/member/articles/{id}', writesData: false, auth: 'member', operationId: 'getMemberArticle', tag: 'articles', summary: 'Return an article the signed-in member may read.', params: S.IdParams, response: { 200: S.Article } },
  { method: 'GET', path: '/api/member/tags', writesData: false, auth: 'member', operationId: 'listMemberTags', tag: 'tags', summary: 'List or search the tag catalog, also while public browsing is off.', querystring: S.TagListQuery, response: { 200: Type.Array(S.Tag) } },

  // Admin setup and authentication (API-1), served by the app itself.
  { method: 'GET', path: '/api/setup/status', writesData: false, auth: 'none', operationId: 'getSetupStatus', tag: 'auth', summary: 'Report whether first-run setup is needed and possible.', response: { 200: S.SetupStatus } },
  { method: 'POST', path: '/api/setup', writesData: true, auth: 'none', rateLimit: 'setup', operationId: 'completeSetup', tag: 'auth', summary: 'Create the Admin with the setup password and sign in.', body: S.AdminSetupBody, response: { 201: S.AdminSession } },
  { method: 'POST', path: '/api/admin/login', writesData: true, auth: 'none', rateLimit: 'adminLogin', operationId: 'createAdminSession', tag: 'auth', summary: 'Sign in the Admin.', body: S.Credentials, response: { 200: S.AdminSession } },
  { method: 'POST', path: '/api/admin/logout', writesData: false, auth: 'admin', operationId: 'deleteAdminSession', tag: 'auth', summary: 'Sign out the Admin.', response: { 204: S.NoContent } },
  { method: 'GET', path: '/api/admin/session', writesData: false, auth: 'admin', operationId: 'getAdminSession', tag: 'auth', summary: 'Return the signed-in Admin and the app version.', response: { 200: S.AdminSession } },
  { method: 'POST', path: '/api/admin/password', writesData: true, auth: 'admin', rateLimit: 'adminPassword', operationId: 'changeAdminPassword', tag: 'auth', summary: 'Change the Admin password; ends every other session.', body: S.AdminPasswordBody, response: { 200: S.AdminSession } },

  // 1.x paths of the routes above, deprecated since 2.0.0 and removed in 3.0.0 (VER-10).

  // The Members tab (spec MEM-7).
  { method: 'GET', path: '/api/admin/members', writesData: false, auth: 'admin', operationId: 'listMembers', tag: 'admin', summary: 'List member accounts, newest first, one page at a time.', querystring: S.MemberListQuery, response: { 200: S.MemberList } },
  { method: 'POST', path: '/api/admin/members', writesData: true, auth: 'admin', operationId: 'createMember', tag: 'admin', summary: 'Create a local member account.', description: 'A taken username or email address answers `400 validation_failed` with the field code `duplicate`.', body: S.UserCreateBody, response: { 201: S.MemberResult } },
  { method: 'PUT', path: '/api/admin/members/{id}', writesData: true, auth: 'admin', operationId: 'updateMember', tag: 'admin', summary: 'Replace a member account; a role or security level change, or a deactivation, signs the member out.', params: S.MemberIdParams, body: S.MemberUpdateBody, response: { 200: S.MemberResult } },
  { method: 'POST', path: '/api/admin/members/{id}/password', writesData: true, auth: 'admin', operationId: 'setMemberPassword', tag: 'admin', summary: 'Set a local member\'s password and sign them out.', params: S.MemberIdParams, body: S.UserPasswordBody, response: { 200: S.LocalUser } },
  { method: 'POST', path: '/api/admin/members/{id}/logout', writesData: false, auth: 'admin', operationId: 'deleteMemberSessions', tag: 'admin', summary: 'Sign a member out on every device without deactivating them.', params: S.MemberIdParams, response: { 204: S.NoContent } },
  { method: 'DELETE', path: '/api/admin/members/{id}', writesData: true, auth: 'admin', operationId: 'deleteMember', tag: 'admin', summary: 'Delete a member account and their sessions.', params: S.MemberIdParams, response: { 204: S.NoContent } },
  // The 2.x member routes, deprecated since 2.2.0 and kept until 4.0.0 (VER-10): their responses differ from the routes above.
  { method: 'GET', path: '/api/admin/users', writesData: false, auth: 'admin', replacedBy: 'GET /api/admin/members', ownHandler: true, operationId: 'listUsers', tag: 'admin', summary: 'Deprecated: use GET /api/admin/members, which pages with a cursor. Removed in 4.0.0.', querystring: S.UserListQuery, response: { 200: S.LocalUserList } },
  { method: 'POST', path: '/api/admin/users', writesData: true, auth: 'admin', replacedBy: 'POST /api/admin/members', ownHandler: true, operationId: 'createUser', tag: 'admin', summary: 'Deprecated: use POST /api/admin/members, which answers { member, notices }. Removed in 4.0.0.', body: S.UserCreateBody, response: { 201: S.LocalUser } },
  { method: 'PUT', path: '/api/admin/users/{userId}', writesData: true, auth: 'admin', replacedBy: 'PUT /api/admin/members/{id}', ownHandler: true, operationId: 'updateUser', tag: 'admin', summary: 'Deprecated: use PUT /api/admin/members/{id}, which answers { member, notices }. Removed in 4.0.0.', params: S.UserIdParams, body: S.UserUpdateBody, response: { 200: S.LocalUser } },
  { method: 'PUT', path: '/api/admin/users/{userId}/password', writesData: true, auth: 'admin', replacedBy: 'POST /api/admin/members/{id}/password', ownHandler: true, operationId: 'setUserPassword', tag: 'admin', summary: 'Deprecated: use POST /api/admin/members/{id}/password, which answers with the member. Removed in 4.0.0.', params: S.UserIdParams, body: S.UserPasswordBody, response: { 204: S.NoContent } },
  { method: 'DELETE', path: '/api/admin/users/{userId}', writesData: true, auth: 'admin', replacedBy: 'DELETE /api/admin/members/{id}', ownHandler: true, operationId: 'deleteUser', tag: 'admin', summary: 'Deprecated: use DELETE /api/admin/members/{id}. Removed in 4.0.0.', params: S.UserIdParams, response: { 204: S.NoContent } },
  // The Images tab (spec UPL-4, UPL-6): every upload, whatever its visibility.
  { method: 'GET', path: '/api/admin/images', writesData: false, auth: 'admin', operationId: 'listAdminImages', tag: 'admin', summary: 'List every uploaded image, newest first, one page at a time.', description: 'Each image with its uploader and at most 20 of its uses. `unused=true` lists only unused uploads, `uploader` one member\'s.', querystring: S.AdminImageListQuery, response: { 200: S.AdminImageList } },
  { method: 'GET', path: '/api/admin/images/summary', writesData: false, auth: 'admin', operationId: 'getAdminImageSummary', tag: 'admin', summary: 'Count the uploads and their bytes, all and unused.', response: { 200: S.AdminImageSummary } },
  { method: 'GET', path: '/api/admin/images/{id}/file', writesData: false, auth: 'admin', operationId: 'getAdminImageFile', tag: 'admin', summary: 'Return an uploaded image\'s file, whatever uses it, for the Admin\'s previews.', description: 'Sent like `GET /api/images/{id}`: the detected type, `Content-Disposition: inline`, never cached. An unknown ID answers 404.', params: S.IdParams, response: { 200: S.ImageFile } },
  { method: 'DELETE', path: '/api/admin/images/{id}', writesData: true, auth: 'admin', operationId: 'deleteAdminImage', tag: 'admin', summary: 'Delete an uploaded image, its uses and its file, whatever uses it.', description: 'Article content keeps its text: the image no longer loads where it is shown. Backups made before keep the file (UPL-7).', params: S.IdParams, response: { 204: S.NoContent } },
  { method: 'POST', path: '/api/admin/images/cleanup', writesData: true, auth: 'admin', operationId: 'cleanUpAdminImages', tag: 'admin', summary: 'Delete every upload that is unused now, however recently it was uploaded.', response: { 200: S.ImageCleanupResult } },
  { method: 'GET', path: '/api/admin/stats', writesData: false, auth: 'admin', operationId: 'getStats', tag: 'admin', summary: 'Return content statistics.', response: { 200: S.AdminStats } },
  { method: 'GET', path: '/api/admin/articles', writesData: false, auth: 'admin', operationId: 'listAdminArticles', tag: 'admin', summary: 'List every article, at every visibility level.', querystring: S.ArticleListQuery, response: { 200: S.ArticleList } },
  { method: 'GET', path: '/api/admin/settings', writesData: false, auth: 'admin', operationId: 'getSettings', tag: 'admin', summary: 'Return each dashboard setting with its value and source.', response: { 200: S.AdminSettings } },
  { method: 'PUT', path: '/api/admin/settings', writesData: true, auth: 'admin', operationId: 'updateSettings', tag: 'admin', summary: 'Change dashboard settings; keys config.yaml defines are refused.', body: S.SettingsWriteBody, response: { 200: S.AdminSettings } },
  { method: 'GET', path: '/api/admin/backup', writesData: false, audit: true, auth: 'admin', operationId: 'downloadBackup', tag: 'admin', summary: 'Download a backup ZIP: a pg_dump of the database and config.yaml.', response: { 200: S.BackupArchive } },
  { method: 'POST', path: '/api/admin/restore', writesData: false, auth: 'admin', rateLimit: 'adminUploads', maxBodyBytes: 'backup', multipart: 'backup', operationId: 'restoreBackup', tag: 'admin', summary: 'Preview or restore an uploaded backup ZIP.', description: 'A `multipart/form-data` body with the `backup` file, at most `backup.maxZipBytes`, and `action` (`preview` or `restore`). A restore signs every Admin and member session out.', body: S.RestoreUpload, response: { 200: Type.Union([S.RestoreReport, S.RestorePreview]) } },

  // The server log and the audit log (LOG-18). No route edits or deletes audit entries.
  { method: 'GET', path: '/api/admin/logs/server', writesData: false, auth: 'admin', operationId: 'listServerLog', tag: 'admin', summary: 'List server log entries, newest first.', querystring: S.ServerLogQuery, response: { 200: S.ServerLogList } },
  { method: 'GET', path: '/api/admin/logs/server/export', writesData: false, audit: true, auth: 'admin', operationId: 'exportServerLog', tag: 'admin', summary: 'Download the server log entries that match the filters as JSON Lines or CSV.', querystring: S.ServerLogExportQuery, response: { 200: S.LogExport } },
  { method: 'GET', path: '/api/admin/logs/server/summary', writesData: false, auth: 'admin', operationId: 'getServerLogSummary', tag: 'admin', summary: 'Count the warnings and errors since the server log was last seen.', response: { 200: S.ServerLogSummary } },
  { method: 'POST', path: '/api/admin/logs/server/seen', writesData: false, auth: 'admin', operationId: 'markServerLogSeen', tag: 'admin', summary: 'Mark the server log as seen now.', response: { 204: S.NoContent } },
  { method: 'DELETE', path: '/api/admin/logs/server', writesData: false, auth: 'admin', operationId: 'clearServerLog', tag: 'admin', summary: 'Delete every server log entry.', response: { 204: S.NoContent } },
  { method: 'GET', path: '/api/admin/logs/audit', writesData: false, auth: 'admin', operationId: 'listAuditLog', tag: 'admin', summary: 'List audit log entries, newest first.', querystring: S.AuditLogQuery, response: { 200: S.AuditLogList } },
  { method: 'GET', path: '/api/admin/logs/audit/export', writesData: false, audit: true, auth: 'admin', operationId: 'exportAuditLog', tag: 'admin', summary: 'Download the audit log entries that match the filters as JSON Lines or CSV.', querystring: S.AuditLogExportQuery, response: { 200: S.LogExport } },
];

/** A route-table entry with its derived key, as registered on the Fastify app. */
export interface CompiledRoute extends RouteDefinition {
  /** `METHOD /path`, e.g. `GET /api/articles/{id}`. */
  routeKey: string;
  /** The key the handlers switch on: the route's own key, or for a deprecated path the key of its replacement. */
  handlerKey: string;
  /** Whether the path belongs to the admin API, which uses the Admin cookie. */
  admin: boolean;
  /** Whether the request must carry `x-agt-request: 1` (SEC-5). */
  csrf: boolean;
}

/** Whether a path belongs to the admin API. */
function isAdminPath(pathname: string) {
  return pathname.startsWith('/api/admin/');
}

export const apiRoutes: readonly CompiledRoute[] = routes.map((route) => {
  const admin = isAdminPath(route.path);
  return {
    ...route,
    routeKey: `${route.method} ${route.path}`,
    handlerKey: route.ownHandler ? `${route.method} ${route.path}` : route.replacedBy ?? `${route.method} ${route.path}`,
    admin,
    csrf: route.method !== 'GET' && (admin || route.path === '/api/setup' || route.auth === 'member' || route.path.startsWith('/api/member/')),
  };
});

/** Every declared route key, e.g. `GET /api/articles/{id}`. */
export const routeKeys: readonly string[] = apiRoutes.map((route) => route.routeKey);
