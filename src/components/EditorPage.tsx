import { type CSSProperties, FormEvent, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './AuthContext';
import { Markdown } from './Markdown';
import { ErrorState, LoadingState } from './States';
import { TagPicker } from './TagPicker';
import { createArticle, createTag, getArticle, imageFileUrl, listTags, updateArticle } from '../lib/memberApi';
import { ApiError } from '../lib/client';
import { useAppSettings } from './AppSettingsContext';
import type { ArticleVisibility, CanonicalTag } from '../lib/api';
import {
  agtVisibilityOptions,
  assignableOptions,
  initialVisibility,
  legacyVisibilityOptions,
  parseArticleVisibility,
  visibilityClassName,
} from '../lib/visibility';
import { routeHref } from '../lib/routes';
import { parseArticleWrite, validate as validateInput } from '../lib/validation';
import { formErrors } from './Field';
import { useI18n } from './I18n';
import { ConfirmDialog, Dialog } from './Dialog';
import { CloseIcon, EyeIcon, EyeOffIcon, FilePenLineIcon, SaveIcon } from './Icons';
import { MarkdownHelpDialog } from './MarkdownHelpDialog';
import { ThumbnailField } from './ThumbnailField';
import { thumbnailId } from '../lib/thumbnails';
import { useBlocker, useNavigation } from './Navigation';

type EditorMode = 'plain' | 'rich';

const RichMarkdownEditor = lazy(() => import('./RichMarkdownEditor').then((module) => ({
  default: module.RichMarkdownEditor,
})));

interface Draft {
  title: string;
  tagIds: string[];
  content: string;
  visibility: ArticleVisibility;
  /** The thumbnail's upload ID (3.1.0), or null. */
  thumbnailImageId: string | null;
}

const emptyDraft: Draft = { title: '', tagIds: [], content: '', visibility: 'Internal', thumbnailImageId: null };

function serializeDraft(draft: Draft) {
  return JSON.stringify(draft);
}

/** The editor's field ids, for the error summary's links (#120). */
const fieldIds = { title: 'article-title', tags: 'article-tags', thumbnail: 'article-thumbnail', content: 'article-content' } as const;
type FieldName = keyof typeof fieldIds;

function MarkdownGuideIcon() {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 2h9l5 5v15H6z" />
      <path d="M14 2v6h6" />
      <path d="M9 13h6M9 17h6" />
    </svg>
  );
}

export function EditorPage({ id }: { id?: string }) {
  const isNew = !id;
  const { navigate } = useNavigation();
  const { t, error: describe } = useI18n();
  const keepEditing = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const guideButton = useRef<HTMLButtonElement>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const stickyOffsets = useStickyOffsets();
  const { user } = useAuth();
  const { settings } = useAppSettings();
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [baseline, setBaseline] = useState(serializeDraft(emptyDraft));
  const [version, setVersion] = useState<number | undefined>();
  const [mode, setMode] = useState<EditorMode>('plain');
  const [preview, setPreview] = useState(false);
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  // A thumbnail upload still running holds the saves, or the article would be saved without it.
  const [thumbnailBusy, setThumbnailBusy] = useState(false);
  const [saveConfirmationOpen, setSaveConfirmationOpen] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState('');
  // #120: a refused save focuses the error summary, so it is never missed below the fold.
  const errorSummary = useRef<HTMLDivElement>(null);
  const [summaryRequest, setSummaryRequest] = useState(0);
  const [catalogTags, setCatalogTags] = useState<CanonicalTag[]>([]);
  const [knownTags, setKnownTags] = useState<CanonicalTag[]>([]);
  const [tagsLoading, setTagsLoading] = useState(true);
  const [tagsReady, setTagsReady] = useState(false);
  const [tagsError, setTagsError] = useState('');
  const dirty = serializeDraft(draft) !== baseline;

  const rememberTags = useCallback((nextTags: CanonicalTag[]) => {
    setKnownTags((current) => {
      const byId = new Map(current.map((tag) => [tag.id, tag]));
      nextTags.forEach((tag) => byId.set(tag.id, tag));
      return [...byId.values()];
    });
  }, []);

  const refreshTagCatalog = useCallback(async (signal?: AbortSignal) => {
    setTagsLoading(true);
    setTagsReady(false);
    setTagsError('');
    try {
      const nextTags = await listTags('', signal, true);
      if (signal?.aborted) return null;
      setCatalogTags(nextTags);
      rememberTags(nextTags);
      setTagsReady(true);
      return nextTags;
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return null;
      setTagsError(describe(cause));
      return null;
    } finally {
      if (!signal?.aborted) setTagsLoading(false);
    }
  }, [describe, rememberTags]);

  useEffect(() => {
    if (!isNew || draft.title || draft.content || draft.tagIds.length || draft.thumbnailImageId || baseline !== serializeDraft(emptyDraft)) return;
    const next = {
      ...emptyDraft,
      visibility: initialVisibility(settings.articles.defaultVisibility, user?.securityLevel ?? 0),
    };
    setDraft(next);
    setBaseline(serializeDraft(next));
  }, [baseline, draft.content, draft.tagIds.length, draft.thumbnailImageId, draft.title, isNew, settings.articles.defaultVisibility, user?.securityLevel]);

  useEffect(() => {
    const controller = new AbortController();
    void refreshTagCatalog(controller.signal);
    return () => controller.abort();
  }, [refreshTagCatalog]);

  useEffect(() => {
    if (!id) return;
    const articleId = id;
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      try {
        const article = await getArticle(articleId, controller.signal, true);
        if (article.isProtected && user?.role !== 'Moderator') {
          setLoadError(t.editor.protectedOnly);
          return;
        }
        const loaded = { title: article.title, tagIds: article.tags.map((tag) => tag.id), content: article.content, visibility: article.visibility, thumbnailImageId: thumbnailId(article.thumbnail) };
        rememberTags(article.tags);
        setDraft(loaded);
        setBaseline(serializeDraft(loaded));
        setVersion(article.version);
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setLoadError(describe(cause));
      } finally { if (!controller.signal.aborted) setLoading(false); }
    }
    void load();
    return () => controller.abort();
  }, [describe, id, rememberTags, t.editor.protectedOnly, user?.role]);

  useEffect(() => {
    const listener = (event: BeforeUnloadEvent) => {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', listener);
    return () => window.removeEventListener('beforeunload', listener);
  }, [dirty]);

  const blocker = useBlocker(dirty);

  useEffect(() => {
    if (summaryRequest) errorSummary.current?.focus();
  }, [summaryRequest]);

  const summaryItems = (['title', 'tags', 'thumbnail', 'content'] as const).filter((field) => errors[field]);

  function focusField(field: FieldName) {
    const target = field === 'content' && mode === 'rich'
      ? document.querySelector<HTMLElement>('.rich-editor-content[contenteditable="true"]')
      : document.getElementById(fieldIds[field]);
    target?.focus();
  }

  const currentRevision = useMemo(() => JSON.parse(baseline) as Draft, [baseline]);
  const proposedRevision = useMemo(() => ({
    title: draft.title.trim(),
    tagIds: draft.tagIds,
    content: draft.content,
    visibility: draft.visibility,
    thumbnailImageId: draft.thumbnailImageId,
  }), [draft.content, draft.tagIds, draft.thumbnailImageId, draft.title, draft.visibility]);
  const knownTagsById = useMemo(() => new Map(knownTags.map((tag) => [tag.id, tag])), [knownTags]);
  const invalidTagIds = useMemo(() => {
    if (!tagsReady) return [];
    const available = new Set(catalogTags.map((tag) => tag.id));
    return draft.tagIds.filter((tagId) => !available.has(tagId));
  }, [catalogTags, draft.tagIds, tagsReady]);

  function tagNames(tagIds: string[]) {
    return tagIds.map((tagId) => knownTagsById.get(tagId)?.name ?? t.tagPicker.unavailableTag).join(', ');
  }

  function thumbnailCell(id: string | null) {
    return id ? <img className="thumbnail-diff" src={imageFileUrl(id)} alt={t.editor.thumbnail.label} width={160} height={90} /> : t.common.none;
  }

  function sameTagIds(left: string[], right: string[]) {
    return left.length === right.length && left.every((tagId, index) => tagId === right[index]);
  }

  function validate(verifiedTags: CanonicalTag[] | null = tagsReady ? catalogTags : null) {
    // FE-6: the server's own rules, then the checks only the browser can make against the tag catalog.
    const checked = validateInput(parseArticleWrite, { title: draft.title, content: draft.content, tagIds: draft.tagIds, visibility: draft.visibility, version });
    const shared = formErrors(checked, t).fields;
    const next: Record<string, string> = {};
    if (shared.title) next.title = shared.title;
    if (shared.content) next.content = shared.content;
    if (shared.tagIds) next.tags = shared.tagIds;
    if (!next.tags && !verifiedTags) next.tags = t.editor.tagsUnverified;
    if (!next.tags && verifiedTags) {
      const available = new Set(verifiedTags.map((tag) => tag.id));
      if (draft.tagIds.some((tagId) => !available.has(tagId))) {
        next.tags = t.editor.tagsChanged;
      }
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    setSaveError('');
    if (!validate()) { setSummaryRequest((count) => count + 1); return; }
    const verifiedTags = await refreshTagCatalog();
    if (!validate(verifiedTags)) { setSummaryRequest((count) => count + 1); return; }
    setSaveConfirmationOpen(true);
  }

  async function confirmSave() {
    setSaving(true);
    setSaveError('');
    try {
      const input = { title: draft.title.trim(), content: draft.content, tagIds: draft.tagIds, visibility: draft.visibility, thumbnailImageId: draft.thumbnailImageId, version };
      const saved = isNew
        ? await createArticle(input)
        : await updateArticle(id, input);
      const savedDraft = { title: saved.title, tagIds: saved.tags.map((tag) => tag.id), content: saved.content, visibility: saved.visibility, thumbnailImageId: thumbnailId(saved.thumbnail) };
      setBaseline(serializeDraft(savedDraft));
      navigate(routeHref({ page: 'article', id: saved.id }), { replace: true, force: true, notice: isNew ? t.editor.createdNotice : t.editor.savedNotice });
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        setSaveError(t.editor.conflict);
      } else if (cause instanceof ApiError && cause.status === 400 && (cause.fields.some((field) => field.field.startsWith('tagIds')) || /tag/i.test(cause.message))) {
        setSaveError(t.editor.tagsInvalid);
        await refreshTagCatalog();
      } else if (cause instanceof ApiError && cause.status === 400 && cause.fields.some((field) => ['title', 'content', 'thumbnailImageId'].includes(field.field))) {
        // #120: the server's field errors go on their fields, with the summary, as the browser's own check does.
        const server = formErrors(cause, t).fields;
        setErrors({
          ...(server.title ? { title: server.title } : {}),
          ...(server.content ? { content: server.content } : {}),
          ...(server.thumbnailImageId ? { thumbnail: server.thumbnailImageId } : {}),
        });
      } else {
        setSaveError(describe(cause));
      }
      setSaveConfirmationOpen(false);
      setSummaryRequest((count) => count + 1);
    } finally { setSaving(false); }
  }

  function cancel() {
    // With unsaved changes, the blocker asks first.
    navigate(isNew || !id ? '/' : routeHref({ page: 'article', id }));
  }

  if (loading) return <LoadingState message={t.editor.loading} />;
  if (loadError) return <ErrorState message={loadError} />;

  return (
    <div className="page editor-page" style={stickyOffsets.style} data-pinned={stickyOffsets.pinned || undefined}>
      <header className="editor-header">
        <div><p className="eyebrow">{t.editor.eyebrow}</p><h1>{isNew ? t.editor.createTitle : t.editor.editTitle}</h1></div>
        <span className={`save-state ${dirty ? 'dirty' : ''}`} role="status">{dirty ? t.editor.unsaved : t.editor.saved}</span>
      </header>

      {(saveError || summaryItems.length > 0) && (
        <div className="error-summary" ref={errorSummary} tabIndex={-1} aria-labelledby="error-summary-title">
          <h2 id="error-summary-title">{t.editor.errorSummary}</h2>
          {saveError && <p>{saveError}</p>}
          {summaryItems.length > 0 && (
            <ul>
              {summaryItems.map((field) => (
                <li key={field}><a href={`#${fieldIds[field]}`} onClick={(event) => { event.preventDefault(); focusField(field); }}>{errors[field]}</a></li>
              ))}
            </ul>
          )}
        </div>
      )}
      <form onSubmit={(event) => void handleSave(event)} noValidate>
        <div className="editor-fields">
          <label className="field"><span>{t.editor.title}</span><input id={fieldIds.title} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} aria-invalid={Boolean(errors.title)} aria-describedby={errors.title ? 'title-error' : undefined} /></label>
          {errors.title && <p className="field-error" id="title-error">{errors.title}</p>}
          <TagPicker
            tags={catalogTags}
            knownTags={knownTags}
            selectedIds={draft.tagIds}
            loading={tagsLoading}
            error={errors.tags || tagsError}
            inputId={fieldIds.tags}
            onChange={(tagIds) => {
              setDraft((current) => ({ ...current, tagIds }));
              setErrors((current) => ({ ...current, tags: '' }));
            }}
            onRefresh={() => void refreshTagCatalog()}
            onCreate={user?.role === 'Moderator' ? async (input) => {
              // #87: a Moderator creates a missing tag here; it stays even if the edit is cancelled.
              const tag = await createTag(input);
              setCatalogTags((current) => [...current.filter((existing) => existing.id !== tag.id), tag]);
              rememberTags([tag]);
              return tag;
            } : undefined}
          />
          <label className="field"><span>{t.editor.visibility}</span>
            <select value={draft.visibility} onChange={(event) => setDraft({ ...draft, visibility: parseArticleVisibility(event.target.value) })}>
              <optgroup label={t.visibility.agtGroup}>
                {assignableOptions(agtVisibilityOptions, user?.securityLevel ?? 0).map((option) => (
                  <option key={option.value} value={option.value}>{t.visibility[option.className]}</option>
                ))}
              </optgroup>
              <optgroup label={t.visibility.legacyGroup}>
                {assignableOptions(legacyVisibilityOptions, user?.securityLevel ?? 0).map((option) => (
                  <option key={option.value} value={option.value}>{t.visibility[option.className]}</option>
                ))}
              </optgroup>
            </select>
          </label>
          <ThumbnailField
            onBusyChange={setThumbnailBusy}
            value={draft.thumbnailImageId}
            content={draft.content}
            inputId={fieldIds.thumbnail}
            error={errors.thumbnail}
            onChange={(thumbnailImageId) => {
              setDraft((current) => ({ ...current, thumbnailImageId }));
              setErrors((current) => ({ ...current, thumbnail: '' }));
            }}
          />
        </div>

        <div ref={stickyOffsets.barRef} className="editor-toolbar" aria-label={t.editor.options}>
          <div className="segmented-control" role="group" aria-label={t.editor.mode}>
            <button type="button" className={mode === 'plain' ? 'active' : ''} aria-pressed={mode === 'plain'} onClick={() => setMode('plain')}>{t.editor.plain}</button>
            <button type="button" className={mode === 'rich' ? 'active' : ''} aria-pressed={mode === 'rich'} onClick={() => setMode('rich')}>{t.editor.rich}</button>
          </div>
          <div className="editor-toolbar-actions">
            <button ref={guideButton} className="button button-icon" type="button" onClick={() => setHelpOpen(true)} title={t.editor.guide} aria-label={t.editor.guide} aria-haspopup="dialog"><MarkdownGuideIcon /></button>
            <button className="button button-icon" type="button" onClick={cancel} title={t.editor.exit} aria-label={t.editor.exit}><CloseIcon /></button>
            <button ref={saveButton} className="button button-icon" type="submit" disabled={saving || thumbnailBusy || tagsLoading || !tagsReady || invalidTagIds.length > 0} title={t.editor.save} aria-label={t.editor.save}><SaveIcon /></button>
            <button className="button button-icon" type="button" aria-pressed={preview} onClick={() => setPreview((value) => !value)} title={preview ? t.editor.hidePreview : t.editor.showPreview} aria-label={preview ? t.editor.hidePreview : t.editor.showPreview}>
              {preview ? <EyeOffIcon /> : <EyeIcon />}
            </button>
          </div>
        </div>

        <div className={`editor-workspace ${preview ? 'with-preview' : ''}`}>
          <section aria-labelledby="editor-label" className="editor-input-panel">
            <h2 id="editor-label"><FilePenLineIcon />{mode === 'plain' ? t.editor.sourceHeading : t.editor.richHeading}</h2>
            {mode === 'plain' ? (
              <textarea id={fieldIds.content} aria-label={t.editor.source} className="markdown-textarea" value={draft.content} onChange={(event) => setDraft({ ...draft, content: event.target.value })} spellCheck aria-invalid={Boolean(errors.content)} aria-describedby={errors.content ? 'content-error' : 'content-help'} />
            ) : (
              <Suspense fallback={<LoadingState message={t.editor.loadingRich} />}>
                <RichMarkdownEditor value={draft.content} onChange={(content) => setDraft((current) => ({ ...current, content }))} />
              </Suspense>
            )}
            <p id="content-help" className="field-help">{t.editor.contentHelp}</p>
            {errors.content && <p className="field-error" id="content-error">{errors.content}</p>}
          </section>
          {preview && <section className="preview-panel" aria-labelledby="preview-label"><h2 id="preview-label">{t.editor.preview}</h2><Markdown content={draft.content || t.editor.previewEmpty} /></section>}
        </div>

      </form>

      {helpOpen && <MarkdownHelpDialog onClose={() => setHelpOpen(false)} returnFocusRef={guideButton} />}

      {saveConfirmationOpen && (
        <Dialog
          title={t.editor.reviewTitle}
          description={t.editor.reviewText}
          onClose={() => { if (!saving) setSaveConfirmationOpen(false); }}
          initialFocusRef={keepEditing}
          returnFocusRef={saveButton}
          className="save-confirm-dialog"
          footer={(
            <>
              <button className="button button-primary" type="button" disabled={saving || thumbnailBusy} onClick={() => void confirmSave()}><SaveIcon />{saving ? t.editor.saving : t.editor.confirmSave}</button>
              <button ref={keepEditing} className="button button-secondary" type="button" disabled={saving} onClick={() => setSaveConfirmationOpen(false)}>{t.editor.keepEditing}</button>
            </>
          )}
        >
          <div className="save-diff-headings" aria-hidden="true"><span>{t.editor.diffField}</span><span>{t.editor.diffCurrent}</span><span>{t.editor.diffNew}</span></div>
          <dl className="revision-comparison-metadata save-diff-metadata">
            <div className={currentRevision.title === proposedRevision.title ? '' : 'changed'}><dt>{t.fields.title}</dt><dd>{currentRevision.title || t.common.notSet}</dd><dd>{proposedRevision.title || t.common.notSet}</dd></div>
            <div className={sameTagIds(currentRevision.tagIds, proposedRevision.tagIds) ? '' : 'changed'}><dt>{t.fields.tagIds}</dt><dd>{tagNames(currentRevision.tagIds) || t.common.none}</dd><dd>{tagNames(proposedRevision.tagIds) || t.common.none}</dd></div>
            <div className={currentRevision.thumbnailImageId === proposedRevision.thumbnailImageId ? '' : 'changed'}><dt>{t.fields.thumbnailImageId}</dt><dd>{thumbnailCell(currentRevision.thumbnailImageId)}</dd><dd>{thumbnailCell(proposedRevision.thumbnailImageId)}</dd></div>
            <div className={currentRevision.visibility === proposedRevision.visibility ? '' : 'changed'}><dt>{t.fields.visibility}</dt><dd>{t.visibility[visibilityClassName(currentRevision.visibility)]}</dd><dd>{t.visibility[visibilityClassName(proposedRevision.visibility)]}</dd></div>
          </dl>
          <div className={`revision-content-grid save-diff-content ${currentRevision.content === proposedRevision.content ? '' : 'changed'}`}>
            <section aria-labelledby="current-content-title"><h3 id="current-content-title">{t.editor.currentContent}</h3><pre>{currentRevision.content || t.editor.noContent}</pre></section>
            <section aria-labelledby="new-content-title"><h3 id="new-content-title">{t.editor.newContent}</h3><pre>{proposedRevision.content || t.editor.noContent}</pre></section>
          </div>
        </Dialog>
      )}

      {blocker.state === 'blocked' && (
        <ConfirmDialog
          title={t.editor.discardTitle}
          description={t.editor.discardText}
          confirmLabel={t.editor.discardConfirm}
          cancelLabel={t.editor.keepEditing}
          danger
          onConfirm={() => blocker.proceed()}
          onCancel={() => blocker.reset()}
        />
      )}
    </div>
  );
}

/** The most of the window the site header and the Save/Cancel bar may take while pinned (#80). */
const PINNED_SHARE = 0.35;

/**
 * #80: the Save/Cancel bar sticks below the sticky site header, and the visual editor's own toolbar below that bar
 * (`styles.css`, `[data-pinned]`). Both wrap at narrow widths and larger text sizes, so their heights are measured,
 * not assumed; and they are pinned only while they leave most of the window to the text. The bar is measured through
 * a callback ref, because it appears only after an existing article has loaded.
 */
function useStickyOffsets() {
  const [offsets, setOffsets] = useState({ header: 0, bar: 0, window: 0 });
  const [bar, barRef] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const header = document.querySelector<HTMLElement>('.site-header');
    if (!bar) return undefined;
    // On short screens the header scrolls away (styles.css), so it takes no room above the pinned bars.
    const stuck = () => !!header && getComputedStyle(header).position === 'sticky';
    const measure = () => setOffsets({ header: stuck() ? header!.offsetHeight : 0, bar: bar.offsetHeight, window: window.innerHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    if (header) observer.observe(header);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [bar]);
  return {
    barRef,
    pinned: offsets.window > 0 && offsets.header + offsets.bar <= offsets.window * PINNED_SHARE,
    style: { '--site-header-height': `${offsets.header}px`, '--editor-bar-height': `${offsets.bar}px` } as CSSProperties,
  };
}
