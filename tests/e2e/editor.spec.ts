import { expect, test } from '@playwright/test';
import { auth, createArticle, createTag, csrf, expectAccessible, expectDialogBehaviour, expectNoHorizontalScroll, preferences, violations, watchViolations } from './fixtures';

/** A real 1×1 PNG. */
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/**
 * The article editor and the revision history (TEST-6), including the rich
 * editor under the production CSP (#48 §2, the MDXEditor deviation in AGENTS.md).
 */

test.describe('as an editor', () => {
  test.use({ storageState: auth.editor });

  test('offers only the visibility levels an Editor may set', async ({ page }) => {
    await page.goto('/?view=new');
    const visibility = page.getByLabel('Visibility');
    await expect(visibility.getByRole('option', { name: 'Private' })).toHaveAttribute('value', '1');
    await expect(visibility.getByRole('option', { name: 'Restricted' })).toHaveCount(0);
    await expect(visibility.getByRole('option', { name: 'Top Secret' })).toHaveCount(0);
  });

  test('never underlines text, which Markdown cannot store (#124)', async ({ context, page }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/?view=new');
    await page.getByRole('button', { name: 'Visual Markdown' }).click();
    const toolbar = page.getByRole('toolbar');
    await expect(toolbar.getByRole('button', { name: 'Bold' }).or(toolbar.getByRole('radio', { name: 'Bold' })).first()).toBeVisible();
    await expect(toolbar.getByRole('button', { name: 'Italic' }).or(toolbar.getByRole('radio', { name: 'Italic' })).first()).toBeVisible();
    await expect(page.getByTitle('Underline')).toHaveCount(0);

    const rich = page.locator('.rich-editor-content[contenteditable="true"]');
    await rich.click();
    await page.keyboard.type('Plain ');
    await page.keyboard.press('ControlOrMeta+U');
    await page.keyboard.type('marked');
    await page.keyboard.type(' end. ');
    await page.evaluate(() => navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob(['<p>Pasted <u>under</u> and <strong>bold</strong> text</p>'], { type: 'text/html' }),
      'text/plain': new Blob(['Pasted under and bold text'], { type: 'text/plain' }),
    })]));
    await page.keyboard.press('ControlOrMeta+V');
    await expect(rich.locator('u')).toHaveCount(0);
    await page.getByRole('button', { name: 'Plain Markdown' }).click();
    const source = page.getByRole('textbox', { name: /markdown source/i });
    await expect(source).toHaveValue(/Plain marked end\. Pasted under and \*\*bold\*\* text/);
    await expect(source).not.toHaveValue(/<u>/);
  });

  test('says what is wrong with the content and where, in a focused summary that links to the field (#120, #121)', async ({ page }) => {
    await page.goto('/?view=new');
    await page.getByLabel('Title').fill(`Summary ${Date.now()}`);
    const source = page.getByRole('textbox', { name: /markdown source/i });
    await source.fill('# Notes\n\nSome <u>underlined</u> words, written long ago.');
    await page.getByRole('button', { name: 'Save article' }).click();
    const summary = page.locator('.error-summary');
    await expect(summary).toBeFocused();
    await expect(summary.getByRole('heading', { name: 'The article was not saved. Fix these and save again:' })).toBeVisible();
    const message = 'Content contains raw HTML on line 3: <u>. Remove the tag or write its content in Markdown.';
    await expect(summary.getByRole('link', { name: message })).toBeVisible();
    await expect(page.locator('#content-error')).toHaveText(message);
    await expectAccessible(page, 'editor error summary');
    await summary.getByRole('link', { name: message }).click();
    await expect(source).toBeFocused();
    // No dialog opened and nothing was sent.
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('announces a saved article on its page (#120)', async ({ page }) => {
    await page.goto('/?view=new');
    const title = `Announced ${Date.now()}`;
    await page.getByLabel('Title').fill(title);
    await page.getByRole('textbox', { name: /markdown source/i }).fill('# Announced\n\nNotes that are saved at once.');
    await page.getByRole('button', { name: 'Save article' }).click();
    await page.getByRole('button', { name: 'Confirm save' }).click();
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Article created.' })).toBeVisible();
    await page.getByRole('link', { name: 'Edit article' }).or(page.getByRole('button', { name: 'Edit article' })).first().click();
    await page.getByRole('textbox', { name: /markdown source/i }).fill('# Announced\n\nNotes that are saved again.');
    await page.getByRole('button', { name: 'Save article' }).click();
    await page.getByRole('button', { name: 'Confirm save' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Changes saved.' })).toBeVisible();
    // Only once: reloading the article announces nothing.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(page.getByText('Changes saved.')).toHaveCount(0);
  });

  test('switches editing modes without losing unsaved Markdown', async ({ page }) => {
    await page.goto('/?view=new');
    const plain = page.getByRole('textbox', { name: /markdown source/i });
    await plain.fill('# Draft\n\nUnsaved traveller notes.');
    await page.getByRole('button', { name: 'Visual Markdown' }).click();
    const rich = page.locator('.rich-editor-content[contenteditable="true"]');
    await expect(rich).toContainText('Draft');
    await expect(rich).toContainText('Unsaved traveller notes.');
    await page.getByRole('button', { name: 'Plain Markdown' }).click();
    await expect(page.getByRole('textbox', { name: /markdown source/i })).toHaveValue('# Draft\n\nUnsaved traveller notes.');
  });

  test('turns Markdown typed or pasted in the visual editor into what it stands for, without backslashes (#81)', async ({ context, page }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const paste = async (text: string) => {
      await page.evaluate((value) => navigator.clipboard.writeText(value), text);
      await page.keyboard.press('ControlOrMeta+V');
    };
    await page.goto('/?view=new');
    await page.getByRole('textbox', { name: /markdown source/i }).fill('Notes');
    await page.getByRole('button', { name: 'Visual Markdown' }).click();
    const rich = page.locator('.rich-editor-content[contenteditable="true"]');
    await rich.click();
    await page.keyboard.press('End');

    // Typed: a link, inline code and bold become what they stand for as their closing character is typed.
    await page.keyboard.type(' See [AGT](https://www.nms-agt.com) and `glyphs` and **portals** today.');
    await expect(rich.getByRole('link', { name: 'AGT' })).toHaveAttribute('href', 'https://www.nms-agt.com');
    await expect(rich.locator('code')).toHaveText('glyphs');
    await expect(rich.locator('strong')).toHaveText('portals');

    // Pasted plain text: inline Markdown joins the line, and a heading or list on a new line keeps its block.
    await page.keyboard.type(' Also ');
    await paste('[the wiki](https://www.nms-agt.com/wiki) and `codes`');
    await page.keyboard.press('Enter');
    await paste('## Portal list\n\n- Euclid\n- Hilbert');

    // Text the visual editor cannot show (here a code fence) is pasted as literal text, as before.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await paste('```\nraw\n```');

    // A field in the editor's popovers pastes as usual.
    await page.getByRole('button', { name: 'Create link' }).click();
    const address = page.locator('.mdxeditor-popup-container input').first();
    await address.focus();
    await paste('https://www.nms-agt.com/[x]');
    await expect(address).toHaveValue('https://www.nms-agt.com/[x]');
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Plain Markdown' }).click();
    const markdown = await page.getByRole('textbox', { name: /markdown source/i }).inputValue();
    expect(markdown).toContain('Notes See [AGT](https://www.nms-agt.com) and `glyphs` and **portals** today. Also [the wiki](https://www.nms-agt.com/wiki) and `codes`');
    expect(markdown).toContain('## Portal list\n\n* Euclid\n* Hilbert');
    // Only the pasted code fence is escaped: everything before it has no backslashes.
    const [written, fence] = markdown.split('\\`\\`\\`');
    expect(fence).toBeDefined();
    expect(written).not.toContain('\\');
  });

  test('opens the Markdown guide in the editor, keeping unsaved work (#122)', async ({ page }) => {
    await page.goto('/?view=new');
    await page.getByLabel('Title').fill('Unsaved guide check');
    const guideButton = page.getByRole('button', { name: 'Markdown guide' });
    await guideButton.click();
    const dialog = page.getByRole('dialog', { name: 'Markdown guide' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('rowheader', { name: 'Bold text' })).toBeVisible();
    await expect(dialog.getByRole('row', { name: /Bold text/ })).toContainText('A **bold** word');
    await expect(dialog.getByRole('row', { name: /A block of code/ }).locator('pre')).toHaveText('```\nseveral lines\nof code\n```');
    const full = dialog.getByRole('link', { name: 'markdownguide.org' });
    await expect(full).toHaveAttribute('target', '_blank');
    await expect(full).toHaveAttribute('rel', 'noopener noreferrer');
    await expectAccessible(page, 'Markdown guide dialog');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expectDialogBehaviour(page, guideButton, 'Markdown guide');
    // Still the editor, with the unsaved title.
    await expect(page).toHaveURL(/view=new/);
    await expect(page.getByLabel('Title')).toHaveValue('Unsaved guide check');
  });

  test('fits the Markdown guide into 300 px with 2× text (#122)', async ({ page }) => {
    await page.setViewportSize({ width: 300, height: 700 });
    await preferences(page, { fontScale: '2' });
    await page.goto('/?view=new');
    await page.getByRole('button', { name: 'Markdown guide' }).click();
    const dialog = page.getByRole('dialog', { name: 'Markdown guide' });
    await expect(dialog).toBeVisible();
    await expectNoHorizontalScroll(page, 'Markdown guide at 300 px, 2× text');
    expect(await dialog.locator('table').evaluate((table) => table.scrollWidth - table.clientWidth), 'the table wraps').toBeLessThanOrEqual(0);
    for (const part of ['.modal-scroll-region', '.modal-header', '']) {
      const element = part ? dialog.locator(part) : dialog;
      expect(await element.evaluate((node) => node.scrollWidth - node.clientWidth), `${part || 'the dialog'} does not scroll sideways`).toBeLessThanOrEqual(0);
    }
  });

  test('provides the toolbar actions as icon-only controls in the required order', async ({ page }) => {
    await page.goto('/?view=new');
    await expect(page.getByRole('button', { name: 'Markdown guide' })).toBeVisible();
    expect(await page.locator('.editor-toolbar-actions > *').evaluateAll((controls) => controls.map((control) => control.getAttribute('title'))))
      .toEqual(['Markdown guide', 'Exit without saving', 'Save article', 'Show preview']);
    await expect(page.locator('[data-icon="eye"]')).toHaveCount(1);
    await page.getByRole('button', { name: 'Show preview' }).click();
    await expect(page.getByRole('button', { name: 'Hide preview' })).toHaveAttribute('title', 'Hide preview');
    await expect(page.locator('[data-icon="eye-off"]')).toHaveCount(1);
    await expect(page.getByRole('heading', { name: 'Preview' })).toBeVisible();
  });

  test('shows the visual toolbar\'s unavailable buttons and the block-type placeholder in white, not red', async ({ page }) => {
    await page.goto('/?view=new');
    await page.getByRole('button', { name: 'Visual Markdown' }).click();
    const toolbar = page.locator('.mdxeditor-toolbar');
    await expect(toolbar).toBeVisible();
    const white = 'rgb(247, 243, 238)'; // --text
    const disabled = toolbar.locator('[data-disabled]');
    await expect(disabled.first()).toBeVisible();
    for (const color of await disabled.locator('svg').evaluateAll((icons) => icons.map((icon) => getComputedStyle(icon).color))) expect(color).toBe(white);
    const placeholder = toolbar.locator('[data-placeholder] > span').first();
    await expect(placeholder).toHaveText('Block type');
    await expect(placeholder).toHaveCSS('color', white);
  });

  test('labels and compares the latest and previous revisions, without a restore action', async ({ browser, page }) => {
    const moderatorContext = await browser.newContext({ storageState: auth.moderator });
    const article = await createArticle(moderatorContext.request, { title: 'History Guide', content: '# History Guide\n\nEarlier instructions.', visibility: 'Public' });
    const pinned = await moderatorContext.request.post(`/api/member/articles/${article.id}/pinning`, { headers: csrf, data: { isPinned: true, version: article.version } });
    const pinnedVersion = (await pinned.json() as { version: number }).version;
    const updated = await moderatorContext.request.put(`/api/member/articles/${article.id}`, {
      headers: csrf, data: { title: 'History Guide', content: '# History Guide\n\nLatest instructions.', tagIds: [], visibility: 'Internal', version: pinnedVersion },
    });
    expect(updated.status(), await updated.text()).toBe(200);
    await moderatorContext.close();

    await page.goto(`/?article=${article.id}&view=history`);
    await expect(page.getByRole('heading', { name: 'Revision history' })).toBeVisible();
    await expect(page.getByText(/· latest$/).first()).toBeVisible();
    await expect(page.getByText(/· previous$/).first()).toBeVisible();
    // I18N-5: a localized date and time, with the exact instant in the time element.
    await expect(page.locator('time[datetime]').first()).toHaveText(/\d{4}/);
    await expect(page.getByText(/Earlier instructions/)).toBeVisible();
    await expect(page.getByText(/Latest instructions/)).toBeVisible();
    await expect(page.locator('.visibility-public').first()).toBeVisible();
    await expect(page.locator('.visibility-internal').first()).toBeVisible();
    await expect(page.getByRole('button', { name: /Restore version/ })).toHaveCount(0);
  });
});

test.describe('as a moderator', () => {
  test.use({ storageState: auth.moderator });

  test('shows a diff and asks for confirmation before saving a new article', async ({ page }) => {
    const portal = `portal-${Date.now()}`;
    const guide = `guide-${Date.now()}`;
    await createTag(page.request, portal);
    await createTag(page.request, guide);
    await page.goto('/?view=new');
    await page.getByLabel('Title').fill('Confirmed Guide');
    await page.getByRole('combobox', { name: 'Tags' }).click();
    await page.getByRole('combobox', { name: 'Tags' }).fill('portal-');
    await page.getByRole('option', { name: new RegExp(portal) }).click();
    await page.getByRole('combobox', { name: 'Tags' }).fill('guide-');
    await page.getByRole('option', { name: new RegExp(guide) }).click();
    await page.getByRole('textbox', { name: /markdown source/i }).fill('# Confirmed Guide\n\nSafe instructions for travellers.');
    let created = false;
    page.on('request', (request) => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/member/articles') created = true; });
    await page.getByRole('button', { name: 'Save article' }).click();
    const dialog = page.getByRole('dialog', { name: 'Review changes before saving' });
    await expect(dialog.getByRole('heading', { name: 'Current content' })).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'New content' })).toBeVisible();
    await expect(dialog.getByText('No content')).toBeVisible();
    await expect(dialog.getByText(/Safe instructions for travellers/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Keep editing' }).click();
    expect(created).toBe(false);
    await page.getByRole('button', { name: 'Save article' }).click();
    const request = page.waitForRequest((candidate) => candidate.method() === 'POST' && new URL(candidate.url()).pathname === '/api/member/articles');
    await page.getByRole('button', { name: 'Confirm save' }).click();
    const body = (await request).postDataJSON() as { title: string; tagIds: string[]; visibility: string };
    expect(body.title).toBe('Confirmed Guide');
    expect(body.tagIds).toHaveLength(2);
    expect(body.visibility).toBe('Internal');
    await expect(page).toHaveURL(/\/\?article=[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { name: 'Confirmed Guide', level: 1 }).first()).toBeVisible();
  });

  test('compares the current revision with the proposed edit, and saves it with the version', async ({ page }) => {
    const article = await createArticle(page.request, { title: 'Edited Guide', content: '# Edited Guide\n\nCurrent instructions.', visibility: 'Internal' });
    await page.goto(`/?article=${article.id}&view=edit`);
    await page.getByLabel('Title').fill('Updated Edited Guide');
    await page.getByRole('textbox', { name: /markdown source/i }).fill('# Edited Guide\n\nUpdated instructions.');
    await page.getByRole('button', { name: 'Save article' }).click();
    const dialog = page.getByRole('dialog', { name: 'Review changes before saving' });
    await expect(dialog.getByText('Edited Guide', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Updated Edited Guide')).toBeVisible();
    await expect(dialog.getByText(/Current instructions/)).toBeVisible();
    await expect(dialog.getByText(/Updated instructions/)).toBeVisible();
    const request = page.waitForRequest((candidate) => candidate.method() === 'PUT');
    await dialog.getByRole('button', { name: 'Confirm save' }).click();
    expect((await request).postDataJSON()).toMatchObject({ title: 'Updated Edited Guide', version: article.version });
    await expect(page).toHaveURL(new RegExp(`/\\?article=${article.id}$`));
  });

  test('restores a selected revision as a new latest copy after confirmation', async ({ page }) => {
    const article = await createArticle(page.request, { title: 'Restored Guide', content: '# Restored Guide\n\nEarlier instructions.' });
    const updated = await page.request.put(`/api/member/articles/${article.id}`, {
      headers: csrf, data: { title: 'Restored Guide', content: '# Restored Guide\n\nLatest instructions.', tagIds: [], visibility: 'Public', version: article.version },
    });
    expect(updated.status()).toBe(200);
    await page.goto(`/?article=${article.id}&view=history`);
    await page.getByRole('button', { name: `Restore version ${article.version}` }).click();
    // A11Y-2: the confirmation is a dialog with the safe choice focused.
    const dialog = page.getByRole('alertdialog', { name: `Restore version ${article.version}?` });
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/\\?article=${article.id}$`));
    await expect(page.locator('.article-body')).toContainText('Earlier instructions.');
  });

  test('pages through the complete history with Load more and compares revisions from different pages (#86)', async ({ page }) => {
    let article = await createArticle(page.request, { title: 'Long History Guide', content: '# Long History Guide\n\nEdit 1 of the instructions.', visibility: 'Public' });
    for (let edit = 2; edit <= 23; edit += 1) {
      const updated = await page.request.put(`/api/member/articles/${article.id}`, {
        headers: csrf, data: { title: 'Long History Guide', content: `# Long History Guide\n\nEdit ${edit} of the instructions.`, tagIds: [], visibility: 'Public', version: article.version },
      });
      expect(updated.status(), await updated.text()).toBe(200);
      article = await updated.json();
    }
    await page.goto(`/?article=${article.id}&view=history`);
    await expect(page.getByText('Compare any two versions of “Long History Guide”.')).toBeVisible();
    const list = page.getByRole('list', { name: 'Article revisions' });
    await expect(list.getByRole('listitem')).toHaveCount(20);
    await expectAccessible(page, 'the revision history with Load more');
    await page.setViewportSize({ width: 300, height: 800 });
    await expectNoHorizontalScroll(page, 'the revision history at 300 px');
    await page.getByRole('button', { name: 'Load more' }).click();
    await expect(list.getByRole('listitem')).toHaveCount(23);
    await expect(page.getByRole('button', { name: 'Load more' })).toBeHidden();

    // The first version, from the second page, against the latest.
    await page.getByLabel('Earlier revision').selectOption({ label: 'Version 1' });
    await expect(page.getByText('Edit 1 of the instructions.')).toBeVisible();
    await expect(page.getByText('Edit 23 of the instructions.')).toBeVisible();
    await page.getByRole('button', { name: 'Restore version 1' }).click();
    await page.getByRole('alertdialog', { name: 'Restore version 1?' }).getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(page.locator('.article-body')).toContainText('Edit 1 of the instructions.');
  });

  test('the rich editor works under the CSP, with the dark theme, three heading levels, and popovers that return focus', async ({ page }) => {
    await watchViolations(page);
    const response = await page.goto('/?view=new');
    expect(response?.headers()['content-security-policy']).toContain("style-src 'self'");
    await page.getByRole('button', { name: 'Visual Markdown' }).click();
    await expect(page.locator('.mdxeditor.dark-theme')).toHaveCount(1);
    const editor = page.locator('.rich-editor-content[contenteditable="true"]');
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type('Portal travel notes for the archive.');
    await expect(editor).toContainText('Portal travel notes');
    expect(await violations(page)).toEqual([]);

    // The block-type select: opens from the keyboard, offers headings 1–3 only, closes with Escape, focus returns.
    const blockType = page.getByRole('combobox', { name: 'Block type' });
    await blockType.focus();
    await page.keyboard.press('Enter');
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();
    await expect(listbox.getByRole('option', { name: /Heading 3/ })).toHaveCount(1);
    await expect(listbox.getByRole('option', { name: /Heading 4/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(listbox).toBeHidden();
    await expect(blockType).toBeFocused();

    // The link dialog.
    await editor.click();
    await page.getByRole('button', { name: 'Create link' }).click();
    await expect(page.locator('.mdxeditor-popup-container input').first()).toBeVisible();
    await page.keyboard.press('Escape');

    // The one exception: the Radix select's scroll-lock <style> element, which the CSP blocks.
    for (const violation of await violations(page)) {
      expect(violation, JSON.stringify(violation)).toEqual({ directive: 'style-src-elem', blocked: 'inline' });
    }
  });

  test('uploads an image with required alt text in the rich editor, and the saved article shows it (#74)', async ({ page }) => {
    await watchViolations(page);
    await page.goto('/?view=new');
    await page.getByLabel('Title').fill('Illustrated Guide');
    await page.getByRole('button', { name: 'Visual Markdown' }).click();
    const editor = page.locator('.rich-editor-content[contenteditable="true"]');
    await editor.click();
    await page.keyboard.type('Before the image.');

    // A11Y-2: the dialog opens from the keyboard, keeps Tab inside, closes with Escape and returns focus.
    const insert = page.getByRole('button', { name: 'Insert image' });
    await expectDialogBehaviour(page, insert, 'Insert an image');

    await insert.click();
    const dialog = page.getByRole('dialog', { name: 'Insert an image' });
    await expect(dialog.getByLabel('Image file')).toBeFocused();
    await expect(dialog).toContainText('10.5 MB');
    await expectAccessible(page, 'image dialog');

    // FE-6: nothing is uploaded until a file and alt text are given.
    let uploads = 0;
    page.on('request', (request) => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/member/images') uploads += 1; });
    await dialog.getByRole('button', { name: 'Insert image' }).click();
    await expect(dialog.getByText('Image file is required.')).toBeVisible();
    await expect(dialog.getByText('Alt text is required.')).toBeVisible();
    await expect(dialog.getByLabel('Image file')).toHaveAttribute('aria-invalid', 'true');
    await dialog.getByLabel('Image file').setInputFiles({ name: 'portal.png', mimeType: 'image/png', buffer: png });
    await dialog.getByRole('button', { name: 'Insert image' }).click();
    await expect(dialog.getByLabel('Alt text')).toBeFocused();
    expect(uploads).toBe(0);

    await dialog.getByLabel('Alt text').fill('The portal at dawn');
    const uploaded = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/member/images');
    await dialog.getByRole('button', { name: 'Insert image' }).click();
    const image = await (await uploaded).json() as { id: string; url: string };
    expect(image.url).toBe(`/api/images/${image.id}`);
    await expect(dialog).toBeHidden();
    await expect(editor.locator('img[alt="The portal at dawn"]')).toHaveAttribute('src', image.url);

    // Editing an image in the article changes its alt text only.
    await page.getByRole('button', { name: 'Edit image' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit image' });
    await expect(edit.getByLabel('Alt text')).toHaveValue('The portal at dawn');
    await expect(edit.getByLabel('Image file')).toHaveCount(0);
    await edit.getByLabel('Alt text').fill('The portal at sunrise');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit).toBeHidden();
    await expect(editor.locator('img[alt="The portal at sunrise"]')).toHaveAttribute('src', image.url);

    // The Markdown holds a plain image with its alt text, never HTML.
    await page.getByRole('button', { name: 'Plain Markdown' }).click();
    await expect(page.getByRole('textbox', { name: /markdown source/i })).toHaveValue(new RegExp(`!\\[The portal at sunrise\\]\\(${image.url}\\)`));

    await page.getByRole('button', { name: 'Save article' }).click();
    await page.getByRole('button', { name: 'Confirm save' }).click();
    await expect(page).toHaveURL(/\/\?article=[0-9a-f-]{36}$/);
    const shown = page.locator('.article-body img[alt="The portal at sunrise"]');
    await expect(shown).toHaveAttribute('src', image.url);
    await expect.poll(() => shown.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(1);

    // The one exception the editor brings (the Radix scroll-lock <style>, see AGENTS.md); nothing else.
    for (const violation of await violations(page)) {
      expect(violation, JSON.stringify(violation)).toEqual({ directive: 'style-src-elem', blocked: 'inline' });
    }
  });

  test('refuses an image over the size limit before uploading, and shows the server\'s refusal of a file that is no image (#74)', async ({ page }) => {
    await page.goto('/?view=new');
    await page.getByRole('button', { name: 'Visual Markdown' }).click();
    await page.locator('.rich-editor-content[contenteditable="true"]').click();
    await page.getByRole('button', { name: 'Insert image' }).click();
    const dialog = page.getByRole('dialog', { name: 'Insert an image' });
    let uploads = 0;
    page.on('request', (request) => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/member/images') uploads += 1; });

    const large = Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)]);
    await dialog.getByLabel('Image file').setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer: large });
    await dialog.getByLabel('Alt text').fill('A large map');
    await dialog.getByRole('button', { name: 'Insert image' }).click();
    await expect(dialog.getByText('The image is larger than 10.5 MB.')).toBeVisible();
    expect(uploads).toBe(0);

    await dialog.getByLabel('Image file').setInputFiles({ name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') });
    await dialog.getByRole('button', { name: 'Insert image' }).click();
    await expect(dialog.getByRole('alert')).toHaveText(/Only PNG, JPEG, WebP and GIF images can be uploaded/);
    expect(uploads).toBe(1);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('.rich-editor-content img')).toHaveCount(0);
  });

  test('shows the whole tag list above the pinned editor bar (#80)', async ({ page }) => {
    // Enough tags that the open list reaches down past the top of the editing pane.
    const stamp = Date.now();
    const tags = [];
    for (let i = 0; i < 8; i += 1) tags.push(await createTag(page.request, `Overlap ${i} ${stamp}`));
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/?view=new');
      const bar = page.locator('.editor-toolbar');
      await expect(page.locator('.editor-page')).toHaveAttribute('data-pinned', 'true');
      for (const mode of ['Plain Markdown', 'Visual Markdown']) {
        await page.getByRole('button', { name: mode }).click();
        await page.getByPlaceholder('Search the tags').click();
        const list = page.locator('.tag-picker-options');
        await expect(list.getByRole('option', { name: new RegExp(`Overlap 7 ${stamp}`) })).toBeAttached();
        const listBox = (await list.boundingBox())!;
        const barBox = (await bar.boundingBox())!;
        expect(listBox.y + listBox.height, 'the list reaches the bar').toBeGreaterThan(barBox.y);
        const covered = await list.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const points: string[] = [];
          for (let y = box.top + 4; y < box.bottom - 4; y += 12) {
            for (const x of [box.left + 8, box.left + box.width / 2, box.right - 8]) {
              const top = document.elementFromPoint(x, y);
              if (!top || !element.contains(top)) points.push(`${Math.round(x)},${Math.round(y)}: ${top?.className}`);
            }
          }
          return points;
        });
        expect(covered, `nothing covers the open tag list (${mode})`).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(list).toBeHidden();
      }
    } finally {
      for (const tag of tags) await page.request.delete(`/api/member/tags/${tag.id}`, { headers: csrf });
    }
  });
});

test.describe('pinned toolbars while writing (#80)', () => {
  test.use({ storageState: auth.editor });

  const long = Array.from({ length: 60 }, (_, index) => `Line ${index + 1} of a long draft about portal travel.`).join('\n\n');

  /** The box of a locator, which must be in the viewport. */
  async function box(locator: import('@playwright/test').Locator) {
    await expect(locator).toBeInViewport();
    return (await locator.boundingBox())!;
  }

  /** Scrolls the page until the end of the editing area is at the bottom of the window. */
  async function scrollToEditorEnd(page: import('@playwright/test').Page) {
    await page.locator('.editor-workspace').evaluate((element) => element.scrollIntoView({ block: 'end' }));
  }

  for (const width of [1280, 760, 520, 300]) {
    test(`keeps Save and the visual editor's toolbar below the header at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/?view=new');
      await page.getByRole('textbox', { name: /markdown source/i }).fill(long);
      await expect(page.locator('.editor-page')).toHaveAttribute('data-pinned', 'true');

      // Visual Markdown: a long draft makes the page scroll; the bar and the editor's toolbar stay in view.
      await page.getByRole('button', { name: 'Visual Markdown' }).click();
      await expect(page.locator('.rich-editor-content[contenteditable="true"]')).toContainText('Line 60');
      await scrollToEditorEnd(page);
      const header = await box(page.locator('.site-header'));
      const bar = await box(page.locator('.editor-toolbar'));
      const toolbar = await box(page.locator('.mdxeditor-toolbar'));
      expect(Math.abs(bar.y - (header.y + header.height)), 'the bar sits right below the header').toBeLessThan(2);
      expect(Math.abs(toolbar.y - (bar.y + bar.height)), 'the editor toolbar sits right below the bar').toBeLessThan(2);
      await expect(page.getByRole('button', { name: 'Save article' })).toBeInViewport();
      await expect(page.getByRole('heading', { name: 'Visual Markdown' })).not.toBeInViewport();
      await expectNoHorizontalScroll(page, `editor at ${width} px`);

      // The pinned bars still work: Save opens the review of the draft.
      await page.getByLabel('Title').fill(`Pinned toolbar ${width}`);
      await scrollToEditorEnd(page);
      await page.getByRole('button', { name: 'Save article' }).click();
      await expect(page.getByRole('dialog', { name: 'Review changes' })).toBeVisible();
    });
  }

  test('pins both bars when an existing article is edited, after it has loaded', async ({ page }) => {
    // The editor shows a loading state first; the bars appear only once the article has arrived.
    const article = await createArticle(page.request, { title: 'Pinned toolbar on an existing article', content: long });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/?article=${article.id}&view=edit`);
    await expect(page.locator('.editor-page')).toHaveAttribute('data-pinned', 'true');
    await page.getByRole('button', { name: 'Visual Markdown' }).click();
    await expect(page.locator('.rich-editor-content[contenteditable="true"]')).toContainText('Line 60');
    await scrollToEditorEnd(page);
    const header = await box(page.locator('.site-header'));
    const bar = await box(page.locator('.editor-toolbar'));
    const toolbar = await box(page.locator('.mdxeditor-toolbar'));
    expect(Math.abs(bar.y - (header.y + header.height)), 'the bar sits right below the header').toBeLessThan(2);
    expect(Math.abs(toolbar.y - (bar.y + bar.height)), 'the editor toolbar sits right below the bar').toBeLessThan(2);
    await expect(page.getByRole('button', { name: 'Save article' })).toBeInViewport();
  });

  test('leaves the window to the text where the header and the bar would take too much of it', async ({ page }) => {
    // 300 px with 2× text: the header alone is a large part of the window.
    for (const { width, height, scale } of [{ width: 300, height: 800, scale: '2' }]) {
      await page.setViewportSize({ width, height });
      await preferences(page, { fontScale: scale });
      await page.goto('/?view=new');
      await page.getByRole('button', { name: 'Visual Markdown' }).click();
      await expect(page.locator('.rich-editor-content[contenteditable="true"]')).toBeVisible();
      await expect(page.locator('.editor-page')).not.toHaveAttribute('data-pinned');
      await expect(page.locator('.editor-toolbar')).toHaveCSS('position', 'static');
      await expect(page.locator('.mdxeditor-toolbar')).toHaveCSS('position', 'static');
      await expectNoHorizontalScroll(page, `editor at ${width}×${height}, ${scale}× text`);
    }
  });
  test('pins the bars to the top of a short window, where the site header scrolls away (3.1.0)', async ({ page }) => {
    await page.setViewportSize({ width: 760, height: 360 });
    await page.goto('/?view=new');
    await page.getByRole('textbox', { name: /markdown source/i }).fill(long);
    await expect(page.locator('.site-header')).toHaveCSS('position', 'static');
    await expect(page.locator('.editor-page')).toHaveAttribute('data-pinned', 'true');
    await page.getByRole('button', { name: 'Visual Markdown' }).click();
    await expect(page.locator('.rich-editor-content[contenteditable="true"]')).toContainText('Line 60');
    await scrollToEditorEnd(page);
    await expect(page.locator('.site-header')).not.toBeInViewport();
    const bar = await box(page.locator('.editor-toolbar'));
    const toolbar = await box(page.locator('.mdxeditor-toolbar'));
    expect(bar.y, 'the bar sits at the top of the window').toBeLessThan(2);
    expect(Math.abs(toolbar.y - (bar.y + bar.height)), 'the editor toolbar sits right below the bar').toBeLessThan(2);
    await expect(page.getByRole('button', { name: 'Save article' })).toBeInViewport();
    await expectNoHorizontalScroll(page, 'editor at 760×360');
  });
});
