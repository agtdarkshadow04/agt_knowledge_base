import { readFileSync } from 'node:fs';
import { expect, test, type Browser } from '@playwright/test';
import { auth, createArticle, createTag, csrf, expectAccessible, expectDialogBehaviour, expectNoHorizontalScroll, preferences, type CreatedArticle } from './fixtures';

/**
 * The article page (TEST-6): the downloads the reader's preference allows,
 * the Markdown source and the PDF export, and the Moderator's pin and verify
 * actions, each on an article of its own.
 */

const content = '# Portal Guide\n\nSafe portal navigation instructions.\n\n- Step one\n- Step two';

async function newArticle(browser: Browser, title: string, body = content): Promise<CreatedArticle> {
  const context = await browser.newContext({ storageState: auth.moderator });
  const article = await createArticle(context.request, { title, content: body });
  await context.close();
  return article;
}

test.describe('downloads', () => {
  test('are hidden from Editors by default, and offered when enabled', async ({ browser }) => {
    const article = await newArticle(browser, 'Download Guide');
    const context = await browser.newContext({ storageState: auth.editor });
    const page = await context.newPage();
    await page.goto(`/?article=${article.id}`);
    await expect(page.getByText('Created by')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Markdown', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'PDF', exact: true })).toHaveCount(0);
    // A preference change applies without reloading the article.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('combobox', { name: 'Article downloads' }).selectOption('true');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Markdown', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'PDF', exact: true })).toBeVisible();
    await context.close();
  });

  test('are never offered to visitors who are not signed in', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Public Download Guide');
    await preferences(page, { allowDownloads: true });
    await page.goto(`/?article=${article.id}`);
    await expect(page.getByText('Created by')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Markdown', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'PDF', exact: true })).toHaveCount(0);
  });

  test('download the unmodified Markdown source, and the PDF at 1× even with a larger text size', async ({ browser }) => {
    const article = await newArticle(browser, 'Portal Guide Export');
    const context = await browser.newContext({ storageState: auth.editor });
    const page = await context.newPage();
    await preferences(page, { allowDownloads: true, fontScale: '2' });
    await page.goto(`/?article=${article.id}`);

    const markdown = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Markdown', exact: true }).click();
    const file = await markdown;
    expect(file.suggestedFilename()).toBe('Portal Guide Export.md');
    expect(readFileSync(await file.path(), 'utf8')).toBe(content);

    const pdf = page.waitForEvent('download');
    await page.getByRole('button', { name: 'PDF', exact: true }).click();
    const exported = await pdf;
    expect(exported.suggestedFilename()).toBe('Portal Guide Export.pdf');
    expect(readFileSync(await exported.path()).subarray(0, 5).toString()).toBe('%PDF-');
    // The PDF source is built off the page and removed again; the page keeps its own text size.
    await expect(page.locator('.pdf-export')).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-font-scale', '2');
    await expect(page.getByRole('button', { name: 'PDF', exact: true })).toBeEnabled();
    await context.close();
  });

  test('breaks PDF pages between lines of text, never through one', async ({ browser }) => {
    // html2pdf measures every word of this ~2,000-word article (each is a span it may not break inside), which takes
    // 16-22 s on CI runners: too close to the 30 s default, so a slower runner timed out (#128).
    test.slow();
    const sentence = 'Travellers record the glyphs of every portal they pass, with the planet, the system and the galaxy beside them. ';
    const paragraph = (n: number) => `Paragraph ${n}. ${sentence.repeat(8 + (n % 5))}`;
    const article = await newArticle(browser, 'Long Paragraphs Export', Array.from({ length: 14 }, (_, n) => paragraph(n + 1)).join('\n\n'));
    const context = await browser.newContext({ storageState: auth.editor });
    const page = await context.newPage();
    await preferences(page, { allowDownloads: true });
    await page.goto(`/?article=${article.id}`);
    const pdf = page.waitForEvent('download');
    await page.getByRole('button', { name: 'PDF', exact: true }).click();
    const bytes = readFileSync(await (await pdf).path());

    // html2pdf puts each page in the PDF as one JPEG image of the page's text area.
    const text = bytes.toString('latin1');
    const pages: number[][] = [];
    for (let at = text.indexOf('/DCTDecode'); at !== -1; at = text.indexOf('/DCTDecode', at + 1)) {
      const start = text.indexOf('stream', at) + 'stream'.length;
      const from = start + (text[start] === '\r' ? 2 : 1);
      pages.push([...bytes.subarray(from, text.indexOf('endstream', from))]);
    }
    expect(pages.length, 'the article fills several pages').toBeGreaterThan(2);

    // A line cut by a page break leaves dark pixels in the first or last rows of a page.
    const edges = await page.evaluate(async (images) => Promise.all(images.map(async (jpeg) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context2d = canvas.getContext('2d')!;
      context2d.drawImage(bitmap, 0, 0);
      const dark = (y: number) => {
        const row = context2d.getImageData(0, y, bitmap.width, 1).data;
        let count = 0;
        for (let i = 0; i < row.length; i += 4) if (row[i] < 160 && row[i + 1] < 160 && row[i + 2] < 160) count += 1;
        return count;
      };
      return { top: dark(0) + dark(1) + dark(2), bottom: dark(bitmap.height - 1) + dark(bitmap.height - 2) + dark(bitmap.height - 3) };
    })), pages);
    edges.forEach((edge, index) => {
      if (index > 0) expect(edge.top, `no text cut at the top of page ${index + 1}`).toBe(0);
      if (index < edges.length - 1) expect(edge.bottom, `no text cut at the bottom of page ${index + 1}`).toBe(0);
    });
    await context.close();
  });
});

test.describe('moderation', () => {
  test.use({ storageState: auth.moderator });

  test('a Moderator pins and verifies an article', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Moderated Guide');
    await page.goto(`/?article=${article.id}`);
    await expect(page.locator('.article-header').getByText('Public')).toHaveClass(/visibility-public/);
    const moderation = page.getByRole('group', { name: 'Moderation' });
    const pinned = moderation.getByRole('button', { name: 'Pinned' });
    await expect(pinned).toHaveAttribute('aria-pressed', 'false');
    await pinned.click();
    await expect(page.locator('.article-status').getByText('Pinned', { exact: true })).toHaveClass(/pinned/);
    await expect(pinned).toHaveAttribute('aria-pressed', 'true');
    const verified = moderation.getByRole('button', { name: 'Verified' });
    await verified.click();
    await expect(page.locator('.article-status').getByText('Verified', { exact: true })).toHaveClass(/verified/);
    await expect(verified).toHaveAttribute('aria-pressed', 'true');
    // The changes are stored, with the version advanced each time (optimistic concurrency).
    const stored = await (await page.request.get(`/api/member/articles/${article.id}`)).json() as { isPinned: boolean; isVerified: boolean; version: number };
    expect(stored).toMatchObject({ isPinned: true, isVerified: true, version: article.version + 2 });
    // A second press undoes it, and the label stays the same.
    await pinned.click();
    await expect(pinned).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.article-status').getByText('Pinned', { exact: true })).toHaveCount(0);
  });

  test('groups the actions under labels, every one visible, in two even columns on a phone (3.1.0)', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Grouped actions guide');
    await preferences(page, { allowDownloads: true });
    await page.goto(`/?article=${article.id}`);
    const groups = page.locator('.article-actions [role="group"]');
    await expect(groups).toHaveCount(3);
    // Each group is named by its eyebrow heading.
    await expect(page.locator('.article-actions .action-group > .eyebrow')).toHaveText(['Article', 'Download', 'Moderation']);
    for (const id of ['actions-article', 'actions-download', 'actions-moderation']) await expect(page.locator(`[aria-labelledby="${id}"]`)).toHaveAttribute('role', 'group');
    await expect(page.getByRole('group', { name: 'Article' }).getByRole('link')).toHaveText(['Revision history', 'Edit article']);
    await expect(page.getByRole('group', { name: 'Download' }).getByRole('button')).toHaveText(['Markdown', 'PDF']);
    await expect(page.getByRole('group', { name: 'Moderation' }).getByRole('button')).toHaveText(['Pinned', 'Verified', 'Protected', 'Delete']);
    await expectAccessible(page, 'article actions');

    await page.setViewportSize({ width: 375, height: 800 });
    const buttons = page.getByRole('group', { name: 'Moderation' }).getByRole('button');
    const boxes = await Promise.all((await buttons.all()).map((button) => button.boundingBox()));
    for (const box of boxes) expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(Math.abs(boxes[0]!.width - boxes[1]!.width)).toBeLessThan(1);
    expect(Math.abs(boxes[0]!.y - boxes[1]!.y)).toBeLessThan(1);
    expect(boxes[2]!.y).toBeGreaterThan(boxes[0]!.y);
    await expectNoHorizontalScroll(page, 'article actions at 375 px');
  });
});

test.describe('header (3.1.0)', () => {
  test.use({ storageState: auth.moderator });

  test('shows who wrote and edited it on one line, and the status beside the tags', async ({ browser, page }) => {
    const tag = await createTag(page.request, `Header tag ${Date.now()}`);
    const context = await browser.newContext({ storageState: auth.moderator });
    const article = await createArticle(context.request, { title: 'Header layout guide', tagIds: [tag.id] });
    await context.close();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/?article=${article.id}`);
    const audit = page.locator('dl.audit-line');
    await expect(audit.locator('dt')).toHaveText(['Created by', 'Last edited by']);
    await expect(audit.locator('time')).toHaveCount(2);
    await expect(audit.locator('time').first()).toHaveAttribute('datetime', article.createdAt);
    const line = (await audit.boundingBox())!;
    const text = (await audit.locator('dd').first().boundingBox())!;
    expect(line.height, 'one line on a wide screen').toBeLessThan(text.height * 1.8);

    const chip = (await page.locator('.article-status .status-chip').first().boundingBox())!;
    const tagChip = (await page.locator('.article-meta-row .tag-list > *').first().boundingBox())!;
    expect(Math.abs((chip.y + chip.height / 2) - (tagChip.y + tagChip.height / 2)), 'chips and tags share a row').toBeLessThan(4);

    await page.setViewportSize({ width: 300, height: 800 });
    await preferences(page, { fontScale: '2' });
    await page.reload();
    await expect(audit.locator('time')).toHaveCount(2);
    await expectNoHorizontalScroll(page, 'article header at 300 px and 2× text');
    await page.request.delete(`/api/member/tags/${tag.id}`, { headers: csrf });
  });
});

test.describe('the Contents toggle (3.1.0)', () => {
  test.use({ storageState: auth.moderator });

  const body = `## First steps\n\n${'A paragraph of the guide. '.repeat(40)}\n\n## Last steps\n\n${'Another paragraph. '.repeat(40)}`;

  async function open(page: import('@playwright/test').Page, id: string) {
    await page.goto(`/?article=${id}`);
    const toggle = page.getByRole('complementary', { name: 'Contents' }).getByRole('button', { name: 'Contents' });
    await expect(toggle).toBeVisible();
    return toggle;
  }

  test('closes the sidebar into a strip, gives the article the width, keeps focus and remembers it', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Contents sidebar guide', body);
    await page.setViewportSize({ width: 1280, height: 900 });
    const toggle = await open(page, article.id);
    const list = page.locator('#toc-list');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(toggle).toHaveAttribute('aria-controls', 'toc-list');
    await expect(list.getByRole('link', { name: 'First steps' })).toBeVisible();
    const before = (await page.locator('.article-body').boundingBox())!.width;

    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(list).toBeHidden();
    await expect(toggle).toBeFocused();
    const after = (await page.locator('.article-body').boundingBox())!.width;
    expect(after - before, 'the article takes the sidebar\'s width').toBeGreaterThan(150);
    await expectAccessible(page, 'closed Contents sidebar');

    await page.reload();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(list.getByRole('link', { name: 'Last steps' })).toBeVisible();
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  test('starts closed above the article on a portrait phone, and is not remembered there', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Contents phone guide', body);
    await page.setViewportSize({ width: 375, height: 800 });
    const toggle = await open(page, article.id);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#toc-list')).toBeHidden();
    await toggle.click();
    await expect(page.locator('#toc-list').getByRole('link', { name: 'First steps' })).toBeVisible();
    const box = (await page.getByRole('complementary', { name: 'Contents' }).boundingBox())!;
    const article_ = (await page.locator('.article-body').boundingBox())!;
    expect(box.y, 'above the article').toBeLessThan(article_.y);
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expectNoHorizontalScroll(page, 'Contents on a phone');
  });

  test('lets the site header scroll away on a short screen, with headings and the sidebar at the top (3.1.0)', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Short screen guide', body);
    await page.setViewportSize({ width: 844, height: 390 });
    const toggle = await open(page, article.id);
    await expect(page.locator('.site-header')).toHaveCSS('position', 'static');
    await toggle.click();
    await page.locator('#toc-list').getByRole('link', { name: 'Last steps' }).click();
    const heading = page.getByRole('heading', { level: 2, name: 'Last steps' });
    await expect(heading).toBeInViewport();
    expect((await heading.boundingBox())!.y, 'only a small margin above the heading').toBeLessThan(40);
    await expect(page.locator('.site-header')).not.toBeInViewport();
    const sidebar = (await page.getByRole('complementary', { name: 'Contents' }).boundingBox())!;
    expect(sidebar.y, 'the sidebar sticks at the top').toBeLessThan(40);

    // A taller window keeps the sticky header.
    await page.setViewportSize({ width: 844, height: 800 });
    await expect(page.locator('.site-header')).toHaveCSS('position', 'sticky');
  });

  test('keeps the opened Contents list at full height above the article on a short, narrow phone (#131 review)', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Contents short phone guide', body);
    await page.setViewportSize({ width: 667, height: 375 });
    const toggle = await open(page, article.id);
    await toggle.click();
    const box = page.getByRole('complementary', { name: 'Contents' });
    await expect(box).toHaveCSS('max-height', 'none');
    expect(await box.evaluate((element) => element.scrollHeight <= element.clientHeight + 1), 'no scroll box inside the page').toBe(true);
  });

  test('starts closed as a sidebar on a short landscape screen', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Contents landscape guide', body);
    await page.setViewportSize({ width: 844, height: 390 });
    const toggle = await open(page, article.id);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.article-layout')).toHaveClass(/toc-collapsed/);
    await toggle.click();
    await expect(page.locator('#toc-list').getByRole('link', { name: 'First steps' })).toBeVisible();
    await expectNoHorizontalScroll(page, 'Contents sidebar on a short screen');
  });
});

test.describe('Top and Back to top (#85)', () => {
  test.use({ storageState: auth.moderator });

  const paragraphs = (count: number) => Array.from({ length: count }, (_, index) => `Paragraph ${index + 1} of the long guide, with enough text to fill a line or two of the page.`).join('\n\n');
  const long = `## First steps\n\n${paragraphs(25)}\n\n## Last steps\n\n${paragraphs(25)}`;

  /** The page reads the article again once the member's session is known, which re-renders it; wait for that read. */
  async function openAsMember(page: import('@playwright/test').Page, id: string) {
    const memberRead = page.waitForResponse((response) => response.url().includes(`/api/member/articles/${id}`));
    await page.goto(`/?article=${id}`);
    await memberRead;
    await expect(page.getByRole('link', { name: 'Edit' })).toBeVisible();
  }

  async function expectAtTitle(page: import('@playwright/test').Page, title: string) {
    const heading = page.getByRole('heading', { level: 1, name: title });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
  }

  test('the Top entry comes first in Contents and returns to the title with focus', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Top link guide', long);
    await openAsMember(page, article.id);
    const contents = page.getByRole('complementary', { name: 'Contents' });
    await expect(contents.getByRole('link')).toHaveText(['Top', 'First steps', 'Last steps']);
    await expectAccessible(page, 'article page with Top and Back to top');

    await contents.getByRole('link', { name: 'Last steps' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Top link guide' })).not.toBeInViewport();
    // From the keyboard: the sticky Contents box is still in view at this width.
    await contents.getByRole('link', { name: 'Top' }).focus();
    await page.keyboard.press('Enter');
    await expectAtTitle(page, 'Top link guide');
  });

  for (const { width, scale } of [{ width: 1280, scale: '1' }, { width: 760, scale: '1' }, { width: 520, scale: '1' }, { width: 300, scale: '2' }]) {
    test(`Back to top ends a long article at ${width} px with ${scale}× text`, async ({ browser, page }) => {
      const article = await newArticle(browser, `Back to top ${width}`, long);
      await page.setViewportSize({ width, height: 800 });
      await preferences(page, { fontScale: scale });
      await openAsMember(page, article.id);
      const back = page.getByRole('link', { name: 'Back to top' });
      await back.scrollIntoViewIfNeeded();
      await expect(page.getByRole('heading', { level: 1 })).not.toBeInViewport();
      await expectNoHorizontalScroll(page, `article at ${width} px`);
      await back.click();
      await expectAtTitle(page, `Back to top ${width}`);
    });
  }

  test('Back to top also ends an article without headings, which has no Contents box', async ({ browser, page }) => {
    const article = await newArticle(browser, 'No headings guide', paragraphs(40));
    await page.setViewportSize({ width: 390, height: 800 });
    await openAsMember(page, article.id);
    await expect(page.getByRole('complementary', { name: 'Contents' })).toHaveCount(0);
    const back = page.getByRole('link', { name: 'Back to top' });
    await back.scrollIntoViewIfNeeded();
    await back.click();
    await expectAtTitle(page, 'No headings guide');
  });
});

test.describe('Share (#78)', () => {
  test('copies the permanent link, which still opens the article after its title changes', async ({ browser }) => {
    const article = await newArticle(browser, 'Shared Portal Guide');
    const context = await browser.newContext({ storageState: auth.editor, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    // A signed-in member's page reads the article again once the session is known; wait for that read.
    const memberRead = page.waitForResponse((response) => response.url().includes(`/api/member/articles/${article.id}`));
    await page.goto(`/?article=${article.id}#portal-guide`);
    await memberRead;
    await expect(page.getByRole('link', { name: 'Edit' })).toBeVisible();
    const opener = page.getByRole('button', { name: 'Share', exact: true });
    await expectDialogBehaviour(page, opener, 'Share this article');

    await opener.click();
    const dialog = page.getByRole('dialog', { name: 'Share this article' });
    const field = dialog.getByRole('textbox', { name: 'Link' });
    const origin = new URL(page.url()).origin;
    const link = `${origin}/?article=${article.id}`;
    await expect(field).toHaveValue(link);
    await expect(field).toHaveAttribute('readonly', '');
    await expect(field).toBeFocused();
    await expectAccessible(page, 'Share dialog');
    await dialog.getByRole('button', { name: 'Copy link' }).click();
    await expect(dialog.getByRole('status')).toHaveText('Link copied.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();

    // A new title, new content and a new visibility (Editors read Internal): the link still opens the same article.
    const response = await context.request.put(`/api/member/articles/${article.id}`, {
      headers: csrf,
      data: { title: 'Renamed Portal Guide', content: 'Renamed guidance for every traveller of the Alliance.', tagIds: [], visibility: 'Internal', version: article.version },
    });
    expect(response.status(), await response.text()).toBe(200);
    await page.goto(link);
    await expect(page.getByRole('heading', { level: 1, name: 'Renamed Portal Guide' })).toBeVisible();
    await context.close();
  });

  test('is offered to visitors, and selects the link where copying is not allowed', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Visitor Shared Guide');
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) } });
    });
    await page.goto(`/?article=${article.id}`);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Share this article' });
    await dialog.getByRole('button', { name: 'Copy link' }).click();
    await expect(dialog.getByRole('status')).toHaveText('The link could not be copied. Select it and copy it yourself.');
    const field = dialog.getByRole('textbox', { name: 'Link' });
    await expect(field).toBeFocused();
    expect(await field.evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0))).toBe(`${new URL(page.url()).origin}/?article=${article.id}`);
  });

  test('offers the system share sheet where the browser has one', async ({ browser, page }) => {
    const article = await newArticle(browser, 'System Shared Guide');
    await page.addInitScript(() => {
      const calls: ShareData[] = [];
      Object.defineProperty(window, 'shareCalls', { value: calls });
      Object.defineProperty(navigator, 'share', { configurable: true, value: (data: ShareData) => { calls.push(data); return Promise.resolve(); } });
    });
    await page.goto(`/?article=${article.id}`);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await page.getByRole('dialog', { name: 'Share this article' }).getByRole('button', { name: 'Share with…' }).click();
    expect(await page.evaluate(() => (window as unknown as { shareCalls: ShareData[] }).shareCalls)).toEqual([
      { title: 'System Shared Guide', url: `${new URL(page.url()).origin}/?article=${article.id}` },
    ]);
  });

  test('has no Share with… button where the browser has no share sheet, and fits at 300 px with 2× text', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Narrow Shared Guide');
    await page.addInitScript(() => { Object.defineProperty(navigator, 'share', { configurable: true, value: undefined }); });
    await page.setViewportSize({ width: 300, height: 700 });
    await preferences(page, { fontScale: '2' });
    await page.goto(`/?article=${article.id}`);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Share this article' });
    await expect(dialog.getByRole('button', { name: 'Copy link' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Share with…' })).toHaveCount(0);
    await expectNoHorizontalScroll(page, 'Share dialog at 300 px, 2× text');
  });
});
