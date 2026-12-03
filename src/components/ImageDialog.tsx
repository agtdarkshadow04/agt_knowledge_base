import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { closeImageDialog$, imageDialogState$, saveImage$, useCellValue, usePublisher } from '@mdxeditor/editor';
import { ApiError } from '../lib/client';
import { imageInsertErrors, type ImageInsertErrors } from '../lib/imageInsert';
import { uploadImage } from '../lib/memberApi';
import { formatTranslation } from '../translations';
import { useAppSettings } from './AppSettingsContext';
import { Dialog } from './Dialog';
import { TextField } from './Field';
import { useI18n } from './I18n';

/**
 * The rich editor's image dialog (#74), in place of MDXEditor's own: the AGT
 * `Dialog` (A11Y-2) with labelled fields (A11Y-5), a required alt text, the
 * size limit checked before the upload (FE-6), and the upload through
 * `apiFetch()` (FE-2). It inserts `![alt](/api/images/<id>)`; editing an image
 * already in the article changes its alt text only.
 *
 * It renders into `document.body`, so its form is never nested in the article
 * form; React still bubbles its events through the editor, so the submit stops
 * there.
 */
export function ImageDialog() {
  const state = useCellValue(imageDialogState$);
  if (state.type === 'inactive') return null;
  return createPortal(
    <ImageForm
      key={state.type === 'editing' ? state.nodeKey : 'new'}
      initial={state.type === 'editing' ? { src: state.initialValues.src ?? '', title: state.initialValues.title ?? '', altText: state.initialValues.altText ?? '' } : null}
    />,
    document.body,
  );
}

function ImageForm({ initial }: { initial: { src: string; title: string; altText: string } | null }) {
  const { t, bytes, error: describe } = useI18n();
  const { settings } = useAppSettings();
  const saveImage = usePublisher(saveImage$);
  const closeDialog = usePublisher(closeImageDialog$);
  const formId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const altInput = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [altText, setAltText] = useState(initial?.altText ?? '');
  const [errors, setErrors] = useState<ImageInsertErrors>({});
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const maxBytes = settings.uploads.maxImageBytes;
  const size = bytes(maxBytes);
  const strings = t.imageDialog;

  useEffect(() => () => upload.current?.abort(), []);

  function close() {
    upload.current?.abort();
    closeDialog();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    const found = imageInsertErrors({ file, altText, maxBytes, editing: initial !== null });
    setErrors(found);
    setFailure('');
    if (found.file) { fileInput.current?.focus(); return; }
    if (found.altText) { altInput.current?.focus(); return; }
    const alt = altText.trim();
    if (initial) {
      saveImage({ src: initial.src, title: initial.title, altText: alt });
      return;
    }
    const controller = new AbortController();
    upload.current = controller;
    setBusy(true);
    try {
      const image = await uploadImage(file!, controller.signal);
      if (controller.signal.aborted) return;
      saveImage({ src: image.url, altText: alt, title: '' });
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && cause.code === 'file_too_large') {
        setErrors({ file: 'too_large' });
        fileInput.current?.focus();
      } else {
        setFailure(describe(cause));
      }
      setBusy(false);
    }
  }

  const fileError = errors.file === 'required'
    ? formatTranslation(t.fieldErrors.required, { field: strings.file })
    : errors.file === 'too_large' ? formatTranslation(strings.tooLarge, { size }) : undefined;
  const altError = errors.altText ? formatTranslation(t.fieldErrors.required, { field: strings.altText }) : undefined;

  return (
    <Dialog
      title={initial ? strings.editTitle : strings.insertTitle}
      description={initial ? undefined : formatTranslation(strings.description, { size })}
      onClose={close}
      initialFocusRef={initial ? altInput : fileInput}
      className="image-dialog"
      footer={(
        <>
          <button className="button button-primary" type="submit" form={formId} disabled={busy}>{initial ? strings.save : strings.insert}</button>
          <button className="button button-secondary" type="button" onClick={close}>{t.common.cancel}</button>
        </>
      )}
    >
      <form id={formId} className="stack-form" noValidate onSubmit={(event) => { void submit(event); }}>
        {!initial && (
          <TextField
            ref={fileInput}
            label={strings.file}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            required
            disabled={busy}
            error={fileError}
            onChange={(event) => { setFile(event.target.files?.[0] ?? null); setErrors((current) => ({ ...current, file: undefined })); }}
          />
        )}
        <TextField
          ref={altInput}
          label={strings.altText}
          help={strings.altHelp}
          required
          disabled={busy}
          maxLength={500}
          value={altText}
          error={altError}
          onChange={(event) => { setAltText(event.target.value); setErrors((current) => ({ ...current, altText: undefined })); }}
        />
        <div role="status" aria-live="polite">{busy && <p>{strings.uploading}</p>}</div>
        {failure && <p className="error-note" role="alert">{failure}</p>}
      </form>
    </Dialog>
  );
}
