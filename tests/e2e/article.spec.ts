import { readFileSync } from 'node:fs';
import { expect, test, type Browser } from '@playwright/test';
import { auth, createArticle, expectAccessible, expectNoHorizontalScroll, preferences, type CreatedArticle } from './fixtures';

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
    await expect(page.getByRole('button', { name: 'Download Markdown source' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Download PDF' })).toHaveCount(0);
    // A preference change applies without reloading the article.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('combobox', { name: 'Article downloads' }).selectOption('true');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Download Markdown source' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Download PDF' })).toBeVisible();
    await context.close();
  });

  test('are never offered to visitors who are not signed in', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Public Download Guide');
    await preferences(page, { allowDownloads: true });
    await page.goto(`/?article=${article.id}`);
    await expect(page.getByText('Created by')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Download Markdown source' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Download PDF' })).toHaveCount(0);
  });

  test('download the unmodified Markdown source, and the PDF at 1× even with a larger text size', async ({ browser }) => {
    const article = await newArticle(browser, 'Portal Guide Export');
    const context = await browser.newContext({ storageState: auth.editor });
    const page = await context.newPage();
    await preferences(page, { allowDownloads: true, fontScale: '2' });
    await page.goto(`/?article=${article.id}`);

    const markdown = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download Markdown source' }).click();
    const file = await markdown;
    expect(file.suggestedFilename()).toBe('Portal Guide Export.md');
    expect(readFileSync(await file.path(), 'utf8')).toBe(content);

    const pdf = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download PDF' }).click();
    const exported = await pdf;
    expect(exported.suggestedFilename()).toBe('Portal Guide Export.pdf');
    expect(readFileSync(await exported.path()).subarray(0, 5).toString()).toBe('%PDF-');
    // The PDF source is built off the page and removed again; the page keeps its own text size.
    await expect(page.locator('.pdf-export')).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-font-scale', '2');
    await expect(page.getByRole('button', { name: 'Download PDF' })).toBeEnabled();
    await context.close();
  });
});

test.describe('moderation', () => {
  test.use({ storageState: auth.moderator });

  test('a Moderator pins and verifies an article', async ({ browser, page }) => {
    const article = await newArticle(browser, 'Moderated Guide');
    await page.goto(`/?article=${article.id}`);
    await expect(page.locator('.article-header').getByText('Public')).toHaveClass(/visibility-public/);
    await page.getByRole('button', { name: 'Pin', exact: true }).click();
    await expect(page.getByText('Pinned', { exact: true })).toHaveClass(/pinned/);
    await expect(page.getByRole('button', { name: 'Unpin' })).toBeVisible();
    await page.getByRole('button', { name: 'Verify', exact: true }).click();
    await expect(page.getByText('Verified', { exact: true })).toHaveClass(/verified/);
    await expect(page.getByRole('button', { name: 'Unverify' })).toBeVisible();
    // The changes are stored, with the version advanced each time (optimistic concurrency).
    const stored = await (await page.request.get(`/api/member/articles/${article.id}`)).json() as { isPinned: boolean; isVerified: boolean; version: number };
    expect(stored).toMatchObject({ isPinned: true, isVerified: true, version: article.version + 2 });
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
