import { useRef, useState } from 'react';
import { Dialog } from './Dialog';
import { TextField } from './Field';
import { useI18n } from './I18n';
import { CopyIcon, ShareIcon } from './Icons';
import { articleLink } from '../lib/routes';

/**
 * Share (#78): the article's permanent link in a read-only field, Copy link, and the system's share sheet where the
 * browser has one. The clipboard needs a secure context, so where copying fails the link is selected for the reader
 * to copy themselves.
 */
export function ShareDialog({ id, title, onClose }: { id: string; title: string; onClose(): void }) {
  const { t } = useI18n();
  const link = articleLink(window.location.origin, id);
  const field = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<'' | 'copied' | 'failed'>('');
  const canShare = typeof navigator.share === 'function';

  async function copy() {
    try {
      if (!navigator.clipboard) throw new Error('No clipboard');
      await navigator.clipboard.writeText(link);
      setStatus('copied');
    } catch {
      setStatus('failed');
      field.current?.focus();
      field.current?.select();
    }
  }

  async function share() {
    try { await navigator.share({ title, url: link }); }
    catch { /* Cancelled, or not allowed: the link stays here to copy. */ }
  }

  return (
    <Dialog
      title={t.article.shareTitle}
      description={t.article.shareText}
      onClose={onClose}
      initialFocusRef={field}
      className="share-dialog"
      footer={(
        <>
          <button className="button button-primary" type="button" onClick={() => void copy()}><CopyIcon />{t.article.copyLink}</button>
          {canShare && <button className="button button-secondary" type="button" onClick={() => void share()}><ShareIcon />{t.article.shareWith}</button>}
        </>
      )}
    >
      <TextField ref={field} label={t.article.shareLink} value={link} readOnly onFocus={(event) => event.currentTarget.select()} />
      <div role="status" aria-live="polite">
        {status === 'copied' && <p className="success-note">{t.article.linkCopied}</p>}
        {status === 'failed' && <p className="error-note">{t.article.copyFailed}</p>}
      </div>
    </Dialog>
  );
}
