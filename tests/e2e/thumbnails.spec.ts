import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { auth, createArticle, csrf, expectAccessible, expectDialogBehaviour, expectNoHorizontalScroll, preferences } from './fixtures';

/**
 * Article thumbnails (3.1.0 step 2): the editor's Thumbnail field (one of the article's images, an upload the
 * browser crops to 640×360, or none), the save review, the history, and the cards. Each test makes its own article.
 */

test.use({ storageState: auth.editor });

async function upload(request: APIRequestContext, name: string, mimeType: string, buffer: Buffer) {
  const response = await request.post('/api/member/images', { headers: csrf, multipart: { image: { name, mimeType, buffer } } });
  expect(response.status(), await response.text()).toBe(201);
  return response.json() as Promise<{ id: string; url: string }>;
}

/** A `width`×`height` PNG drawn in the page: a red left half, so the crop can be seen. */
async function drawnPng(page: Page, width: number, height: number) {
  const data = await page.evaluate(([w, h]) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#2050c0';
    context.fillRect(0, 0, w, h);
    context.fillStyle = '#e02020';
    context.fillRect(0, 0, w / 2, h);
    return canvas.toDataURL('image/png').split(',')[1];
  }, [width, height]);
  return Buffer.from(data, 'base64');
}

/** The natural size of an image the page can read. */
function imageSize(page: Page, url: string) {
  return page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }, url);
}

test('uploads a thumbnail cropped to 640×360 WebP, saves it, and shows it on the card (3.1.0)', async ({ page }) => {
  const article = await createArticle(page.request, { title: `Thumbnail upload ${Date.now()}` });
  await page.goto(`/?article=${article.id}&view=edit`);
  const field = page.getByRole('group', { name: 'Thumbnail' });
  await expect(field.getByText('No thumbnail')).toBeVisible();
  // Nothing to choose from: the button says why.
  await expect(field.getByRole('button', { name: 'Choose from this article’s images' })).toBeDisabled();
  await expect(field.getByRole('button', { name: 'Choose from this article’s images' })).toHaveAccessibleDescription('Add an image to the content first, or upload one.');

  const square = await drawnPng(page, 900, 900);
  const sent = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/member/images');
  const chooser = page.waitForEvent('filechooser');
  await field.getByRole('button', { name: 'Upload' }).click();
  await (await chooser).setFiles({ name: 'square.png', mimeType: 'image/png', buffer: square });
  // The browser sent its own crop: WebP by its magic bytes (the server's check, SEC-9), not the PNG that was chosen.
  const answer = await (await sent).json() as { mimeType: string; url: string };
  expect(answer.mimeType).toBe('image/webp');
  await expect(page.getByRole('status').filter({ hasText: 'Thumbnail set.' })).toBeVisible();
  const preview = field.getByRole('img', { name: 'Current thumbnail' });
  await expect(preview).toBeVisible();
  const url = await preview.getAttribute('src');
  expect(url).toBe(answer.url);
  expect(await imageSize(page, url!)).toEqual([640, 360]);
  await expectAccessible(page, 'editor with a thumbnail');

  // The save review shows the change; the article's response and history carry it.
  await page.getByRole('button', { name: 'Save article' }).click();
  const review = page.getByRole('dialog', { name: 'Review changes before saving' });
  const row = review.locator('.changed').filter({ has: page.getByText('Thumbnail', { exact: true }) });
  await expect(row.getByText('None')).toBeVisible();
  await expect(row.getByRole('img', { name: 'Thumbnail' })).toHaveAttribute('src', url!);
  await review.getByRole('button', { name: 'Confirm save' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Changes saved.' })).toBeVisible();

  await page.goto(`/?article=${article.id}&view=history`);
  await expect(page.locator('.changed').filter({ has: page.getByText('Thumbnail', { exact: true }) }).getByRole('img', { name: 'Thumbnail' })).toHaveAttribute('src', url!);

  // The card: decorative, lazy, a fixed size; beside the title in rows on a wide screen, above it on a phone.
  await page.goto(`/?search=${encodeURIComponent(article.title)}`);
  const card = page.locator('.article-card').filter({ has: page.getByRole('link', { name: article.title }) });
  const thumbnail = card.locator('img.article-card-thumbnail');
  await expect(thumbnail).toHaveAttribute('src', url!);
  await expect(thumbnail).toHaveAttribute('alt', '');
  await expect(thumbnail).toHaveAttribute('loading', 'lazy');
  await expect(thumbnail).toHaveAttribute('width', '640');
  await expect(thumbnail).toHaveAttribute('height', '360');
  await expectAccessible(page, 'a card with a thumbnail');
});

test('places a card\'s thumbnail beside its title in rows on wide screens and above it on phones (3.1.0)', async ({ page }) => {
  const image = await upload(page.request, 'portal.png', 'image/png', await drawnPng(page, 640, 360));
  const created = await page.request.post('/api/member/articles', {
    headers: csrf,
    data: { title: `Thumbnail layout ${Date.now()}`, content: 'Field notes from a portal with a thumbnail.', tagIds: [], visibility: 'Public', thumbnailImageId: image.id },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { title } = await created.json() as { title: string };
  for (const [width, view, beside] of [[1280, 'rows', true], [1280, 'cards', false], [360, 'rows', false]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await preferences(page, { searchResults: view });
    await page.goto(`/?search=${encodeURIComponent(title)}`);
    const card = page.locator('.article-card').filter({ has: page.getByRole('link', { name: title }) });
    await expect(card.locator('img.article-card-thumbnail')).toBeVisible();
    await expect(card.getByRole('heading', { name: title })).toBeVisible();
    const picture = await card.locator('img.article-card-thumbnail').boundingBox();
    const heading = await card.getByRole('heading', { name: title }).boundingBox();
    expect(picture && heading).toBeTruthy();
    if (beside) expect(picture!.x, `${view} at ${width}: beside the title`).toBeGreaterThan(heading!.x + heading!.width - 1);
    else expect(picture!.y + picture!.height, `${view} at ${width}: above the title`).toBeLessThanOrEqual(heading!.y + 1);
    await expectNoHorizontalScroll(page, `${view} at ${width}`);
  }
});

test('chooses a thumbnail from the article\'s images in a dialog, and removes it (3.1.0)', async ({ page }) => {
  const first = await upload(page.request, 'first.png', 'image/png', await drawnPng(page, 320, 180));
  const second = await upload(page.request, 'second.png', 'image/png', await drawnPng(page, 320, 180));
  const article = await createArticle(page.request, {
    title: `Thumbnail choice ${Date.now()}`,
    content: `Notes about two portals.\n\n![The first portal](${first.url})\n\n![](${second.url})`,
  });
  await page.goto(`/?article=${article.id}&view=edit`);
  const field = page.getByRole('group', { name: 'Thumbnail' });
  const choose = field.getByRole('button', { name: 'Choose from this article’s images' });
  await expectDialogBehaviour(page, choose, 'Choose a thumbnail');
  await choose.click();
  const dialog = page.getByRole('dialog', { name: 'Choose a thumbnail' });
  // Each image by its alt text, or its number without one.
  await expect(dialog.getByRole('button', { name: 'The first portal' })).toHaveAttribute('aria-pressed', 'false');
  await expect(dialog.getByRole('button', { name: 'Image 2' })).toBeVisible();
  await expectAccessible(page, 'thumbnail dialog');
  await dialog.getByRole('button', { name: 'Image 2' }).click();
  await expect(dialog).toBeHidden();
  await expect(choose).toBeFocused();
  await expect(field.getByRole('img', { name: 'Current thumbnail' })).toHaveAttribute('src', second.url);
  await choose.click();
  await expect(dialog.getByRole('button', { name: 'Image 2' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');

  const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === `/api/member/articles/${article.id}`);
  await page.getByRole('button', { name: 'Save article' }).click();
  await page.getByRole('button', { name: 'Confirm save' }).click();
  expect((await (await saved).json() as { thumbnail: string }).thumbnail).toBe(second.url);

  await page.goto(`/?article=${article.id}&view=edit`);
  await field.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Thumbnail removed.' })).toBeVisible();
  await expect(field.getByText('No thumbnail')).toBeVisible();
  const removed = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === `/api/member/articles/${article.id}`);
  await page.getByRole('button', { name: 'Save article' }).click();
  await page.getByRole('button', { name: 'Confirm save' }).click();
  expect((await (await removed).json() as { thumbnail: string | null }).thumbnail).toBeNull();
});

test('says so when the browser cannot read the chosen file, and fits 300 px with 2× text (3.1.0)', async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 800 });
  await preferences(page, { fontScale: '2' });
  await page.goto('/?view=new');
  const field = page.getByRole('group', { name: 'Thumbnail' });
  const chooser = page.waitForEvent('filechooser');
  await field.getByRole('button', { name: 'Upload' }).click();
  await (await chooser).setFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not an image at all') });
  await expect(field.getByRole('alert')).toHaveText('The browser cannot read this image. Choose a PNG, JPEG, WebP or GIF file.');
  await expectNoHorizontalScroll(page, 'Thumbnail field at 300 px, 2× text');
});

test.describe('review fixes (#131)', () => {
  test('holds Save and Confirm save while a thumbnail is still uploading', async ({ page }) => {
    const article = await createArticle(page.request, { title: `Thumbnail held save ${Date.now()}` });
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/member/images', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await held;
      await route.continue();
    });
    await page.goto(`/?article=${article.id}&view=edit`);
    await page.getByLabel('Title').fill(`${article.title} edited`);
    const save = page.getByRole('button', { name: 'Save article' });
    await expect(save).toBeEnabled();
    const field = page.getByRole('group', { name: 'Thumbnail' });
    const chooser = page.waitForEvent('filechooser');
    await field.getByRole('button', { name: 'Upload' }).click();
    await (await chooser).setFiles({ name: 'wide.png', mimeType: 'image/png', buffer: await drawnPng(page, 1280, 720) });
    await expect(page.getByRole('status').filter({ hasText: 'Uploading' })).toBeVisible();
    await expect(save).toBeDisabled();
    release();
    await expect(page.getByRole('status').filter({ hasText: 'Thumbnail set.' })).toBeVisible();
    await expect(save).toBeEnabled();
    await save.click();
    const review = page.getByRole('dialog', { name: 'Review changes' });
    await review.getByRole('button', { name: 'Confirm save' }).click();
    await expect(page.locator('.article-header')).toBeVisible();
    const stored = await (await page.request.get(`/api/member/articles/${article.id}`)).json() as { thumbnail: string | null };
    expect(stored.thumbnail).toMatch(/^\/api\/images\//);
  });

  test('keeps a new article\'s thumbnail when its title is typed and cleared again', async ({ page }) => {
    await page.goto('/?view=new');
    // The settings and the session arrive after the first render; the draft must hold its thumbnail after both.
    await page.waitForLoadState('networkidle');
    const field = page.getByRole('group', { name: 'Thumbnail' });
    const chooser = page.waitForEvent('filechooser');
    await field.getByRole('button', { name: 'Upload' }).click();
    await (await chooser).setFiles({ name: 'wide.png', mimeType: 'image/png', buffer: await drawnPng(page, 1280, 720) });
    await expect(page.getByRole('status').filter({ hasText: 'Thumbnail set.' })).toBeVisible();
    const title = page.getByLabel('Title');
    await title.fill('x');
    await title.fill('');
    await expect(field.getByRole('img', { name: 'Current thumbnail' })).toBeVisible();
    await expect(field.getByText('No thumbnail')).toHaveCount(0);
  });

  test('sends the error summary\'s Thumbnail link to Upload when there is no image to choose (#120)', async ({ page }) => {
    await page.goto('/?view=new');
    const field = page.getByRole('group', { name: 'Thumbnail' });
    const sent = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/member/images');
    const chooser = page.waitForEvent('filechooser');
    await field.getByRole('button', { name: 'Upload' }).click();
    await (await chooser).setFiles({ name: 'wide.png', mimeType: 'image/png', buffer: await drawnPng(page, 1280, 720) });
    const { id } = await (await sent).json() as { id: string };
    await expect(page.getByRole('status').filter({ hasText: 'Thumbnail set.' })).toBeVisible();
    // The upload goes before the save (deleted on My images), so the server refuses the thumbnail.
    expect((await page.request.delete(`/api/member/images/${id}`, { headers: csrf })).status()).toBe(204);
    await page.getByLabel('Title').fill(`Refused thumbnail ${Date.now()}`);
    await page.getByRole('textbox', { name: /markdown source/i }).fill('Text without any image, long enough to save.');
    await page.getByRole('button', { name: 'Save article' }).click();
    const review = page.getByRole('dialog', { name: 'Review changes' });
    // Every valid save opens the review first.
    await review.getByRole('button', { name: 'Confirm save' }).click();
    const summary = page.locator('.error-summary');
    await expect(summary).toBeFocused();
    await summary.getByRole('link', { name: /Thumbnail/ }).click();
    await expect(field.getByRole('button', { name: 'Upload' })).toBeFocused();
  });
});
