import { ArticleService } from './article-service.js';
import { json, noContent, parseBody, pathId } from './api-response.js';
import { requireActor } from './auth.js';
import { HttpError, invalidField } from './http.js';
import { ImageService, MemberImageService } from './images.js';
import { SettingsService } from './settings-service.js';
import { PostgresArticleRepository } from './repository/articles.js';
import { PostgresVoteRepository } from './repository/votes.js';
import type { AppContext } from './context.js';
import { ForbiddenError, NotFoundError, type Actor } from './domain.js';
import type { ApiRequest, ApiResponse } from './routes.js';
import { TagService } from './tag-service.js';
import {
  parseArticleWrite,
  parseFeedbackListQuery,
  parseListQuery,
  parseMemberImageListQuery,
  parseRevisionListQuery,
  parsePinWrite,
  parseProtectionWrite,
  parseRestoreWrite,
  parseTagListQuery,
  parseTagWrite,
  parseVerificationWrite,
  parseVoteWrite,
} from '../src/lib/validation.js';

/**
 * Member routes: what signed-in Editors and Moderators can read and change.
 * They exist because of the AUTH-1 deviation (AGENTS.md), and mirror
 * `adminRoutes.ts`; the public reads are served by `app.ts` (REPO-1).
 */

const articleId = (request: ApiRequest) => pathId(request, 'id', 'article');
const tagId = (request: ApiRequest) => pathId(request, 'tagId', 'tag');

function revisionVersion(request: ApiRequest) {
  const version = Number(request.pathParameters.version);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw invalidField('version', 'invalid_format', 'A valid revision version is required.');
  }
  return version;
}

export type MemberRequestHandler = (request: ApiRequest) => Promise<ApiResponse>;

/**
 * Builds the member route dispatcher. Errors are thrown, never turned into
 * responses here: the app's single error handler does that (SRV-5).
 */
export function createMemberRequestHandler(context: Pick<AppContext, 'config' | 'db'>): MemberRequestHandler {
  const repository = new PostgresArticleRepository(context.db);
  const service = new ArticleService(repository);
  const tagService = new TagService(repository);
  const images = new ImageService(context);
  const settings = new SettingsService(context);
  const memberImages = new MemberImageService(context);
  const votes = new PostgresVoteRepository(context.db);

  /** #88: an article the member may not read answers like one that does not exist. */
  const articleNotFound = () => new NotFoundError('Article not found.');
  /** LOG-14: a vote's audit entry targets the article; the summary has the field name, never the answer. */
  const voteAudit = (id: string) => ({ targetType: 'article', targetId: id, details: {} });

  /** UPL-5: My images is open only while `uploads.membersManage` is on. */
  async function requireMyImages() {
    if (!(await settings.values())['uploads.membersManage']) {
      throw new HttpError(403, 'member_images_closed', 'The Admin has switched My images off.');
    }
  }

  /**
   * #74, UPL-2: after an article write, in the same data write. The images
   * the content shows must be the article's own or the member's unused
   * uploads (checked after the write, so a refused write answers as before);
   * the article's new uses are recorded. So must its thumbnail: the ID the
   * request wrote, if it sent one, else the one the article keeps (a write
   * that leaves it out, or one of the flag routes).
   */
  async function saveImages<A extends { id: string; version: number; content: string; thumbnail: string | null }>(article: A, actor: Actor, written?: string | null) {
    const thumbnailImageId = written !== undefined ? written : article.thumbnail?.split('/').pop() ?? null;
    const adding = await images.checkReferences({ ...article, thumbnailImageId }, article.content, actor);
    await images.afterSave(article.id, adding);
    return article;
  }

  return async function handleRequest(request: ApiRequest): Promise<ApiResponse> {
    switch (request.routeKey) {
      case 'GET /api/member/tags': {
        requireActor(request);
        const input = parseTagListQuery(request.query);
        return json(200, await tagService.list(input.search));
      }
      case 'GET /api/member/articles':
        return json(200, await service.list(parseListQuery(request.query), requireActor(request)));
      case 'GET /api/member/articles/{id}':
        return json(200, await service.get(articleId(request), requireActor(request)));
      case 'GET /api/articles/{id}/revisions': {
        const actor = requireActor(request);
        return json(200, await service.listRevisions(articleId(request), actor));
      }
      case 'GET /api/member/articles/{id}/revisions':
        return json(200, await service.listRevisionPage(articleId(request), requireActor(request), parseRevisionListQuery(request.query)));
      case 'GET /api/member/articles/{id}/vote': {
        const actor = requireActor(request);
        const value = await votes.get(articleId(request), actor.securityLevel, actor.sub);
        if (value === undefined) throw articleNotFound();
        return json(200, { value });
      }
      case 'PUT /api/member/articles/{id}/vote': {
        const actor = requireActor(request);
        const id = articleId(request);
        const { value } = parseVoteWrite(request.body);
        if (!(await votes.set(id, actor.securityLevel, actor.sub, value))) throw articleNotFound();
        return { ...json(200, { value }), audit: voteAudit(id) };
      }
      case 'DELETE /api/member/articles/{id}/vote': {
        const actor = requireActor(request);
        const id = articleId(request);
        if (!(await votes.clear(id, actor.securityLevel, actor.sub))) throw articleNotFound();
        return { ...noContent(), audit: voteAudit(id) };
      }
      case 'GET /api/member/feedback': {
        const actor = requireActor(request);
        if (actor.role !== 'Moderator') throw new ForbiddenError('Only Moderators can see article feedback.');
        return json(200, await votes.feedback({ ...parseFeedbackListQuery(request.query), level: actor.securityLevel }));
      }
      case 'GET /api/member/images': {
        const actor = requireActor(request);
        await requireMyImages();
        return json(200, await memberImages.list(actor, parseMemberImageListQuery(request.query)));
      }
      case 'DELETE /api/member/images/{id}': {
        const actor = requireActor(request);
        await requireMyImages();
        const image = await memberImages.delete(actor, request.pathParameters.id ?? '');
        // UPL-6, LOG-14: the upload's ID, type, size and use count, never its contents.
        return { ...noContent(), audit: { targetType: 'image', targetId: image.id, details: { mimeType: image.mimeType, sizeBytes: image.sizeBytes, useCount: image.useCount } } };
      }
      case 'POST /api/member/images': {
        const actor = requireActor(request);
        if (!request.upload) throw new HttpError(400, 'file_required', 'Upload an image as the image file.');
        const maxBytes = (await settings.values())['uploads.maxImageBytes'];
        const image = await images.upload(request.upload, actor, maxBytes);
        return { ...json(201, image), audit: { targetType: 'image', targetId: image.id, details: { mimeType: image.mimeType, size: image.size } } };
      }
      case 'POST /api/member/articles': {
        const input = parseArticleWrite(parseBody(request));
        const actor = requireActor(request);
        return json(201, await saveImages(await service.create(input, actor), actor, input.thumbnailImageId ?? null));
      }
      case 'POST /api/member/tags':
        return json(201, await tagService.create(parseTagWrite(parseBody(request)), requireActor(request)));
      case 'PUT /api/member/tags/{tagId}':
        return json(200, await tagService.update(tagId(request), parseTagWrite(parseBody(request)), requireActor(request)));
      case 'DELETE /api/member/tags/{tagId}':
        await tagService.delete(tagId(request), requireActor(request));
        return noContent();
      case 'GET /api/member/tags/orphans':
        return json(200, await tagService.listOrphans(requireActor(request)));
      case 'PUT /api/member/articles/{id}': {
        const id = articleId(request);
        const input = parseArticleWrite(parseBody(request));
        const actor = requireActor(request);
        return json(200, await saveImages(await service.update(id, input, actor), actor, input.thumbnailImageId));
      }
      case 'POST /api/member/articles/{id}/protection': {
        const input = parseProtectionWrite(parseBody(request));
        return json(200, await saveImages(await service.setProtection(articleId(request), input.isProtected, input.version, requireActor(request)), requireActor(request)));
      }
      case 'POST /api/member/articles/{id}/pinning': {
        const input = parsePinWrite(parseBody(request));
        return json(200, await saveImages(await service.setPinned(articleId(request), input.isPinned, input.version, requireActor(request)), requireActor(request)));
      }
      case 'POST /api/member/articles/{id}/verification': {
        const input = parseVerificationWrite(parseBody(request));
        return json(200, await saveImages(await service.setVerified(articleId(request), input.isVerified, input.version, requireActor(request)), requireActor(request)));
      }
      case 'POST /api/member/articles/{id}/revisions/{version}/restore': {
        const input = parseRestoreWrite(parseBody(request));
        return json(200, await saveImages(await service.restore(
          articleId(request),
          revisionVersion(request),
          input.currentVersion,
          requireActor(request),
        ), requireActor(request)));
      }
      case 'DELETE /api/member/articles/{id}/orphan-tags/{tagId}': {
        const version = Number(request.query.version);
        if (!Number.isSafeInteger(version) || version < 1) throw invalidField('version', 'invalid_format', 'A valid version is required.');
        return json(200, await saveImages(await service.removeOrphanTag(
          articleId(request),
          tagId(request),
          version,
          requireActor(request),
        ), requireActor(request)));
      }
      case 'DELETE /api/member/articles/{id}': {
        const version = Number(request.query.version);
        if (!Number.isSafeInteger(version) || version < 1) throw invalidField('version', 'invalid_format', 'A valid version is required.');
        const id = articleId(request);
        await service.delete(id, version, requireActor(request));
        // UPL-2: the article's images become unused; the expiry job deletes them 24 hours later (UPL-3).
        // After the delete, so the article row is locked before the image rows, as in a save.
        await images.afterDelete(id);
        return noContent();
      }
      default:
        throw new HttpError(404, 'not_found', 'Route not found.');
    }
  };
}
