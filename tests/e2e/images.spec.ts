import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';
import { auth, createArticle, csrf, editor, expectAccessible, expectDialogBehaviour, expectNoHorizontalScroll } from './fixtures';

/**
 * My images (spec UPL-5, MEM-8): the Editor's own uploads, opened from the account dialog, with the Unused only
 * filter and Delete behind a confirmation; an image another member's article uses stays, and the Admin's
 * `uploads.membersManage` closes the page. Each test uploads its own images.
 */

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');

test.use({ storageState: auth.editor });

async function upload(request: APIRequestContext, name: string, mimeType: string, buffer: Buffer) {
  const response = await request.post('/api/member/images', { headers: csrf, multipart: { image: { name, mimeType, buffer } } });
  expect(response.status(), await response.text()).toBe(201);
  return response.json() as Promise<{ id: string; url: string }>;
}

async function setMembersManage(browser: Browser, value: boolean) {
  const context = await browser.newContext({ storageState: auth.admin });
  const response = await context.request.put('/api/admin/settings', { headers: csrf, data: { values: { 'uploads.membersManage': value } } });
  expect(response.status(), await response.text()).toBe(200);
  await context.close();
}

test('lists the member\'s images from the account dialog, filters unused ones, and deletes one after confirming', async ({ page }) => {
  const used = await upload(page.request, 'portal.png', 'image/png', png);
  const article = await createArticle(page.request, { title: `My images article ${Date.now()}`, content: `![The portal](${used.url})\n\nField notes from the portal.` });
  const unused = await upload(page.request, 'glyph.gif', 'image/gif', gif);

  await page.goto('/');
  await page.getByRole('button', { name: `${editor.username} · Editor` }).click();
  await page.getByRole('dialog', { name: 'Account' }).getByRole('link', { name: 'My images' }).click();
  await expect(page).toHaveURL(/\?view=images$/);
  await expect(page.getByRole('heading', { level: 1, name: 'My images' })).toBeVisible();

  const items = page.locator('.my-images-item');
  const usedItem = items.filter({ has: page.getByRole('link', { name: article.title }) });
  await expect(usedItem.getByRole('img')).toHaveAttribute('src', `/api/images/${used.id}`);
  await expect(usedItem.getByRole('img')).toHaveAttribute('alt', /^PNG image, /);
  await expect(usedItem.getByRole('link', { name: article.title })).toHaveAttribute('href', `/?article=${article.id}`);
  const unusedItem = items.filter({ has: page.locator(`img[src="/api/images/${unused.id}"]`) });
  await expect(unusedItem).toContainText('Unused.');
  await expectAccessible(page, 'My images');
  await expectNoHorizontalScroll(page, 'My images');

  await page.getByLabel('Unused only').check();
  await expect(usedItem).toHaveCount(0);
  await expect(unusedItem).toHaveCount(1);
  await page.getByLabel('Unused only').uncheck();

  // A11Y-2: the confirmation; the image goes, the article keeps its text.
  await expectDialogBehaviour(page, usedItem.getByRole('button', { name: 'Delete' }), 'Delete this image?', 'alertdialog');
  await usedItem.getByRole('button', { name: 'Delete' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete this image?' });
  await expect(confirm).toContainText('keep their text');
  await confirm.getByRole('button', { name: 'Delete image' }).press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'The image was deleted.' })).toBeVisible();
  await expect(usedItem).toHaveCount(0);
  // The reload removed the Delete button that opened the dialog, so focus goes to the list heading, not <body>.
  await expect(page.getByRole('heading', { level: 2, name: 'Images you uploaded' })).toBeFocused();
  await page.goto(`/?article=${article.id}`);
  await expect(page.getByRole('main')).toContainText('Field notes from the portal.');
});

test('shows a failed load once, without the loading text or the previous filter\'s list', async ({ page }) => {
  const unused = await upload(page.request, 'glyph.gif', 'image/gif', gif);
  const used = await upload(page.request, 'portal.png', 'image/png', png);
  await createArticle(page.request, { title: `Failed load article ${Date.now()}`, content: `![The portal](${used.url})` });
  // The server cannot fail on demand: the loads named in `failing` answer 500, once each.
  const failing = new Set(['all']);
  await page.route(/\/api\/member\/images(\?|$)/, (route) => {
    const kind = new URL(route.request().url()).searchParams.has('unused') ? 'unused' : 'all';
    if (!failing.delete(kind)) return route.fallback();
    return route.fulfill({ status: 500, json: { error: 'internal', message: 'Internal server error.' } });
  });
  const alert = page.getByRole('alert');
  const loading = page.getByText('Loading your images…');
  const usedImage = page.locator(`img[src="/api/images/${used.id}"]`);
  const unusedImage = page.locator(`img[src="/api/images/${unused.id}"]`);

  await page.goto('/?view=images');
  await expect(alert).toHaveText('Something went wrong on the server. Try again later.');
  await expect(loading).toHaveCount(0);
  // Unused only then loads its list, and the old alert goes.
  await page.getByLabel('Unused only').check();
  await expect(unusedImage).toBeVisible();
  await expect(alert).toHaveCount(0);
  await page.getByLabel('Unused only').uncheck();
  await expect(usedImage).toBeVisible();
  // The filter's own load fails: the unfiltered list does not stay under the ticked filter.
  failing.add('unused');
  await page.getByLabel('Unused only').check();
  await expect(alert).toHaveText('Something went wrong on the server. Try again later.');
  await expect(usedImage).toHaveCount(0);
  await expect(loading).toHaveCount(0);
  await page.getByLabel('Unused only').uncheck();
  await page.getByLabel('Unused only').check();
  await expect(unusedImage).toBeVisible();
  await expect(usedImage).toHaveCount(0);
  await expect(alert).toHaveCount(0);
});

test('drops a page of the unfiltered list that arrives after Unused only was ticked', async ({ page }) => {
  const unused = await upload(page.request, 'glyph.gif', 'image/gif', gif);
  // A second page needs more than 50 uploads, so the unfiltered first page gets a cursor, and its second page,
  // one used image, is held until the filtered list is shown.
  const stale = {
    id: crypto.randomUUID(), mimeType: 'image/png', sizeBytes: 68, createdAt: new Date(0).toISOString(), unusedSince: null, inUse: true,
    uses: [{ targetType: 'article', targetId: crypto.randomUUID(), title: 'Stale page article', url: '/?article=stale' }],
  };
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/api\/member\/images(\?|$)/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('cursor') === 'stale-cursor') {
      await held;
      return route.fulfill({ json: { items: [stale], nextCursor: 'after-stale' } });
    }
    if (url.searchParams.has('unused')) return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...(await response.json()), nextCursor: 'stale-cursor' } });
  });
  await page.goto('/?view=images');
  await page.getByRole('button', { name: 'Load more' }).click();
  await page.getByLabel('Unused only').check();
  await expect(page.locator(`img[src="/api/images/${unused.id}"]`)).toBeVisible();
  const stalePage = page.waitForResponse((response) => response.url().includes('cursor=stale-cursor'));
  release();
  await (await stalePage).finished();
  // Two frames after the answer is read, React has rendered whatever it did with it.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator(`img[src="/api/images/${unused.id}"]`)).toBeVisible();
  await expect(page.getByText('Stale page article')).toHaveCount(0);
});

test('keeps an image that another member\'s article uses, and explains why', async ({ browser, page }) => {
  const moderator = await browser.newContext({ storageState: auth.moderator });
  const theirs = await createArticle(moderator.request, { title: `Another member's article ${Date.now()}` });
  await moderator.close();
  const image = await upload(page.request, 'portal.png', 'image/png', png);
  // The Editor adds their image to the Moderator's article.
  const saved = await page.request.put(`/api/member/articles/${theirs.id}`, {
    headers: csrf,
    data: { title: theirs.title, content: `![The portal](${image.url})\n\nAdded by the Editor.`, tagIds: [], visibility: 'Public', version: theirs.version },
  });
  expect(saved.status(), await saved.text()).toBe(200);

  await page.goto('/?view=images');
  const item = page.locator('.my-images-item').filter({ has: page.getByRole('link', { name: theirs.title }) });
  await item.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog', { name: 'Delete this image?' }).getByRole('button', { name: 'Delete image' }).click();
  await expect(page.getByRole('alert')).toHaveText('An article another member created uses this image. Only the Admin can delete it.');
  await expect(item).toHaveCount(1);
});

test('explains a save the server refuses for another member\'s image, from the not_allowed reason (SEC-9, #120)', async ({ browser, page }) => {
  const moderator = await browser.newContext({ storageState: auth.moderator });
  const theirs = await upload(moderator.request, 'portal.png', 'image/png', png);
  await createArticle(moderator.request, { title: `The Moderator's image ${Date.now()}`, content: `![The portal](${theirs.url})\n\nThe Moderator's notes.` });
  await moderator.close();

  await page.goto('/?view=new');
  await page.getByLabel('Title').fill(`Copied image ${Date.now()}`);
  await page.getByRole('textbox', { name: /markdown source/i }).fill(`![The portal](${theirs.url})\n\nAn address copied from another article.`);
  await page.getByRole('button', { name: 'Save article' }).click();
  const answer = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/member/articles');
  await page.getByRole('button', { name: 'Confirm save' }).click();
  const body = await (await answer).json() as { fields: Array<{ field: string; code: string; params?: object }> };
  expect(body.fields.map(({ field, code, params }) => ({ field, code, params }))).toEqual([{ field: 'content', code: 'not_allowed', params: { reason: 'image_unavailable' } }]);
  const message = 'Content shows an image from another article or member, or one that no longer exists. Upload the image again.';
  await expect(page.locator('.error-summary')).toBeFocused();
  await expect(page.locator('.error-summary').getByRole('link', { name: message })).toBeVisible();
  await expect(page.locator('#content-error')).toHaveText(message);
});

test('has no link and a closed page while the Admin has switched My images off', async ({ browser, page }) => {
  await setMembersManage(browser, false);
  try {
    await page.goto('/');
    await page.getByRole('button', { name: `${editor.username} · Editor` }).click();
    await expect(page.getByRole('dialog', { name: 'Account' }).getByRole('link', { name: 'My images' })).toHaveCount(0);
    await page.goto('/?view=images');
    await expect(page.getByText('The Admin has switched My images off.')).toBeVisible();
    await expect(page.locator('.my-images-item')).toHaveCount(0);
  } finally {
    await setMembersManage(browser, true);
  }
});
