/**
 * Pasting Markdown into the visual editor (#81). MDXEditor pastes plain text as
 * literal text, so `[AGT](https://…)` or `` `code` `` would be saved with
 * backslashes in front of every Markdown character. Plain text is inserted as
 * Markdown instead, but only when it holds nothing this editor cannot show:
 * MDXEditor replaces the whole article with the pasted text when it cannot
 * import it, so anything doubtful is pasted as literal text, as before.
 */

/** Lines that start a construct the visual editor has no plugin for. */
const unsupportedLine = [
  /^ {0,3}(`{3,}|~{3,})/, // fenced code block
  /^( {4}|\t)/, // indented code block (or a nested list item, which is pasted as text)
  /^ {0,3}\[[^\]]*\]:/, // link reference definition
];

/** The Markdown to insert for pasted plain text, or `null` to paste it as literal text. */
export function pastedMarkdown(text: string): string | null {
  const markdown = text.replace(/\r\n?/g, '\n');
  if (!markdown.trim()) return null;
  // Raw HTML (and autolinks, which use angle brackets) are never imported (SEC-12, AGENTS.md: no raw HTML).
  if (markdown.includes('<')) return null;
  if (markdown.split('\n').some((line) => unsupportedLine.some((pattern) => pattern.test(line)))) return null;
  return markdown;
}
