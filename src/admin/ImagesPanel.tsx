import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog } from '../components/Dialog';
import { LoadingState } from '../components/States';
import { formatTranslation } from '../translations';
import { useAdminI18n } from './context';
import { adminImageFileUrl, cleanUpImages, deleteImage, getImageSummary, listImages } from './api';
import type { AdminImage, AdminImageList, AdminImageSummary } from './types';

/** UPL-3: an unused upload is deleted 24 hours after it became unused. */
const expiryMs = 24 * 3_600_000;

/** The image type's short name, from its detected type (PNG, JPEG, WEBP, GIF). */
const typeName = (image: AdminImage) => image.mimeType.slice('image/'.length).toUpperCase();

/**
 * The Images tab (spec UPL-4): the summary, every upload with its uploader and
 * uses, the Unused only filter, Delete and Remove unused images, each asking
 * first (A11Y-2). Previews come from the admin file route; the browser scales
 * them (STACK-1).
 */
export function ImagesPanel() {
  const { t, a, number, bytes, dateTime, error: describe } = useAdminI18n();
  const [summary, setSummary] = useState<AdminImageSummary | null>(null);
  const [images, setImages] = useState<AdminImageList | null>(null);
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<AdminImage | null>(null);
  const [confirmCleanUp, setConfirmCleanUp] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    const [nextSummary, nextImages] = await Promise.all([getImageSummary(signal), listImages({ unused: unusedOnly, limit: 50 }, signal)]);
    setSummary(nextSummary);
    setImages(nextImages);
  }, [unusedOnly]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch((cause) => {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setError(describe(cause));
    });
    return () => controller.abort();
  }, [describe, load]);

  async function loadMore() {
    const started = images;
    if (!started?.nextCursor) return;
    setLoadingMore(true);
    try {
      const next = await listImages({ unused: unusedOnly, limit: 50, cursor: started.nextCursor });
      // A reload (the filter, a delete, the clean-up) replaced the list meanwhile: this page belongs to the old one.
      setImages((current) => (current === started ? { ...next, items: [...started.items, ...next.items] } : current));
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setLoadingMore(false);
    }
  }

  async function remove(image: AdminImage) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await deleteImage(image.id);
      setNotice(a.images.deleted);
      await load();
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setBusy(false);
      setPendingDelete(null);
    }
  }

  async function cleanUp() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await cleanUpImages();
      setNotice(formatTranslation(a.images.cleanedUp, { count: number(result.deleted), size: bytes(result.bytes) }));
      await load();
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setBusy(false);
      setConfirmCleanUp(false);
    }
  }

  function uploaderText(image: AdminImage) {
    switch (image.uploader.type) {
      case 'member': return formatTranslation(a.images.byMember, { name: image.uploader.username ?? image.uploader.id ?? '' });
      case 'deleted_member': return a.images.byDeletedMember;
      case 'admin': return a.images.byAdmin;
      case 'anonymous': return a.images.byVisitor;
    }
  }

  if (!summary || !images) return error ? <p className="error-note" role="alert">{error}</p> : <LoadingState message={a.images.loading} />;

  return (
    <div className="admin-data-sections">
      {error && <p className="error-note" role="alert">{error}</p>}
      <div role="status" aria-live="polite">{notice && <p className="success-note">{notice}</p>}</div>
      <section className="admin-panel" aria-labelledby="images-summary-title">
        <h2 id="images-summary-title">{a.images.summaryTitle}</h2>
        <dl className="stats-grid">
          <div><dt>{a.images.count}</dt><dd>{number(summary.count)}</dd></div>
          <div><dt>{a.images.totalBytes}</dt><dd>{bytes(summary.totalBytes)}</dd></div>
          <div><dt>{a.images.unusedCount}</dt><dd>{number(summary.unusedCount)}</dd></div>
          <div><dt>{a.images.unusedBytes}</dt><dd>{bytes(summary.unusedBytes)}</dd></div>
        </dl>
        <p className="field-help">{a.images.expiryHelp}</p>
        <div className="admin-image-actions">
          <button className="button button-danger" type="button" disabled={busy || summary.unusedCount === 0} onClick={() => setConfirmCleanUp(true)}>{a.images.cleanUp}</button>
        </div>
      </section>
      <section className="admin-panel" aria-labelledby="images-list-title">
        <div className="admin-panel-heading">
          <h2 id="images-list-title">{a.images.listTitle}</h2>
          <label className="check-field"><input type="checkbox" checked={unusedOnly} onChange={(event) => { setUnusedOnly(event.target.checked); }} /> {a.images.unusedOnly}</label>
        </div>
        {images.items.length === 0
          ? <p className="field-help">{unusedOnly ? a.images.emptyUnused : a.images.empty}</p>
          : (
            <ul className="admin-image-list">
              {images.items.map((image) => {
                const uploaded = dateTime(image.createdAt);
                const details = `admin-image-${image.id}`;
                return (
                  <li key={image.id} className="admin-image-item">
                    <img
                      className="admin-image-preview"
                      src={adminImageFileUrl(image.id)}
                      loading="lazy"
                      alt={formatTranslation(a.images.alt, { type: typeName(image), size: bytes(image.sizeBytes), time: uploaded })}
                    />
                    <div className="admin-image-details" id={details}>
                      <p><strong>{typeName(image)}</strong> · {bytes(image.sizeBytes)} · {formatTranslation(a.images.uploadedAt, { time: uploaded })}</p>
                      <p>{uploaderText(image)}</p>
                      {image.unusedSince
                        ? <p><strong>{a.images.unused}</strong> {formatTranslation(a.images.expires, { time: dateTime(new Date(new Date(image.unusedSince).getTime() + expiryMs)) })}</p>
                        : (
                          <div>
                            <p>{formatTranslation(a.images.usedIn, { count: number(image.useCount) })}</p>
                            <ul className="admin-image-uses">
                              {image.uses.map((use) => <li key={`${use.targetType}-${use.targetId}`}><a href={use.url}>{use.title}</a></li>)}
                            </ul>
                            {image.useCount > image.uses.length && <p className="field-help">{formatTranslation(a.images.moreUses, { count: number(image.useCount - image.uses.length) })}</p>}
                          </div>
                        )}
                    </div>
                    <div className="admin-image-actions">
                      <button className="button button-danger" type="button" aria-describedby={details} disabled={busy} onClick={() => setPendingDelete(image)}>{a.images.delete}</button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        {images.nextCursor && <nav className="pagination" aria-label={a.images.more}><button className="button button-secondary" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? t.common.loading : a.images.loadMore}</button></nav>}
      </section>
      {pendingDelete && (
        <ConfirmDialog
          title={a.images.deleteTitle}
          description={pendingDelete.useCount
            ? formatTranslation(a.images.deleteUsed, { count: number(pendingDelete.useCount) })
            : a.images.deleteUnused}
          confirmLabel={busy ? t.common.deleting : a.images.deleteConfirm}
          danger
          busy={busy}
          onConfirm={() => void remove(pendingDelete)}
          onCancel={() => setPendingDelete(null)}
        >
          <p className="field-help">{a.images.deleteBackups}</p>
        </ConfirmDialog>
      )}
      {confirmCleanUp && (
        <ConfirmDialog
          title={a.images.cleanUpTitle}
          description={formatTranslation(a.images.cleanUpText, { count: number(summary.unusedCount), size: bytes(summary.unusedBytes) })}
          confirmLabel={busy ? t.common.deleting : a.images.cleanUpConfirm}
          danger
          busy={busy}
          onConfirm={() => void cleanUp()}
          onCancel={() => setConfirmCleanUp(false)}
        />
      )}
    </div>
  );
}
