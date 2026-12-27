import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/client';
import { imageFileUrl, uploadImage } from '../lib/memberApi';
import { contentImages, THUMBNAIL_HEIGHT, THUMBNAIL_WIDTH, thumbnailCrop } from '../lib/thumbnails';
import { formatTranslation } from '../translations';
import { useAppSettings } from './AppSettingsContext';
import { Dialog } from './Dialog';
import { useI18n } from './I18n';
import { ImageIcon, TrashIcon, UploadIcon } from './Icons';

/**
 * The editor's Thumbnail field (3.1.0 step 2): one of the images the content shows, or an upload that the browser
 * crops to 16:9 and scales to 640×360 before sending it, or none. The server checks the upload like any image
 * (SEC-9) and the reference on save like an image in the content.
 */
export function ThumbnailField({ value, content, onChange, onBusyChange, error, inputId }: {
  /** The thumbnail's upload ID, or null. */
  value: string | null;
  content: string;
  onChange(value: string | null): void;
  /** While an upload runs, so the editor holds its saves until the thumbnail is known. */
  onBusyChange?(busy: boolean): void;
  error?: string;
  /** The id of the field's first control, for the error summary's link (#120). */
  inputId: string;
}) {
  const { t, bytes, error: describe } = useI18n();
  const { settings } = useAppSettings();
  const strings = t.editor.thumbnail;
  const images = contentImages(content);
  const fileInput = useRef<HTMLInputElement>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const upload = useRef<AbortController | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => () => upload.current?.abort(), []);
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);

  function pick(id: string | null) {
    setFailure('');
    setNotice(id ? strings.set : strings.removed);
    onChange(id);
  }

  async function uploadFile(file: File) {
    setFailure('');
    setNotice('');
    const controller = new AbortController();
    upload.current = controller;
    setBusy(true);
    try {
      let cropped: Blob;
      try {
        cropped = await cropToThumbnail(file);
      } catch {
        setFailure(strings.unreadable);
        return;
      }
      if (cropped.size > settings.uploads.maxImageBytes) {
        setFailure(formatTranslation(t.imageDialog.tooLarge, { size: bytes(settings.uploads.maxImageBytes) }));
        return;
      }
      const extension = cropped.type === 'image/webp' ? 'webp' : 'png';
      const image = await uploadImage(new File([cropped], `thumbnail.${extension}`, { type: cropped.type }), controller.signal);
      if (controller.signal.aborted) return;
      pick(image.id);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setFailure(cause instanceof ApiError || cause instanceof Error ? describe(cause) : strings.unreadable);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  const errorId = `${inputId}-error`;
  const helpId = `${inputId}-help`;
  return (
    <fieldset className="field thumbnail-field" aria-describedby={[helpId, error ? errorId : ''].filter(Boolean).join(' ')}>
      <legend>{strings.label}</legend>
      <div className="thumbnail-field-body">
        {value
          ? <img className="thumbnail-preview" src={imageFileUrl(value)} alt={strings.preview} width={THUMBNAIL_WIDTH} height={THUMBNAIL_HEIGHT} />
          : <p className="thumbnail-empty">{strings.none}</p>}
        <div className="thumbnail-actions">
          <button
            ref={chooseButton}
            id={images.length ? inputId : undefined}
            className="button button-secondary"
            type="button"
            disabled={busy || images.length === 0}
            aria-describedby={images.length === 0 ? `${inputId}-no-images` : undefined}
            onClick={() => setChoosing(true)}
          ><ImageIcon />{strings.choose}</button>
          {/* The error summary links to inputId: on Upload while Choose is disabled, so the link always reaches a control (#120). */}
          <button id={images.length ? undefined : inputId} className="button button-secondary" type="button" disabled={busy} onClick={() => fileInput.current?.click()}><UploadIcon />{strings.upload}</button>
          {value && <button className="button button-secondary" type="button" disabled={busy} onClick={() => pick(null)}><TrashIcon />{strings.remove}</button>}
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            hidden
            tabIndex={-1}
            onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadFile(file); }}
          />
        </div>
      </div>
      <p id={helpId} className="field-help">{strings.help}</p>
      {images.length === 0 && <p id={`${inputId}-no-images`} className="field-help">{strings.noImages}</p>}
      <div role="status" aria-live="polite">{busy ? <p>{strings.uploading}</p> : notice && <p className="success-note">{notice}</p>}</div>
      {failure && <p className="field-error" role="alert">{failure}</p>}
      {error && <p className="field-error" id={errorId}>{error}</p>}
      {choosing && (
        <Dialog title={strings.chooseTitle} description={strings.chooseText} onClose={() => setChoosing(false)} returnFocusRef={chooseButton} className="thumbnail-dialog">
          <ul className="thumbnail-choices">
            {images.map((image, index) => {
              const name = image.alt || formatTranslation(strings.imageNumber, { number: index + 1 });
              return (
                <li key={image.id}>
                  <button
                    type="button"
                    className="thumbnail-choice"
                    aria-pressed={image.id === value}
                    onClick={() => { pick(image.id); setChoosing(false); }}
                  >
                    <img src={imageFileUrl(image.id)} alt="" loading="lazy" />
                    <span>{name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Dialog>
      )}
    </fieldset>
  );
}

/** The centred 16:9 part of the image, scaled to 640×360, as WebP (PNG where the browser cannot write WebP). */
async function cropToThumbnail(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const area = thumbnailCrop(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = THUMBNAIL_WIDTH;
    canvas.height = THUMBNAIL_HEIGHT;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No canvas');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, area.x, area.y, area.width, area.height, 0, 0, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.85));
    if (!blob) throw new Error('No image');
    return blob;
  } finally {
    bitmap.close();
  }
}
