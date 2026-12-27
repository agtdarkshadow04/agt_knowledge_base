import { isUuidV4 } from './api.js';

/**
 * Article thumbnails (3.1.0 step 2), without the DOM: the size the browser
 * crops an upload to, and the images an article's Markdown shows, which the
 * editor offers as thumbnails. The server checks the upload like any image
 * (SEC-9) and makes no thumbnails itself (STACK-1).
 */

/** Thumbnails are 16:9, 640×360: sharp at twice a card's width, small to store. */
export const THUMBNAIL_WIDTH = 640;
export const THUMBNAIL_HEIGHT = 360;

export interface CropArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The centred part of a `width`×`height` image with the thumbnail's 16:9 shape, the largest that fits. */
export function thumbnailCrop(width: number, height: number): CropArea {
  const ratio = THUMBNAIL_WIDTH / THUMBNAIL_HEIGHT;
  if (width / height > ratio) {
    const cropWidth = Math.round(height * ratio);
    return { x: Math.floor((width - cropWidth) / 2), y: 0, width: cropWidth, height };
  }
  const cropHeight = Math.round(width / ratio);
  return { x: 0, y: Math.floor((height - cropHeight) / 2), width, height: cropHeight };
}

export interface ContentImage {
  /** The upload's ID, lowercase. */
  id: string;
  /** The image's alt text in the Markdown; may be empty. */
  alt: string;
}

/** The uploaded images the Markdown shows (`![alt](/api/images/<id>)`), in order, each once. */
export function contentImages(content: string): ContentImage[] {
  const found = new Map<string, ContentImage>();
  for (const match of content.matchAll(/!\[((?:[^\]\\]|\\.)*)\]\(\s*\/api\/images\/([0-9a-fA-F-]{36})(?:\s+"[^"]*")?\s*\)/g)) {
    const id = match[2].toLowerCase();
    if (isUuidV4(id) && !found.has(id)) found.set(id, { id, alt: match[1].replace(/\\(.)/g, '$1').trim() });
  }
  return [...found.values()];
}

/** The upload ID of a thumbnail URL path (`/api/images/<id>`), or null. */
export function thumbnailId(url: string | null): string | null {
  const id = url?.match(/^\/api\/images\/([0-9a-f-]{36})$/i)?.[1]?.toLowerCase();
  return id && isUuidV4(id) ? id : null;
}
