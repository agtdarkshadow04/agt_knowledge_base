import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './AuthContext';
import { ArticleFeedback } from './ArticleFeedback';
import { extractHeadings, Markdown } from './Markdown';
import { ARTICLE_TOP_ID } from '../lib/markdown';
import { ErrorState, LoadingState } from './States';
import { ConfirmDialog } from './Dialog';
import { ShareDialog } from './ShareDialog';
import { Link, useNavigation } from './Navigation';
import { TagChip } from './TagChip';
import { VisibilityChip } from './VisibilityChip';
import { deleteArticle, getArticle, setArticlePinned, setArticleProtection, setArticleVerified } from '../lib/memberApi';
import type { Article } from '../lib/api';
import { contentsOpen, preferencesChangedEvent, readPreferences, writePreference, type ContentsSidebarState } from '../lib/preferences';
import { useMediaQuery } from './useMediaQuery';
import { routeHref } from '../lib/routes';
import { formatTranslation } from '../translations';
import { useI18n } from './I18n';
import { ArrowUpIcon, BadgeCheckIcon, CheckIcon, ChevronDownIcon, ClockIcon, DownloadIcon, EditIcon, FileTextIcon, HistoryIcon, LockKeyholeIcon, PinIcon, ShareIcon, TrashIcon, UserRoundIcon } from './Icons';

function downloadFilename(title: string, extension: 'md' | 'pdf') {
  const basename = title
    .trim()
    .replace(/[<>:"/\\|?*]/g, '')
    .replace(/\p{Cc}/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/, '')
    .slice(0, 100) || 'article';
  return `${basename}.${extension}`;
}

/** The class of the word spans `keepLinesWhole()` adds; html2pdf never breaks a page inside one. */
const PDF_WORD = 'pdf-word';

/**
 * html2pdf draws the article as one tall image and cuts it into pages, which
 * would cut through a line of text wherever a page ends. Each word becomes a
 * span that html2pdf may not break inside (its `pagebreak.avoid`), so where a
 * line would cross a page, it pushes that line to the top of the next page.
 */
function keepLinesWhole(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    if (!text.data.trim()) continue;
    const words = document.createDocumentFragment();
    for (const part of text.data.split(/(\s+)/)) {
      if (!part) continue;
      if (!part.trim()) {
        words.append(part);
        continue;
      }
      const word = document.createElement('span');
      word.className = PDF_WORD;
      word.textContent = part;
      words.append(word);
    }
    text.replaceWith(words);
  }
}

/** The PDF's A4 page and margin, in millimetres, and the scale html2canvas draws it at. */
const PDF_PAGE = { width: 210, height: 297, margin: 12, scale: 2 };

/**
 * The page size html2pdf works with. It cuts the drawn article into pages
 * `floor(canvas width × inner height / inner width)` canvas pixels tall, the
 * canvas being `ceil(inner width in CSS px) × scale` wide (html2canvas), but
 * its `pagebreak` rules assume pages `floor(inner height in CSS px)` tall:
 * 1031 instead of 1031.5 px for A4, so from page to page the lines it moves
 * clear of a break drift above the real one, until one is cut (#115). Giving
 * it the height it cuts at keeps the two in step.
 */
function pdfPageSize() {
  const cssPxPerMm = 96 / 25.4;
  const inner = { width: PDF_PAGE.width - 2 * PDF_PAGE.margin, height: PDF_PAGE.height - 2 * PDF_PAGE.margin };
  const ratio = inner.height / inner.width;
  const canvasWidth = Math.floor(Math.ceil(inner.width * cssPxPerMm) * PDF_PAGE.scale);
  return {
    width: PDF_PAGE.width,
    height: PDF_PAGE.height,
    unit: 'mm',
    k: 72 / 25.4,
    orientation: 'p',
    inner: {
      ...inner,
      ratio,
      px: { width: Math.floor(inner.width * cssPxPerMm), height: Math.floor(canvasWidth * ratio) / PDF_PAGE.scale },
    },
  };
}

export function ArticlePage({ id }: { id: string }) {
  const { navigate, takeNotice } = useNavigation();
  const { user } = useAuth();
  const { t, dateTime, error: describe } = useI18n();
  const viewerId = user?.id;
  const articleBodyRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  // #85: the link's fragment scrolls to the title; focus follows, so keyboard and screen reader users land there too.
  const focusTitle = () => titleRef.current?.focus({ preventScroll: true });
  const [article, setArticle] = useState<Article | null>(null);
  const [loading, setLoading] = useState(true);
  const [allowDownloads, setAllowDownloads] = useState(() => readPreferences().allowDownloads);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [notice, setNotice] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try { setArticle(await getArticle(id, undefined, Boolean(viewerId))); }
    catch (cause) { setError(describe(cause)); }
    finally { setLoading(false); }
  }, [describe, id, viewerId]);

  useEffect(() => { void load(); }, [load]);
  // #120: the editor's "saved" notice, set once the article and its status region are shown, so it is announced.
  const arrivalNotice = useRef('');
  useEffect(() => {
    const taken = takeNotice();
    if (taken) arrivalNotice.current = taken;
  }, [takeNotice]);
  useEffect(() => {
    if (!article || !arrivalNotice.current) return;
    setNotice(arrivalNotice.current);
    arrivalNotice.current = '';
  }, [article]);
  useEffect(() => {
    const syncAllowDownloads = () => setAllowDownloads(readPreferences().allowDownloads);
    window.addEventListener(preferencesChangedEvent, syncAllowDownloads);
    window.addEventListener('storage', syncAllowDownloads);
    return () => {
      window.removeEventListener(preferencesChangedEvent, syncAllowDownloads);
      window.removeEventListener('storage', syncAllowDownloads);
    };
  }, []);
  const headings = useMemo(() => extractHeadings(article?.content ?? ''), [article?.content]);
  const isModerator = user?.role === 'Moderator';
  const canEdit = Boolean(user && article && (isModerator || !article.isProtected));

  function downloadMarkdown() {
    if (!article || !user) return;
    const url = URL.createObjectURL(new Blob([article.content], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = downloadFilename(article.title, 'md');
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function downloadPdf() {
    if (!article || !articleBodyRef.current || !user) return;
    setPdfBusy(true);
    setError('');
    const pdfSource = document.createElement('section');
    pdfSource.className = 'pdf-export';
    pdfSource.setAttribute('aria-hidden', 'true');
    const title = document.createElement('h1');
    title.className = 'pdf-export-title';
    title.textContent = article.title;
    const articleBody = articleBodyRef.current.cloneNode(true) as HTMLElement;
    articleBody.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
    pdfSource.append(title, articleBody);
    keepLinesWhole(pdfSource);
    // html2pdf.js supports `pagebreak` (its src/plugin/pagebreaks.js) and `pageSize`, but its type.d.ts leaves them out.
    const pageBreaks: object = { pagebreak: { mode: ['css', 'legacy'], avoid: `.${PDF_WORD}` }, pageSize: pdfPageSize() };

    try {
      const { default: html2pdf } = await import('html2pdf.js');
      await html2pdf()
        .set({
          margin: [PDF_PAGE.margin, PDF_PAGE.margin],
          filename: downloadFilename(article.title, 'pdf'),
          image: { type: 'jpeg', quality: 0.98 },
          html2canvas: {
            backgroundColor: '#ffffff',
            scale: PDF_PAGE.scale,
            useCORS: true,
            onclone: (clonedDocument: Document) => {
              // The PDF always uses the default text size, whatever the reader's font scale (A11Y-6).
              clonedDocument.documentElement.dataset.fontScale = '1';
            },
          },
          jsPDF: { format: 'a4', orientation: 'portrait', unit: 'mm' },
        })
        .set(pageBreaks)
        .from(pdfSource)
        .save();
    } catch (cause) {
      setError(cause instanceof Error && !('code' in cause) ? t.article.pdfFailed : describe(cause));
    } finally {
      setPdfBusy(false);
    }
  }

  async function toggleProtection() {
    if (!article || !isModerator) return;
    setActionBusy(true);
    setError('');
    setNotice('');
    try {
      setArticle(await setArticleProtection(article.id, !article.isProtected, article.version));
      setNotice(article.isProtected ? t.article.unprotectedNotice : t.article.protectedNotice);
    } catch (cause) { setError(describe(cause)); }
    finally { setActionBusy(false); }
  }

  async function togglePinned() {
    if (!article || !isModerator) return;
    setActionBusy(true);
    setError('');
    setNotice('');
    try {
      setArticle(await setArticlePinned(article.id, !article.isPinned, article.version));
      setNotice(article.isPinned ? t.article.unpinned : t.article.pinned);
    } catch (cause) { setError(describe(cause)); }
    finally { setActionBusy(false); }
  }

  async function toggleVerified() {
    if (!article || !isModerator) return;
    setActionBusy(true);
    setError('');
    setNotice('');
    try {
      setArticle(await setArticleVerified(article.id, !article.isVerified, article.version));
      setNotice(article.isVerified ? t.article.unverifiedNotice : t.article.verifiedNotice);
    } catch (cause) { setError(describe(cause)); }
    finally { setActionBusy(false); }
  }

  async function removeArticle() {
    if (!article || !isModerator) return;
    setActionBusy(true);
    try {
      await deleteArticle(article.id, article.version);
      navigate('/');
    } catch (cause) {
      setError(describe(cause));
      setActionBusy(false);
      setConfirmDelete(false);
    }
  }

  // 48rem is where the Contents box stacks above the article (styles.css).
  const stacked = useMediaQuery('(max-width: 48rem)');
  const short = useMediaQuery('(max-height: 500px)');
  const [stackedOpen, setStackedOpen] = useState(false);
  const [sidebar, setSidebar] = useState<ContentsSidebarState>(() => readPreferences().contentsSidebar);
  const tocOpen = contentsOpen({ stacked, short }, stackedOpen, sidebar);
  function toggleContents() {
    if (stacked) {
      setStackedOpen(!tocOpen);
      return;
    }
    const next = tocOpen ? 'closed' : 'open';
    setSidebar(next);
    writePreference('contentsSidebar', next);
  }

  if (loading) return <LoadingState message={t.article.loading} />;
  if (!article) return <ErrorState message={error || t.article.notFound} onRetry={() => void load()} />;

  return (
    <div className="page article-page">
      <nav className="breadcrumbs" aria-label={t.common.breadcrumb}><Link to="/">{t.common.knowledgeBase}</Link><span>/</span><span aria-current="page">{article.title}</span></nav>
      {error && <p className="error-note" role="alert">{error}</p>}
      <div role="status" aria-live="polite">{notice && <p className="success-note">{notice}</p>}</div>
      <header className="article-header">
        <div className="article-title-row">
          <div>
            <p className="eyebrow">{formatTranslation(t.article.eyebrow, { version: article.version })}</p>
            <h1 id={ARTICLE_TOP_ID} ref={titleRef} tabIndex={-1}>{article.title}</h1>
          </div>
        </div>
        {/* 3.1.0: the status chips and the tags share one row under the title. */}
        <div className="article-meta-row">
          <div className="article-status">
            <VisibilityChip visibility={article.visibility} />
            {article.isVerified && <span className="status-chip verified"><BadgeCheckIcon />{t.status.verified}</span>}
            {article.isPinned && <span className="status-chip pinned"><PinIcon />{t.status.pinned}</span>}
            {article.isProtected && <span className="status-chip protected"><LockKeyholeIcon />{t.status.protected}</span>}
          </div>
          {article.tags.length > 0 && <div className="tag-list">{article.tags.map((tag) => <TagChip key={tag.id} tag={tag} />)}</div>}
        </div>
        {/* 3.1.0: one muted line instead of four columns; the separator before each time is CSS. */}
        <dl className="audit-line">
          <div><dt><UserRoundIcon />{t.article.createdBy}</dt><dd>{article.createdByName}<time dateTime={article.createdAt}>{dateTime(article.createdAt)}</time></dd></div>
          <div><dt><ClockIcon />{t.article.modifiedBy}</dt><dd>{article.modifiedByName}<time dateTime={article.modifiedAt}>{dateTime(article.modifiedAt)}</time></dd></div>
        </dl>
        <div className="article-actions">
          {/* Labelled groups, every action a visible button (3.1.0): the article's, its downloads, and moderation. */}
          <div className="action-group" role="group" aria-labelledby="actions-article">
            <p className="eyebrow" id="actions-article">{t.article.actionsArticle}</p>
            <div className="action-buttons">
              {/* #78: for visitors too; a public article's link is worth sharing. */}
              <button className="button button-secondary" type="button" aria-haspopup="dialog" aria-expanded={sharing} onClick={() => setSharing(true)}><ShareIcon />{t.article.share}</button>
              {user && <Link className="button button-secondary" to={routeHref({ page: 'history', id: article.id })}><HistoryIcon />{t.article.history}</Link>}
              {user && canEdit && <Link className="button button-primary" to={routeHref({ page: 'edit', id: article.id })}><EditIcon />{t.article.edit}</Link>}
            </div>
          </div>
          {user && allowDownloads && (
            <div className="action-group" role="group" aria-labelledby="actions-download">
              <p className="eyebrow" id="actions-download">{t.article.actionsDownload}</p>
              <div className="action-buttons">
                <button className="button button-secondary" type="button" onClick={downloadMarkdown}><DownloadIcon />{t.article.markdown}</button>
                <button className="button button-secondary" type="button" disabled={pdfBusy} onClick={() => void downloadPdf()}>
                  <FileTextIcon />{pdfBusy ? t.article.creatingPdf : t.article.pdf}
                </button>
              </div>
            </div>
          )}
          {user && isModerator && (
            <div className="action-group" role="group" aria-labelledby="actions-moderation">
              <p className="eyebrow" id="actions-moderation">{t.article.actionsModeration}</p>
              <div className="action-buttons">
                {/* Toggles with a fixed label: aria-pressed says the state, and the pressed style adds a check mark. */}
                <button className="button button-secondary toggle-button" type="button" aria-pressed={article.isPinned} disabled={actionBusy} onClick={() => void togglePinned()}><PinIcon />{t.status.pinned}{article.isPinned && <CheckIcon className="toggle-check" />}</button>
                <button className="button button-secondary toggle-button" type="button" aria-pressed={article.isVerified} disabled={actionBusy} onClick={() => void toggleVerified()}><BadgeCheckIcon />{t.status.verified}{article.isVerified && <CheckIcon className="toggle-check" />}</button>
                <button className="button button-secondary toggle-button" type="button" aria-pressed={article.isProtected} disabled={actionBusy} onClick={() => void toggleProtection()}><LockKeyholeIcon />{t.status.protected}{article.isProtected && <CheckIcon className="toggle-check" />}</button>
                <button className="button button-danger action-delete" type="button" disabled={actionBusy} aria-haspopup="dialog" aria-expanded={confirmDelete} onClick={() => setConfirmDelete(true)}><TrashIcon />{t.article.delete}</button>
              </div>
            </div>
          )}
        </div>
      </header>

      <div className={`article-layout ${headings.length ? '' : 'without-toc'} ${headings.length && !tocOpen && !stacked ? 'toc-collapsed' : ''}`}>
        {headings.length > 0 && (
          <aside className={`toc ${tocOpen ? '' : 'collapsed'}`} aria-labelledby="toc-title">
            {/* 3.1.0: one toggle in every layout; focus stays on it. The sidebar choice is remembered (FE-3). */}
            <h2 id="toc-title">
              <button className="toc-toggle" type="button" aria-expanded={tocOpen} aria-controls="toc-list" onClick={toggleContents}>
                <ChevronDownIcon className="toc-chevron" />{t.article.contents}
              </button>
            </h2>
            <ol id="toc-list" hidden={!tocOpen}>
              <li className="toc-top"><a href={`#${ARTICLE_TOP_ID}`} onClick={focusTitle}><ArrowUpIcon />{t.article.top}</a></li>
              {headings.map((heading) => <li className={`depth-${heading.depth}`} key={heading.id}><a href={`#${heading.id}`}>{heading.text}</a></li>)}
            </ol>
          </aside>
        )}
        <div className="article-main">
          <article className="article-body" ref={articleBodyRef}><Markdown content={article.content} /></article>
          {/* Outside the article body, so it is never part of the PDF. */}
          <div className="article-end">
            {/* #88: members answer "Was this helpful?" here; the counts are only on the Moderators' Feedback page. */}
            {user && <ArticleFeedback articleId={article.id} />}
            <p className="back-to-top"><a href={`#${ARTICLE_TOP_ID}`} onClick={focusTitle}><ArrowUpIcon />{t.article.backToTop}</a></p>
          </div>
        </div>
      </div>
      {sharing && <ShareDialog id={article.id} title={article.title} onClose={() => setSharing(false)} />}
      {confirmDelete && (
        <ConfirmDialog
          title={t.article.deleteTitle}
          description={formatTranslation(t.article.deleteText, { title: article.title })}
          confirmLabel={actionBusy ? t.common.deleting : t.article.deleteConfirm}
          danger
          busy={actionBusy}
          onConfirm={() => void removeArticle()}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
}
