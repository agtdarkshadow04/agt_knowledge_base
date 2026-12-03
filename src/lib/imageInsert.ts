/**
 * The checks of the editor's image dialog (#74), before anything is uploaded
 * (FE-6): a new image needs a file within `uploads.maxImageBytes`, and every
 * image needs alt text, so readers who cannot see it know what it shows. The
 * server checks the file again, by its magic bytes (SEC-9).
 */

export type ImageInsertProblem = 'required' | 'too_large';

export interface ImageInsertInput {
  /** The chosen file; `null` when none is chosen, and ignored when an image is edited. */
  file: { size: number } | null;
  altText: string;
  maxBytes: number;
  /** An image already in the article: only its alt text changes. */
  editing: boolean;
}

export interface ImageInsertErrors {
  file?: ImageInsertProblem;
  altText?: 'required';
}

export function imageInsertErrors({ file, altText, maxBytes, editing }: ImageInsertInput): ImageInsertErrors {
  const errors: ImageInsertErrors = {};
  if (!editing) {
    if (!file || file.size === 0) errors.file = 'required';
    else if (file.size > maxBytes) errors.file = 'too_large';
  }
  if (!altText.trim()) errors.altText = 'required';
  return errors;
}
