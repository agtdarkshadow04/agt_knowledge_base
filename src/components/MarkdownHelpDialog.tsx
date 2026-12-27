import type { RefObject } from 'react';
import { Dialog } from './Dialog';
import { useI18n } from './I18n';

/** The full guide, for reading after saving: it opens in a new tab, which some phones open in this one (#122). */
const FULL_GUIDE = 'https://www.markdownguide.org/basic-syntax/';
const FULL_GUIDE_NAME = 'markdownguide.org';

const ROWS = ['heading', 'bold', 'italic', 'link', 'image', 'bullets', 'numbers', 'quote', 'code', 'codeBlock', 'table'] as const;

/**
 * The editor's Markdown help (#122): what to write for each thing the article renderer shows (SEC-12), in the app,
 * so reading it never leaves the editor and its unsaved work, and it works offline.
 */
export function MarkdownHelpDialog({ onClose, returnFocusRef }: { onClose(): void; returnFocusRef: RefObject<HTMLElement | null> }) {
  const { t } = useI18n();
  const help = t.editor.help;
  return (
    <Dialog title={t.editor.guide} description={help.intro} onClose={onClose} returnFocusRef={returnFocusRef} className="markdown-help-dialog">
      <div className="markdown-help-table">
        <table>
          <thead><tr><th scope="col">{help.need}</th><th scope="col">{help.write}</th></tr></thead>
          <tbody>
            {ROWS.map((row) => {
              const example = help[`${row}Example`];
              return (
                <tr key={row}>
                  <th scope="row">{help[row]}</th>
                  <td>{example.includes('\n') ? <pre><code>{example}</code></pre> : <code>{example}</code>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="field-help">{help.notAllowed}</p>
      <p className="field-help">{help.fullGuide} <a href={FULL_GUIDE} target="_blank" rel="noopener noreferrer">{FULL_GUIDE_NAME}</a></p>
    </Dialog>
  );
}
