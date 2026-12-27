import '@mdxeditor/editor/style.css';
import { type RefObject, useEffect, useMemo, useRef } from 'react';
import {
  BlockTypeSelect,
  BoldItalicUnderlineToggles,
  CreateLink,
  createRootEditorSubscription$,
  headingsPlugin,
  imagePlugin,
  InsertImage,
  linkDialogPlugin,
  linkPlugin,
  listsPlugin,
  ListsToggle,
  markdownShortcutPlugin,
  MDXEditor,
  type MDXEditorMethods,
  quotePlugin,
  realmPlugin,
  thematicBreakPlugin,
  toolbarPlugin,
  UndoRedo,
} from '@mdxeditor/editor';
import { TextNode } from 'lexical';
import { editorTranslation } from '../lib/editorTranslation';
import { pastedMarkdown } from '../lib/markdownPaste';
import { ImageDialog } from './ImageDialog';
import { useI18n } from './I18n';


interface RichMarkdownEditorProps {
  value: string;
  onChange(value: string): void;
}

/**
 * MDXEditor's toolbar select keeps focus from returning to its trigger when it
 * closes, so Escape would leave focus on <body>. Put it back on the trigger
 * (A11Y-2, and the limits of the MDXEditor deviation in AGENTS.md). Radix
 * closes the select from a document listener, so this one runs on document too.
 */
function useSelectFocusReturn(shell: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    let trigger: HTMLElement | null = null;
    function remember(event: Event) {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('.mdxeditor-toolbar [role="combobox"]') : null;
      if (target && shell.current?.contains(target)) trigger = target;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !trigger || !(event.target instanceof Element) || !event.target.closest('.mdxeditor-select-content')) return;
      const opener = trigger;
      requestAnimationFrame(() => {
        if ((document.activeElement === document.body || document.activeElement === null) && opener.isConnected) opener.focus();
      });
    }
    document.addEventListener('pointerdown', remember, true);
    document.addEventListener('keydown', remember, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', remember, true);
      document.removeEventListener('keydown', remember, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [shell]);
}

/**
 * Plain text pasted into the text is inserted as Markdown (#81), so a pasted link or code span becomes one instead
 * of literal text with backslashes. Text copied with formatting (HTML) keeps MDXEditor's own paste. The listener
 * runs in the capture phase, before the editor's own.
 */
function useMarkdownPaste(shell: RefObject<HTMLDivElement | null>, editor: RefObject<MDXEditorMethods | null>) {
  useEffect(() => {
    const element = shell.current;
    if (!element) return;
    function onPaste(event: ClipboardEvent) {
      const data = event.clipboardData;
      if (!data || !(event.target instanceof Node)) return;
      const target = event.target instanceof Element ? event.target : event.target.parentElement;
      // Only in the article text: fields in the editor's popovers (a link's address) paste as usual.
      if (!target?.closest('.rich-editor-content') || data.types.includes('text/html') || data.files.length > 0) return;
      const markdown = pastedMarkdown(data.getData('text/plain'));
      if (markdown === null || !editor.current) return;
      event.preventDefault();
      event.stopPropagation();
      editor.current.insertMarkdown(markdown);
    }
    element.addEventListener('paste', onPaste, true);
    return () => element.removeEventListener('paste', onPaste, true);
  }, [editor, shell]);
}

/**
 * #124: Markdown has no underline, so MDXEditor would store underlined text as `<u>…</u>`, which the API refuses as
 * raw HTML (SEC-12). The toolbar offers Bold and Italic only, and this transform takes underlining off any text
 * however it got there: the Ctrl+U shortcut, or text pasted with formatting.
 */
const noUnderlinePlugin = realmPlugin({
  init(realm) {
    realm.pub(createRootEditorSubscription$, (theEditor) => theEditor.registerNodeTransform(TextNode, (node) => {
      if (node.hasFormat('underline')) node.toggleFormat('underline');
    }));
  },
});

export function RichMarkdownEditor({ value, onChange }: RichMarkdownEditorProps) {
  const shell = useRef<HTMLDivElement>(null);
  const editor = useRef<MDXEditorMethods>(null);
  useSelectFocusReturn(shell);
  useMarkdownPaste(shell, editor);
  const { t } = useI18n();
  const translation = useMemo(() => editorTranslation(t.richEditor), [t]);
  return (
    <div className="rich-editor-shell" ref={shell}>
      <MDXEditor
        ref={editor}
        className="dark-theme"
        translation={translation}
        markdown={value}
        onChange={onChange}
        contentEditableClassName="rich-editor-content"
        plugins={[
          headingsPlugin({ allowedHeadingLevels: [1, 2, 3] }),
          listsPlugin(),
          quotePlugin(),
          thematicBreakPlugin(),
          linkPlugin(),
          linkDialogPlugin(),
          // #74: uploads only through ImageDialog, which requires alt text. No upload handler, so a
          // pasted or dropped file is not uploaded without one; no resizing, which would store HTML.
          imagePlugin({ ImageDialog, disableImageResize: true }),
          // #81: Markdown typed in the visual editor (a link, `code`, **bold**, # heading, - list) becomes what it
          // stands for instead of literal text, which would be saved with backslashes. After the plugins it uses.
          markdownShortcutPlugin(),
          noUnderlinePlugin(),
          toolbarPlugin({
            toolbarContents: () => (
              <>
                <UndoRedo />
                <BlockTypeSelect />
                <BoldItalicUnderlineToggles options={['Bold', 'Italic']} />
                <ListsToggle />
                <CreateLink />
                <InsertImage />
              </>
            ),
          }),
        ]}
      />
    </div>
  );
}

