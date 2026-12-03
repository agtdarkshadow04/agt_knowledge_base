import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pastedMarkdown } from './markdownPaste.js';

describe('pastedMarkdown (#81)', () => {
  it('inserts links, inline code, emphasis, headings, lists and quotes as Markdown', () => {
    for (const text of [
      'See [AGT](https://www.nms-agt.com) and `glyphs` here',
      '**Portal** _glyphs_',
      '# Portals\n\nOne paragraph.\n\n- first\n- second\n\n1. one\n2. two\n\n> quoted',
      '![A portal](/api/images/00000000-0000-4000-8000-000000000001)',
      'a ```inline``` span',
    ]) assert.equal(pastedMarkdown(text), text);
  });

  it('normalizes Windows and old Mac line breaks', () => {
    assert.equal(pastedMarkdown('one\r\ntwo\rthree'), 'one\ntwo\nthree');
  });

  it('pastes anything the visual editor cannot import as literal text', () => {
    for (const text of [
      '',
      '  \n ',
      'Bold <b>text</b>',
      'An autolink <https://www.nms-agt.com>',
      '```\ncode\n```',
      'Text\n~~~ts\nconst a = 1;\n~~~',
      '    indented code',
      '- item\n\tnested',
      '[agt]: https://www.nms-agt.com',
    ]) assert.equal(pastedMarkdown(text), null, text);
  });
});
