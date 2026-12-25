import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { MemberImage, MemberImageList } from '../lib/api';
import { deleteMyImage, imageFileUrl, listMyImages } from '../lib/memberApi';
import { formatTranslation } from '../translations';
import { useAppSettings } from './AppSettingsContext';
import { ConfirmDialog } from './Dialog';
import { useI18n } from './I18n';
import { ImageIcon } from './Icons';
import { Link } from './Navigation';

/** UPL-3: an unused upload is deleted 24 hours after it became unused. */
const expiryMs = 24 * 3_600_000;

/** The image type's short name, from its detected type (PNG, JPEG, WEBP, GIF). */
const typeName = (image: MemberImage) => image.mimeType.slice('image/'.length).toUpperCase();

/**
 * My images (spec UPL-5, MEM-8): the member's own uploads with the articles
 * they may read that use them, the Unused only filter, and Delete with a
 * confirmation (A11Y-2). The server decides what may be deleted; the page only
 * explains it. Closed while the Admin has `uploads.membersManage` off.
 */
export function MyImagesPage() {
  const { t, bytes, dateTime, error: describe } = useI18n();
  const { settings } = useAppSettings();
  const open = settings.uploads.membersManage;
  const titleId = useId();
  const [images, setImages] = useState<MemberImageList | null>(null);
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<MemberImage | null>(null);
  /** The list's first load failed: the alert says why, and nothing claims to be loading. */
  const [loadFailed, setLoadFailed] = useState(false);
  const listHeading = useRef<HTMLHeadingElement>(null);
  /** Set by a successful delete, whose button the reload removed: focus goes to the list heading (A11Y-2). */
  const focusListAfterDelete = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setImages(await listMyImages({ unused: unusedOnly }, signal));
  }, [unusedOnly]);

  useEffect(() => {
    if (!open) return undefined;
    const controller = new AbortController();
    // A new filter starts afresh: no earlier error, and not the previous filter's list.
    setError('');
    setImages(null);
    setLoadFailed(false);
    load(controller.signal).catch((cause) => {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setError(describe(cause));
      setLoadFailed(true);
    });
    return () => controller.abort();
  }, [describe, load, open]);

  async function loadMore() {
    const started = images;
    if (!started?.nextCursor) return;
    setLoadingMore(true);
    setError('');
    try {
      const next = await listMyImages({ unused: unusedOnly, cursor: started.nextCursor });
      // A reload (the filter or a delete) replaced the list meanwhile: this page belongs to the old one.
      setImages((current) => (current === started ? { ...next, items: [...started.items, ...next.items] } : current));
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setLoadingMore(false);
    }
  }

  async function remove(image: MemberImage) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await deleteMyImage(image.id);
      setNotice(t.myImages.deleted);
      focusListAfterDelete.current = true;
      await load();
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setBusy(false);
      setPendingDelete(null);
    }
  }

  // After the dialog has closed (and found its opener gone), focus the list heading, not <body>.
  useEffect(() => {
    if (pendingDelete || !focusListAfterDelete.current) return;
    focusListAfterDelete.current = false;
    listHeading.current?.focus();
  }, [pendingDelete]);

  return (
    <div className="page my-images-page">
      <section className="my-images-panel" aria-labelledby={titleId}>
        <header className="settings-header">
          <div>
            <p className="eyebrow">{t.myImages.eyebrow}</p>
            <h1 id={titleId}>{t.myImages.title}</h1>
          </div>
        </header>
        {error && <p className="error-note" role="alert">{error}</p>}
        <div role="status" aria-live="polite">{notice && <p className="success-note">{notice}</p>}</div>
        {!open ? <p className="settings-section field-help">{t.myImages.closed}</p> : (
          <section className="settings-section" aria-labelledby={`${titleId}-list`}>
            <div className="my-images-heading">
              <h2 id={`${titleId}-list`} ref={listHeading} tabIndex={-1}><ImageIcon /> {t.myImages.listTitle}</h2>
              <label className="auth-method"><input type="checkbox" checked={unusedOnly} onChange={(event) => setUnusedOnly(event.target.checked)} /><span>{t.myImages.unusedOnly}</span></label>
            </div>
            <p className="field-help">{t.myImages.help}</p>
            {!images ? (!loadFailed && <p className="field-help" role="status">{t.myImages.loading}</p>)
              : images.items.length === 0 ? <p className="field-help">{unusedOnly ? t.myImages.emptyUnused : t.myImages.empty}</p>
                : (
                  <ul className="my-images-list">
                    {images.items.map((image) => {
                      const uploaded = dateTime(image.createdAt);
                      const details = `${titleId}-${image.id}`;
                      return (
                        <li key={image.id} className="my-images-item">
                          <img
                            className="my-images-preview"
                            src={imageFileUrl(image.id)}
                            loading="lazy"
                            alt={formatTranslation(t.myImages.alt, { type: typeName(image), size: bytes(image.sizeBytes), time: uploaded })}
                          />
                          <div className="my-images-details" id={details}>
                            <p><strong>{typeName(image)}</strong> · {bytes(image.sizeBytes)} · {formatTranslation(t.myImages.uploadedAt, { time: uploaded })}</p>
                            {image.unusedSince
                              ? <p><strong>{t.myImages.unused}</strong> {formatTranslation(t.myImages.expires, { time: dateTime(new Date(new Date(image.unusedSince).getTime() + expiryMs)) })}</p>
                              : image.uses.length === 0 ? <p>{t.myImages.usedHidden}</p>
                                : (
                                  <div>
                                    <p>{t.myImages.usedIn}</p>
                                    <ul className="my-images-uses">
                                      {image.uses.map((use) => <li key={use.targetId}><Link to={use.url}>{use.title}</Link></li>)}
                                    </ul>
                                  </div>
                                )}
                          </div>
                          <div className="my-images-actions">
                            <button className="button button-danger" type="button" aria-describedby={details} disabled={busy} onClick={() => setPendingDelete(image)}>{t.myImages.delete}</button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
            {images?.nextCursor && (
              <nav className="pagination" aria-label={t.myImages.more}>
                <button className="button button-secondary" type="button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? t.common.loading : t.myImages.loadMore}</button>
              </nav>
            )}
          </section>
        )}
      </section>
      {pendingDelete && (
        <ConfirmDialog
          title={t.myImages.deleteTitle}
          description={pendingDelete.inUse ? t.myImages.deleteUsed : t.myImages.deleteUnused}
          confirmLabel={busy ? t.common.deleting : t.myImages.deleteConfirm}
          danger
          busy={busy}
          onConfirm={() => void remove(pendingDelete)}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </div>
  );
}
