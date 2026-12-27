import type {
  Article,
  ArticleListParams,
  ArticleListResponse,
  ArticleRevision,
  ArticleWrite,
  ApplicationSettings,
  CanonicalTag,
  OrphanTagReference,
  SessionUser,
  TagWrite,
  UploadedImage,
  MemberImageList,
  ArticleVote,
  FeedbackList,
  VoteValue,
} from './api.js';
import { apiRequest as request } from './client.js';

/**
 * The member UI's API calls, all through `apiRequest()` (FE-2). The member
 * session is an HttpOnly cookie, never visible to JavaScript. Admin panel
 * requests live in src/admin/api.ts and are not part of this bundle.
 */

/** Builds a query string from the set, non-default values. */
export function queryString(params: Record<string, unknown>) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '' && value !== 'all') query.set(key, String(value));
  });
  const text = query.toString();
  return text ? `?${text}` : '';
}

/** Signs a member in; the server sets the HttpOnly member session cookie. */
export function createLocalSession(username: string, password: string, rememberMe = false) {
  return request<SessionUser>('/member/login', {
    method: 'POST',
    body: rememberMe ? { username, password, rememberMe } : { username, password },
  });
}

/** Signs a member in with their AGT account; the server asks AGT IAM and sets the member session cookie. */
export function createAgtSession(travellerName: string, password: string, rememberMe = false) {
  return request<SessionUser>('/member/iam/login', {
    method: 'POST',
    body: rememberMe ? { travellerName, password, rememberMe } : { travellerName, password },
  });
}

/** A local member changes their own password (spec MEM-6); the server ends their other sessions and renews this one. */
export function changeMemberPassword(input: { currentPassword: string; password: string; passwordConfirmation?: string }) {
  return request<SessionUser>('/member/password', { method: 'POST', body: input });
}

/** Signs out this browser; with `allDevices`, every session of the member on every device (#79). */
export function deleteLocalSession(allDevices = false) {
  return request<void>('/member/logout', { method: 'POST', ...(allDevices ? { body: { allDevices: true } } : {}) });
}

export function getApplicationSettings(signal?: AbortSignal) {
  return request<ApplicationSettings>('/settings/public', { signal });
}

export function getLocalSession() {
  return request<SessionUser>('/member/session');
}

/** `member` reads through the member routes, which also return restricted articles the member may see. */
export function listArticles(params: ArticleListParams, signal?: AbortSignal, member = false) {
  const prefix = member ? '/member' : '';
  return request<ArticleListResponse>(`${prefix}/articles${queryString({ ...params })}`, { signal });
}

export function getArticle(id: string, signal?: AbortSignal, member = false) {
  const prefix = member ? '/member' : '';
  return request<Article>(`${prefix}/articles/${encodeURIComponent(id)}`, { signal });
}

export function listTags(search = '', signal?: AbortSignal, member = false) {
  const prefix = member ? '/member' : '';
  return request<CanonicalTag[]>(`${prefix}/tags${queryString({ search: search.trim() })}`, { signal });
}

export function createTag(input: TagWrite) {
  return request<CanonicalTag>('/member/tags', { method: 'POST', body: input });
}

export function updateTag(id: string, input: TagWrite) {
  return request<CanonicalTag>(
    `/member/tags/${encodeURIComponent(id)}`,
    { method: 'PUT', body: input },
  );
}

export function deleteTag(id: string) {
  return request<void>(`/member/tags/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function listOrphanTagReferences(signal?: AbortSignal) {
  return request<OrphanTagReference[]>('/member/tags/orphans', { signal });
}

export function removeOrphanTagReference(
  articleId: string,
  tagId: string,
  version: number,
) {
  return request<Article>(
    `/member/articles/${encodeURIComponent(articleId)}/orphan-tags/${encodeURIComponent(tagId)}?version=${version}`,
    { method: 'DELETE' },
  );
}

/** One page of an article's revisions the member may read, newest first (#86, API-8). */
export function listArticleRevisions(id: string, cursor = '', signal?: AbortSignal) {
  const query = new URLSearchParams({ limit: '20' });
  if (cursor) query.set('cursor', cursor);
  return request<{ items: ArticleRevision[]; nextCursor: string | null }>(`/member/articles/${encodeURIComponent(id)}/revisions?${query}`, { signal });
}

export function createArticle(input: ArticleWrite) {
  return request<Article>('/member/articles', { method: 'POST', body: input });
}

export function updateArticle(id: string, input: ArticleWrite) {
  return request<Article>(
    `/member/articles/${encodeURIComponent(id)}`,
    { method: 'PUT', body: input },
  );
}

export function deleteArticle(id: string, version: number) {
  return request<void>(
    `/member/articles/${encodeURIComponent(id)}?version=${version}`,
    { method: 'DELETE' },
  );
}

export function setArticleProtection(id: string, isProtected: boolean, version: number) {
  return request<Article>(
    `/member/articles/${encodeURIComponent(id)}/protection`,
    { method: 'POST', body: { isProtected, version } },
  );
}

export function setArticlePinned(id: string, isPinned: boolean, version: number) {
  return request<Article>(
    `/member/articles/${encodeURIComponent(id)}/pinning`,
    { method: 'POST', body: { isPinned, version } },
  );
}

export function setArticleVerified(id: string, isVerified: boolean, version: number) {
  return request<Article>(
    `/member/articles/${encodeURIComponent(id)}/verification`,
    { method: 'POST', body: { isVerified, version } },
  );
}

export function restoreArticleRevision(id: string, revisionVersion: number, currentVersion: number) {
  return request<Article>(
    `/member/articles/${encodeURIComponent(id)}/revisions/${revisionVersion}/restore`,
    { method: 'POST', body: { currentVersion } },
  );
}

/**
 * Uploads an image for an article (#74) as the multipart field `image`. The
 * server checks it by its magic bytes (SEC-9); it stays pending until an
 * article that shows it is saved.
 */
export function uploadImage(file: File, signal?: AbortSignal) {
  const form = new FormData();
  form.append('image', file, file.name);
  return request<UploadedImage>('/member/images', { method: 'POST', body: form, signal });
}

/** My images (spec UPL-5): the member's own uploads, newest first, one page at a time (API-8). */
export function listMyImages(params: { unused?: boolean; cursor?: string }, signal?: AbortSignal) {
  return request<MemberImageList>(`/member/images${queryString({ unused: params.unused ? 'true' : undefined, cursor: params.cursor })}`, { signal });
}

/** Deletes one of the member's own uploads; `409 image_in_use` while another member's article uses it. */
export function deleteMyImage(id: string) {
  return request<void>(`/member/images/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** The address of an image file; the uploader may always read their own (SEC-9). */
export function imageFileUrl(id: string) {
  return `/api/images/${encodeURIComponent(id)}`;
}

/** #88: the member's own answer to "Was this helpful?" for an article. */
export function getArticleVote(id: string, signal?: AbortSignal) {
  return request<ArticleVote>(`/member/articles/${encodeURIComponent(id)}/vote`, { signal });
}

/** #88: answers "Was this helpful?", or changes the answer. */
export function setArticleVote(id: string, value: VoteValue) {
  return request<ArticleVote>(`/member/articles/${encodeURIComponent(id)}/vote`, { method: 'PUT', body: { value } });
}

/** #88: takes the member's answer back. */
export function deleteArticleVote(id: string) {
  return request<void>(`/member/articles/${encodeURIComponent(id)}/vote`, { method: 'DELETE' });
}

/** #88: the Moderators' Feedback list, most No first, one page at a time (API-8). */
export function listArticleFeedback(cursor = '', signal?: AbortSignal) {
  return request<FeedbackList>(`/member/feedback${queryString({ cursor: cursor || undefined })}`, { signal });
}
