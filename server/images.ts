import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { isUuidV4 } from '../src/lib/api.js';
import { maxImageBytes, type AppConfig } from './config.js';
import type { AppContext } from './context.js';
import { afterCommit, afterRollback, assertDataWrite } from './dataWrite.js';
import type { Actor } from './domain.js';
import { NotFoundError } from './domain.js';
import { HttpError, invalidField } from './http.js';
import { AdminImageRepository, ImageRepository, type AdminImageRow, type ImageMime, type ImageRow } from './repository/images.js';

/**
 * Images in articles (#74) and their management (spec §7.4). Members upload
 * PNG, JPEG, WebP and GIF files, checked by their magic bytes and never
 * trusted by name or declared type (SEC-9). Each file is stored as
 * `<uploadsDir>/<uuid>.<ext>` (DATA-9) and its row in `article_images`.
 *
 * An upload is unused until a save of an article that shows it records the
 * use (`upload_uses`, UPL-2); an article uses it as long as its content or
 * any kept revision shows it, which with the complete history (#86) is until
 * the article is deleted. Its uploader may always read it; anyone else reads
 * it like the article versions that show it (SEC-9). Uploads unused for
 * `unusedImageHours` are deleted by the hourly job (UPL-3).
 */

export type { ImageMime } from './repository/images.js';

/** UPL-3: how long an upload may stay unused before the expiry job deletes it. Fixed, not a setting. */
export const unusedImageHours = 24;

export const imageExtensions: Record<ImageMime, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/** Extensions a client's file name may carry for each type; anything else is a mismatch (SEC-9). */
const extensionTypes: Record<string, ImageMime> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/** A stored file's name: `<uuid>.<ext>` and nothing else. */
export const storedImageName = /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(png|jpg|webp|gif)$/;

export class ImageRejectedError extends HttpError {
  constructor(message: string) {
    super(415, 'image_rejected', message);
    this.name = 'ImageRejectedError';
  }
}

export class ImageTooLargeError extends HttpError {
  constructor(maxBytes: number) {
    super(413, 'file_too_large', `The image is larger than the ${maxBytes}-byte limit.`, { params: { maxBytes } });
    this.name = 'ImageTooLargeError';
  }
}

/** The image type from the file's magic bytes; SVG, HTML and everything else give null. */
export function detectImageType(data: Uint8Array): ImageMime | null {
  const ascii = (start: number, end: number) => Buffer.from(data.subarray(start, end)).toString('latin1');
  if (
    data.length >= 24
    && data[0] === 0x89 && ascii(1, 4) === 'PNG' && data[4] === 0x0d && data[5] === 0x0a
    && data[6] === 0x1a && data[7] === 0x0a && ascii(12, 16) === 'IHDR'
  ) {
    return 'image/png';
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 16 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP' && ascii(12, 15) === 'VP8') return 'image/webp';
  if (data.length >= 13 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return 'image/gif';
  return null;
}

/**
 * Checks an upload by its contents (SEC-9): one of the four types, at most
 * `maxBytes`; a declared type or a file extension that names another type
 * than the contents is rejected.
 */
export function validateImage(
  data: Uint8Array,
  options: { maxBytes?: number; declaredMime?: string | null; fileName?: string | null } = {},
): ImageMime {
  const limit = Math.min(options.maxBytes ?? maxImageBytes, maxImageBytes);
  if (data.length === 0) throw new HttpError(400, 'file_required', 'The image file is empty.');
  if (data.length > limit) throw new ImageTooLargeError(limit);
  const detected = detectImageType(data);
  if (!detected) throw new ImageRejectedError('Only PNG, JPEG, WebP and GIF images are allowed (never SVG). The file is not one of these.');
  const declared = options.declaredMime?.toLowerCase().split(';')[0].trim();
  if (declared && declared !== 'application/octet-stream') {
    const normalized = declared === 'image/jpg' || declared === 'image/pjpeg' ? 'image/jpeg' : declared;
    if (normalized !== detected) throw new ImageRejectedError(`The declared type ${declared.slice(0, 100)} does not match the file contents (${detected}).`);
  }
  const extension = options.fileName ? extname(options.fileName).slice(1).toLowerCase() : '';
  if (extension && extensionTypes[extension] !== detected) {
    throw new ImageRejectedError(`The file extension .${extension.slice(0, 20)} does not match the file contents (${detected}).`);
  }
  return detected;
}

/** `storage.dataDir/storage.uploadsDir` (DATA-9). */
export function uploadsDirectory(config: Pick<AppConfig, 'storage'>) {
  return resolve(config.storage.dataDir, config.storage.uploadsDir);
}

export function imageFileName(image: Pick<ImageRow, 'id' | 'mimeType'>) {
  return `${image.id}.${imageExtensions[image.mimeType]}`;
}

/** The URL path of an image, as article Markdown references it. */
export function imageUrl(id: string) {
  return `/api/images/${id}`;
}

/** The IDs of every `/api/images/<uuid>` in `content`, lowercase, each once. */
export function imageReferences(content: string): string[] {
  const ids = new Set<string>();
  for (const match of content.matchAll(/\/api\/images\/([0-9a-fA-F-]{36})(?![0-9a-fA-F-])/g)) {
    if (isUuidV4(match[1])) ids.add(match[1].toLowerCase());
  }
  return [...ids];
}

export interface UploadedFile {
  /** The temporary file the multipart upload was streamed to. */
  file: string;
  fileName: string | null;
  mimeType: string | null;
}

export interface StoredImage {
  id: string;
  url: string;
  mimeType: ImageMime;
  size: number;
}

export class ImageService {
  private readonly repository: ImageRepository;
  private readonly directory: string;

  constructor(context: Pick<AppContext, 'config' | 'db'>) {
    this.repository = new ImageRepository(context.db);
    this.directory = uploadsDirectory(context.config);
  }

  /** Where a stored image's file is. */
  path(image: Pick<ImageRow, 'id' | 'mimeType'>) {
    return join(this.directory, imageFileName(image));
  }

  /**
   * `POST /api/images`: checks the uploaded file, writes it under a new name
   * and records it as `actor`'s unused upload, in this data write. The file
   * goes again if the write rolls back.
   */
  async upload(upload: UploadedFile, actor: Actor, maxBytes: number): Promise<StoredImage> {
    assertDataWrite();
    const { size } = await stat(upload.file);
    const limit = Math.min(maxBytes, maxImageBytes);
    if (size > limit) throw new ImageTooLargeError(limit);
    const data = await readFile(upload.file);
    const mimeType = validateImage(data, { maxBytes: limit, declaredMime: upload.mimeType, fileName: upload.fileName });
    const image = { id: randomUUID(), mimeType, sizeBytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
    await this.writeFile(image, data);
    await this.repository.insert(image, actor);
    return { id: image.id, url: imageUrl(image.id), mimeType, size: data.length };
  }

  /** Writes the file first, under a temporary name and then its own (BAK-12, "Every data write", step 3). */
  private async writeFile(image: Pick<ImageRow, 'id' | 'mimeType'>, data: Buffer) {
    assertDataWrite();
    await mkdir(this.directory, { recursive: true, mode: 0o750 });
    const target = this.path(image);
    const temporary = join(this.directory, `.${imageFileName(image)}.tmp`);
    afterRollback(() => rm(target, { force: true }));
    try {
      await writeFile(temporary, data, { flag: 'wx', mode: 0o640 });
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  /** Deletes the files of removed images once the write has committed. */
  removeFilesAfterCommit(images: readonly ImageRow[]) {
    if (!images.length) return;
    afterCommit(async () => {
      for (const image of images) await rm(this.path(image), { force: true });
    });
  }

  /**
   * `GET /api/images/{id}`: the image and its file, if the reader may see it
   * (SEC-9). A visitor reads at level 0, and only while public browsing is
   * on. Anything else is `404 not_found`, never `403` (API-5, #74).
   */
  async read(id: string, actor: Actor | null, publicBrowsing: boolean) {
    if (!isUuidV4(id) || (!actor && !publicBrowsing)) throw new NotFoundError('Image not found.');
    const image = await this.repository.findVisible(id.toLowerCase(), actor?.securityLevel ?? 0, actor?.sub ?? null);
    if (!image) throw new NotFoundError('Image not found.');
    const path = this.path(image);
    try {
      await stat(path);
    } catch {
      throw new NotFoundError('Image not found.');
    }
    return { image, path };
  }

  /**
   * After an article write, inside it (`article` as saved, at its new
   * version): every image the content shows, and its thumbnail, must be one the article already
   * uses, or an unused upload of the member saving it (SEC-9; stricter than
   * the spec, so an image never moves to another article, and so never to a
   * lower level). Anything else answers `400` with `not_allowed` (reason `image_unavailable`) on
   * `content`, or on `thumbnailImageId` for the thumbnail: another article's image, another member's upload, and an image
   * that does not exist (or was deleted in the meantime, UPL-2) unless an
   * earlier version of this article showed it, since deleting an image keeps
   * the text that shows it (UPL-4). The images are locked for the rest of the
   * write. Returns the uploads the article starts to use.
   */
  async checkReferences(article: { id: string; version: number; thumbnailImageId: string | null }, content: string, actor: Actor) {
    const inContent = imageReferences(content);
    const thumbnail = article.thumbnailImageId;
    const ids = thumbnail && !inContent.includes(thumbnail) ? [...inContent, thumbnail] : inContent;
    const images = await this.repository.lockForSave(ids);
    const refuse = (id: string): never => {
      // SEC-9's not_allowed; the deprecated reason keeps the 3.0.0 field code until 4.0.0 (VER-10).
      if (!inContent.includes(id)) {
        throw invalidField('thumbnailImageId', 'not_allowed', `The thumbnail is image ${id}, which belongs to another article or member, or no longer exists. Choose or upload another.`, { reason: 'image_unavailable' });
      }
      throw invalidField('content', 'not_allowed', `The content shows image ${id}, which belongs to another article or member, or no longer exists. Upload the image again.`, { reason: 'image_unavailable' });
    };
    const found = new Set(images.map((image) => image.id));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length) {
      const shown = await this.repository.shownBefore(article.id, article.version, missing);
      for (const id of missing) if (!shown.has(id)) refuse(id);
    }
    const adding: string[] = [];
    for (const image of images) {
      if (image.usedBy.includes(article.id)) continue;
      if (!image.usedBy.length && image.uploaderType === 'member' && image.uploadedBy === actor.sub) {
        adding.push(image.id);
        continue;
      }
      refuse(image.id);
    }
    return adding;
  }

  /** After the check: records the article's new uses (UPL-2), in the same write. */
  async afterSave(articleId: string, adding: readonly string[]) {
    await this.repository.recordUses(articleId, adding);
  }

  /**
   * After an article is deleted, in the same data write: its uses go, and its
   * images become unused (UPL-2). Their uploaders still read them, and the
   * expiry job deletes them 24 hours later (UPL-3). It runs after the delete,
   * so a delete locks the article row before the image rows, in the same
   * order as a save (`checkReferences()`), and the two never deadlock.
   * `upload_uses.target_id` has no foreign key, so the uses are still there.
   */
  async afterDelete(articleId: string) {
    assertDataWrite();
    await this.repository.releaseArticle(articleId);
  }

  /** UPL-3: deletes the uploads unused for more than `unusedImageHours`; their files go after the commit. */
  async expireUnused(now: Date) {
    const expired = await this.repository.deleteUnusedSince(new Date(now.getTime() - unusedImageHours * 3_600_000));
    this.removeFilesAfterCommit(expired);
    return { deleted: expired.length, bytes: expired.reduce((total, image) => total + image.sizeBytes, 0) };
  }
}

/** An upload as an admin response shows it (spec UPL-4). */
function adminImage(row: AdminImageRow) {
  const uploader = row.uploaderType === 'member'
    ? row.uploadedBy
      ? { type: 'member' as const, id: row.uploadedBy, ...(row.uploaderUsername ? { username: row.uploaderUsername } : {}) }
      : { type: 'deleted_member' as const }
    : { type: row.uploaderType };
  return {
    id: row.id,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    createdAt: row.createdAt.toISOString(),
    unusedSince: row.unusedSince?.toISOString() ?? null,
    uploader,
    useCount: row.useCount,
    uses: row.uses.map((use) => ({ ...use, url: `/?article=${use.targetId}` })),
  };
}

/**
 * The Images tab (spec UPL-4): every upload and every use, whatever its
 * visibility (SEC-9), through admin routes only. Deleting an upload never
 * rewrites article Markdown (SEC-12); the file goes after the commit.
 */
export class AdminImageService {
  private readonly repository: AdminImageRepository;
  private readonly images: ImageService;

  constructor(context: Pick<AppContext, 'config' | 'db'>) {
    this.repository = new AdminImageRepository(context.db);
    this.images = new ImageService(context);
  }

  async list(query: { unused: boolean; uploader: string; limit: number; cursor: string }) {
    const page = await this.repository.list(query);
    return { items: page.items.map(adminImage), nextCursor: page.nextCursor };
  }

  summary() {
    return this.repository.summary();
  }

  /** `GET /api/admin/images/{id}/file`: any upload's file, or `404 not_found`. */
  async file(id: string) {
    const image = isUuidV4(id) ? await this.repository.find(id.toLowerCase()) : null;
    if (!image) throw new NotFoundError('Image not found.');
    const path = this.images.path(image);
    try {
      await stat(path);
    } catch {
      throw new NotFoundError('Image not found.');
    }
    return { image, path };
  }

  /** `DELETE /api/admin/images/{id}`: the upload and its uses, whatever uses it; the file after the commit. */
  async delete(id: string) {
    const image = isUuidV4(id) ? await this.repository.delete(id.toLowerCase()) : null;
    if (!image) throw new NotFoundError('Image not found.');
    this.images.removeFilesAfterCommit([image]);
    return image;
  }

  /** `POST /api/admin/images/cleanup`: every upload unused now, however recently. */
  async cleanUp() {
    const deleted = await this.repository.deleteUnused();
    this.images.removeFilesAfterCommit(deleted);
    return { deleted: deleted.length, bytes: deleted.reduce((total, image) => total + image.sizeBytes, 0) };
  }
}

/**
 * My images (spec UPL-5): a member's own uploads. The routes answer
 * `403 member_images_closed` while `uploads.membersManage` is off; uploading is
 * unaffected. Each item lists only the uses the member may read (SEC-9).
 */
export class MemberImageService {
  private readonly repository: AdminImageRepository;
  private readonly images: ImageService;

  constructor(context: Pick<AppContext, 'config' | 'db'>) {
    this.repository = new AdminImageRepository(context.db);
    this.images = new ImageService(context);
  }

  async list(actor: Actor, query: { unused: boolean; limit: number; cursor: string }) {
    const page = await this.repository.list({ ...query, uploader: actor.sub, usesVisibleAt: actor.securityLevel });
    return {
      items: page.items.map((row) => ({
        id: row.id,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        createdAt: row.createdAt.toISOString(),
        unusedSince: row.unusedSince?.toISOString() ?? null,
        inUse: row.useCount > 0,
        uses: row.uses.map((use) => ({ ...use, url: `/?article=${use.targetId}` })),
      })),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * Deletes the member's own upload while it is unused or used only in
   * articles they created (their older revisions then show the fallback,
   * UPL-4); `409 image_in_use` otherwise. Anyone else's upload is `404`.
   */
  async delete(actor: Actor, id: string) {
    const result = isUuidV4(id) ? await this.repository.deleteOwn(id.toLowerCase(), actor.sub) : null;
    if (!result) throw new NotFoundError('Image not found.');
    if (result === 'in_use') {
      throw new HttpError(409, 'image_in_use', 'An article another member created uses this image. Only the Admin can delete it.');
    }
    this.images.removeFilesAfterCommit([result]);
    return result;
  }
}

/**
 * UPL-3: runs the expiry job at startup and then every hour, admitted under the activity lease
 * (BAK-12) and as a data write (BAK-8), so it pauses during a restore and
 * waits during a backup.
 */
export function startImageExpiry(
  images: Pick<ImageService, 'expireUnused'>,
  dataWrite: <T>(work: () => Promise<T>) => Promise<T>,
  admit: () => Promise<{ release(): void } | null>,
  log: { info(details: object, message: string): void; error(details: object, message: string): void },
  now: () => Date = () => new Date(),
) {
  const run = async () => {
    let admission: { release(): void } | null;
    try {
      admission = await admit();
    } catch (error) {
      log.error({ source: 'uploads', err: error }, 'The expiry of unused image uploads could not start.');
      return;
    }
    if (!admission) return;
    try {
      const { deleted, bytes } = await dataWrite(() => images.expireUnused(now()));
      if (deleted) log.info({ source: 'uploads', deleted, bytes }, `Deleted ${deleted} image upload${deleted === 1 ? '' : 's'} (${bytes} bytes) unused for more than ${unusedImageHours} hours.`);
    } catch (error) {
      log.error({ source: 'uploads', err: error }, 'The expiry of unused image uploads failed.');
    } finally {
      admission.release();
    }
  };
  const first = run();
  const timer = setInterval(() => void run(), 60 * 60 * 1000);
  timer.unref();
  return { first, stop: () => clearInterval(timer) };
}
