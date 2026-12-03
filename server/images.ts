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
import { ImageRepository, type ImageMime, type ImageRow } from './repository/images.js';

/**
 * Images in articles (#74). Members upload PNG, JPEG, WebP and GIF files,
 * checked by their magic bytes and never trusted by name or declared type
 * (SEC-9). Each file is stored as `<uploadsDir>/<uuid>.<ext>` (DATA-9) and
 * its row in `article_images`. An image is pending, and visible only to its
 * uploader, until a save of an article that references it attaches it; from
 * then on it is read like its article, and it is deleted with the article or
 * once neither the article nor any revision references it; since every
 * revision is kept (#86), that is with the article. Pending
 * images expire after `pendingImageHours`.
 */

export type { ImageMime } from './repository/images.js';

/** How long an upload may stay unattached before the expiry job deletes it. */
export const pendingImageHours = 24;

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
   * and records it as `actor`'s pending image, in this data write. The file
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
  private removeFilesAfterCommit(images: readonly ImageRow[]) {
    if (!images.length) return;
    afterCommit(async () => {
      for (const image of images) await rm(this.path(image), { force: true });
    });
  }

  /**
   * `GET /api/images/{id}`: the image and its file, if the reader may see it.
   * A visitor reads at level 0, and only while public browsing is on.
   * Anything else is `404 not_found`, never `403` (API-5, #74).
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
   * Before an article is created or saved (`articleId` null for a new one):
   * every image the content references must be the article's own, or a
   * pending upload of the member saving it. Another article's image, or
   * another member's pending one, answers `400` with `image_unavailable` on
   * `content`, so an image cannot be shown at a lower level by copying its
   * URL. References to unknown IDs are left alone. The images are locked for
   * the rest of the write. Returns the pending IDs to attach after the save.
   */
  async checkReferences(articleId: string | null, content: string, actor: Actor) {
    const images = await this.repository.lockForSave(imageReferences(content));
    const pending: string[] = [];
    for (const image of images) {
      if (articleId !== null && image.articleId === articleId) continue;
      if (image.articleId === null && image.uploadedBy === actor.sub) {
        pending.push(image.id);
        continue;
      }
      throw invalidField('content', 'image_unavailable', `The content shows image ${image.id}, which belongs to another article or member. Upload the image again.`);
    }
    return pending;
  }

  /** After a save: attaches the member's pending images, then deletes the article's images nothing references any more. */
  async afterSave(articleId: string, pending: readonly string[], actor: Actor) {
    await this.repository.attach(articleId, pending, actor.sub);
    this.removeFilesAfterCommit(await this.repository.deleteUnreferenced(articleId));
  }

  /** Before an article is deleted: its image rows go with it (`ON DELETE CASCADE`), their files after the commit. */
  async beforeDelete(articleId: string) {
    assertDataWrite();
    this.removeFilesAfterCommit(await this.repository.ofArticle(articleId));
  }

  /** The expiry job: deletes pending images older than `pendingImageHours`. */
  async expirePending(now: Date) {
    const expired = await this.repository.deleteExpiredPending(new Date(now.getTime() - pendingImageHours * 3_600_000));
    this.removeFilesAfterCommit(expired);
    return expired.length;
  }
}

/**
 * Runs the expiry job now and every hour, admitted under the activity lease
 * (BAK-12) and as a data write (BAK-8), so it pauses during a restore and
 * waits during a backup.
 */
export function startImageExpiry(
  images: Pick<ImageService, 'expirePending'>,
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
      const deleted = await dataWrite(() => images.expirePending(now()));
      if (deleted) log.info({ source: 'uploads', deleted }, `Deleted ${deleted} image upload${deleted === 1 ? '' : 's'} no article used within ${pendingImageHours} hours.`);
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
