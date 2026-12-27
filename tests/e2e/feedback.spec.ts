import { expect, test, type Browser } from '@playwright/test';
import { auth, createArticle, expectAccessible, expectNoHorizontalScroll, preferences } from './fixtures';

/**
 * Article feedback (#88): "Was this helpful?" at the end of an article for
 * members, as Yes and No toggles that can be changed and taken back, and the
 * Moderators' Feedback page with the counts. Each test makes its own article.
 */

test.use({ storageState: auth.editor });

async function moderatorArticle(browser: Browser, title: string, visibility: string | number = 'Internal') {
  const context = await browser.newContext({ storageState: auth.moderator });
  const article = await createArticle(context.request, { title: `${title} ${Date.now()}`, visibility });
  await context.close();
  return article;
}

test('answers Was this helpful?, changes the answer and takes it back (#88)', async ({ browser, page }) => {
  const article = await moderatorArticle(browser, 'Feedback answer guide');
  await page.goto(`/?article=${article.id}`);
  const question = page.getByRole('region', { name: 'Was this helpful?' });
  const yes = question.getByRole('button', { name: 'Yes', exact: true });
  const no = question.getByRole('button', { name: 'No', exact: true });
  await expect(yes).toHaveAttribute('aria-pressed', 'false');
  await expect(no).toHaveAttribute('aria-pressed', 'false');
  await expect(yes).toHaveAccessibleDescription('Select your answer again to take it back.');

  await yes.click();
  await expect(question.getByRole('status')).toHaveText('Thanks for your answer.');
  await expect(yes).toHaveAttribute('aria-pressed', 'true');
  await no.click();
  await expect(no).toHaveAttribute('aria-pressed', 'true');
  await expect(yes).toHaveAttribute('aria-pressed', 'false');
  // Kept after a reload: the server has it.
  await page.reload();
  await expect(no).toHaveAttribute('aria-pressed', 'true');
  // Pressing the chosen answer again takes it back; focus stays on the button.
  await no.focus();
  await page.keyboard.press('Enter');
  await expect(question.getByRole('status')).toHaveText('Your answer was taken back.');
  await expect(no).toHaveAttribute('aria-pressed', 'false');
  await expect(no).toBeFocused();
  const stored = await (await page.request.get(`/api/member/articles/${article.id}/vote`)).json() as { value: string | null };
  expect(stored.value).toBeNull();
  await expectAccessible(page, 'article with the question');
});

test('asks visitors nothing, and never shows counts on the article (#88)', async ({ browser, page }) => {
  const article = await moderatorArticle(browser, 'Feedback visitor guide', 'Public');
  await page.request.put(`/api/member/articles/${article.id}/vote`, { headers: { 'x-agt-request': '1' }, data: { value: 'no' } });
  const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const visitorPage = await visitor.newPage();
  await visitorPage.goto(`/?article=${article.id}`);
  await expect(visitorPage.getByRole('heading', { level: 1, name: article.title })).toBeVisible();
  await expect(visitorPage.getByRole('region', { name: 'Was this helpful?' })).toHaveCount(0);
  await visitor.close();
  // A member sees their own answer, never how many answered.
  await page.goto(`/?article=${article.id}`);
  const question = page.getByRole('region', { name: 'Was this helpful?' });
  await expect(question.getByRole('button', { name: 'No', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(question).not.toContainText(/\d/);
});

test('keeps the question and Back to top usable at 300 px with 2× text (#88)', async ({ browser, page }) => {
  const article = await moderatorArticle(browser, 'Feedback narrow guide');
  await preferences(page, { fontScale: '2' });
  await page.setViewportSize({ width: 300, height: 700 });
  await page.goto(`/?article=${article.id}`);
  const question = page.getByRole('region', { name: 'Was this helpful?' });
  await question.getByRole('button', { name: 'Yes', exact: true }).scrollIntoViewIfNeeded();
  await expect(question.getByRole('button', { name: 'Yes', exact: true })).toBeInViewport();
  await expect(page.getByRole('link', { name: 'Back to top' })).toBeVisible();
  await expectNoHorizontalScroll(page, 'question at 300 px, 2×');
});

test.describe('the Feedback page (#88)', () => {
  test('is offered to Moderators only', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Feedback', exact: true })).toHaveCount(0);
    await page.goto('/?view=feedback');
    await expect(page.getByRole('heading', { level: 1, name: 'Feedback' })).toHaveCount(0);
    expect((await page.request.get('/api/member/feedback')).status()).toBe(403);
  });

  test.describe('as a Moderator', () => {
    test.use({ storageState: auth.moderator });

    test('lists the counts most No first, links each article, and shows no voters', async ({ browser, page }) => {
      const disliked = await createArticle(page.request, { title: `Feedback disliked guide ${Date.now()}`, visibility: 'Internal' });
      const liked = await createArticle(page.request, { title: `Feedback liked guide ${Date.now()}`, visibility: 'Internal' });
      const editorContext = await browser.newContext({ storageState: auth.editor });
      for (const [request, id, value] of [
        [editorContext.request, disliked.id, 'no'], [page.request, disliked.id, 'no'], [editorContext.request, liked.id, 'yes'],
      ] as const) {
        const answered = await request.put(`/api/member/articles/${id}/vote`, { headers: { 'x-agt-request': '1' }, data: { value } });
        expect(answered.status(), await answered.text()).toBe(200);
      }
      await editorContext.close();

      await page.goto('/');
      await page.getByRole('link', { name: 'Feedback', exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Feedback' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Feedback', exact: true })).toHaveAttribute('aria-current', 'page');
      const table = page.getByRole('table', { name: 'Feedback' });
      await expect(table.getByRole('columnheader')).toHaveText(['Article', 'Yes', 'No']);
      const row = (title: string) => table.getByRole('row').filter({ has: page.getByRole('link', { name: title }) });
      await expect(row(disliked.title).getByRole('cell')).toHaveText(['0', '2']);
      await expect(row(liked.title).getByRole('cell')).toHaveText(['1', '0']);
      const titles = await table.getByRole('rowheader').allTextContents();
      expect(titles.indexOf(disliked.title)).toBeLessThan(titles.indexOf(liked.title));
      await expect(table).not.toContainText('Hermes');
      await expect(table).not.toContainText('Apollo');
      await expectAccessible(page, 'Feedback page');

      await row(disliked.title).getByRole('link', { name: disliked.title }).click();
      await expect(page.getByRole('heading', { level: 1, name: disliked.title })).toBeVisible();
    });

    for (const width of [1280, 520, 300]) {
      test(`fits at ${width} px with 2× text`, async ({ page }) => {
        const article = await createArticle(page.request, { title: `Feedback width guide with a long title for wrapping ${width} ${Date.now()}`, visibility: 'Internal' });
        await page.request.put(`/api/member/articles/${article.id}/vote`, { headers: { 'x-agt-request': '1' }, data: { value: 'no' } });
        await preferences(page, { fontScale: '2' });
        await page.setViewportSize({ width, height: 800 });
        await page.goto('/?view=feedback');
        await expect(page.getByRole('link', { name: article.title })).toBeVisible();
        await expectNoHorizontalScroll(page, `Feedback page at ${width} px, 2×`);
      });
    }
  });
});
