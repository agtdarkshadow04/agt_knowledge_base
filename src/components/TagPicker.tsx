import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { CanonicalTag } from '../lib/api';
import { stringToPastelHex } from '../lib/tags';
import { parseTagWrite, validate } from '../lib/validation';
import { formatTranslation } from '../translations';
import { formErrors } from './Field';
import { useI18n } from './I18n';
import { TagChip } from './TagChip';

const selectionLimit = 12;
const resultBatchSize = 10;

interface TagPickerProps {
  tags: CanonicalTag[];
  knownTags?: CanonicalTag[];
  selectedIds: string[];
  onChange(selectedIds: string[]): void;
  disabled?: boolean;
  loading?: boolean;
  error?: string;
  onRefresh?(): void;
  /**
   * Creates a tag (#87). Given only to Moderators: the picker then offers "Create tag" for a name that matches no tag.
   * The server still refuses anyone else (UI hiding is never access control).
   */
  onCreate?(input: { name: string; color: string }): Promise<CanonicalTag>;
  /** The combobox's id, for a link that focuses it (the editor's error summary, #120). */
  inputId?: string;
}

export function TagPicker({
  tags,
  knownTags = tags,
  selectedIds,
  onChange,
  disabled = false,
  loading = false,
  error,
  onRefresh,
  onCreate,
  inputId: givenInputId,
}: TagPickerProps) {
  const { t } = useI18n();
  const ownInputId = useId();
  const inputId = givenInputId ?? ownInputId;
  const listboxId = useId();
  const statusId = useId();
  const errorId = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(resultBatchSize);
  const [activeIndex, setActiveIndex] = useState(0);
  // Whether the arrow keys moved through the options since the text changed: Enter creates a tag only then, so
  // typed text alone never becomes a tag.
  const [navigated, setNavigated] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [created, setCreated] = useState('');
  // The selection when a creation finishes, which may differ from the one it started with.
  const selectedRef = useRef(selectedIds);
  selectedRef.current = selectedIds;

  const availableById = useMemo(() => new Map(tags.map((tag) => [tag.id, tag])), [tags]);
  const knownById = useMemo(() => new Map(knownTags.map((tag) => [tag.id, tag])), [knownTags]);
  const matches = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    return tags.filter((tag) => !normalized || tag.name.toLocaleLowerCase().includes(normalized));
  }, [query, tags]);
  const visibleMatches = matches.slice(0, visibleCount);
  // #87: offered after the matches while the typed name matches no tag exactly (case-insensitively).
  const newName = query.trim();
  const canCreate = Boolean(onCreate && newName && !tags.some((tag) => tag.name.toLocaleLowerCase() === newName.toLocaleLowerCase()));
  const createIndex = canCreate ? visibleMatches.length : -1;
  const atSelectionLimit = selectedIds.length >= selectionLimit;
  const optionCount = visibleMatches.length + (canCreate ? 1 : 0);

  useEffect(() => {
    setVisibleCount(resultBatchSize);
    setActiveIndex(0);
    setNavigated(false);
    setCreateError('');
  }, [query, tags]);

  async function create() {
    if (!onCreate || !canCreate || atSelectionLimit || creating) return;
    // FE-6: the Tags page's rule first; the colour is the one the Tags page's form starts with.
    const input = { name: newName, color: stringToPastelHex(newName).toUpperCase() };
    const checked = validate(parseTagWrite, input);
    if (!checked.ok) {
      const described = formErrors(checked, t);
      setCreateError(described.fields.name ?? described.form);
      return;
    }
    setCreating(true);
    setCreateError('');
    setCreated('');
    try {
      const tag = await onCreate(input);
      onChange([...selectedRef.current.filter((id) => id !== tag.id), tag.id]);
      setQuery('');
      setCreated(formatTranslation(t.tagPicker.created, { name: tag.name }));
    } catch (cause) {
      const described = formErrors(cause, t);
      setCreateError(described.fields.name ?? described.form);
    } finally {
      setCreating(false);
    }
  }

  function toggle(tagId: string) {
    if (selectedIds.includes(tagId)) {
      onChange(selectedIds.filter((id) => id !== tagId));
      return;
    }
    if (selectedIds.length < selectionLimit) onChange([...selectedIds, tagId]);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setNavigated(true);
      setActiveIndex((index) => Math.min(index + 1, Math.max(optionCount - 1, 0)));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      setNavigated(true);
      setActiveIndex((index) => Math.max(index - 1, 0));
      return;
    }
    if (event.key === 'Enter' && open && activeIndex === createIndex) {
      event.preventDefault();
      if (navigated) void create();
      return;
    }
    if (event.key === 'Enter' && open && visibleMatches[activeIndex]) {
      event.preventDefault();
      toggle(visibleMatches[activeIndex].id);
    }
  }

  const activeOptionId = !open ? undefined
    : activeIndex === createIndex ? (navigated ? `${listboxId}-create` : undefined)
      : visibleMatches[activeIndex] ? `${listboxId}-option-${visibleMatches[activeIndex].id}` : undefined;
  const describedBy = [statusId, createError ? `${errorId}-create` : '', error ? errorId : ''].filter(Boolean).join(' ');

  return (
    <div className="tag-picker">
      <label className="field" htmlFor={inputId}><span>{t.tagPicker.label}</span></label>
      <div className="tag-picker-control">
        <input
          id={inputId}
          role="combobox"
          aria-autocomplete="list"
          aria-controls={listboxId}
          aria-expanded={open}
          aria-activedescendant={activeOptionId}
          aria-describedby={describedBy}
          aria-invalid={Boolean(error || createError)}
          autoComplete="off"
          disabled={disabled || loading}
          placeholder={loading ? t.tagPicker.loading : t.tagPicker.search}
          value={query}
          onBlur={() => setOpen(false)}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={handleKeyDown}
        />

        {open && !loading && (
          <div className="tag-picker-options">
            <div id={listboxId} role="listbox" aria-label={t.tagPicker.available} aria-multiselectable="true">
              {visibleMatches.map((tag, index) => {
                const selected = selectedIds.includes(tag.id);
                const atLimit = selectedIds.length >= selectionLimit && !selected;
                return (
                  <button
                    id={`${listboxId}-option-${tag.id}`}
                    className={index === activeIndex ? 'active' : ''}
                    key={tag.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={atLimit}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => toggle(tag.id)}
                  >
                    <TagChip tag={tag} />
                    <span>{selected ? t.tagPicker.selected : atLimit ? t.tagPicker.limitReached : t.tagPicker.select}</span>
                  </button>
                );
              })}
              {canCreate && (
                <button
                  id={`${listboxId}-create`}
                  className={`tag-picker-create${activeIndex === createIndex && navigated ? ' active' : ''}`}
                  type="button"
                  role="option"
                  aria-selected={false}
                  disabled={atSelectionLimit || creating}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void create()}
                >
                  <span>{creating ? t.tagPicker.creating : formatTranslation(t.tagPicker.create, { name: newName })}</span>
                  {atSelectionLimit && <span>{t.tagPicker.limitReached}</span>}
                </button>
              )}
            </div>
            {!visibleMatches.length && !canCreate && <p className="tag-picker-empty" role="status">{t.tagPicker.noMatches}</p>}
            {matches.length > visibleCount && (
              <button
                className="tag-picker-more"
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setVisibleCount((count) => count + resultBatchSize)}
              >
                {t.tagPicker.showMore}
              </button>
            )}
          </div>
        )}
      </div>

      {selectedIds.length > 0 && (
        <ul className="selected-tags" aria-label={t.tagPicker.selectedTags}>
          {selectedIds.map((tagId) => {
            const tag = knownById.get(tagId) ?? { id: tagId, name: t.tagPicker.unavailableTag, color: '#FF6C68' };
            const unavailable = !availableById.has(tagId);
            return (
              <li className={unavailable ? 'unavailable' : ''} key={tagId}>
                <TagChip tag={tag} />
                {unavailable && <span className="tag-unavailable">{t.tagPicker.unavailable}</span>}
                <button type="button" disabled={disabled} onClick={() => toggle(tagId)} aria-label={formatTranslation(t.tagPicker.remove, { name: tag.name })} title={formatTranslation(t.tagPicker.remove, { name: tag.name })}>×</button>
              </li>
            );
          })}
        </ul>
      )}

      <p className="field-help tag-picker-status" id={statusId} aria-live="polite">
        {created && <>{created} </>}
        {formatTranslation(t.tagPicker.count, { count: selectedIds.length, max: selectionLimit })}
      </p>
      {createError && <p className="field-error" id={`${errorId}-create`} role="alert">{createError}</p>}
      {error && <p className="field-error" id={errorId} role="alert">{error}</p>}
      {onRefresh && (
        <button className="button button-ghost compact tag-refresh" type="button" disabled={loading || disabled} onClick={onRefresh}>
          {loading ? t.tagPicker.refreshing : t.tagPicker.refresh}
        </button>
      )}
    </div>
  );
}
