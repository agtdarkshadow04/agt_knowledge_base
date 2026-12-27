import { expect, test } from '@playwright/test';
import { auth, editor, expectAccessible, expectNoHorizontalScroll, moderator, preferences } from './fixtures';

/**
 * The public knowledge base (TEST-6): the article list's filters and cursor
 * paging, article cards, Markdown rendering (SEC-12, SEC-13), the page chrome
 * (UI-7, API-14), and member sign-in (FE-3).
 */

test.describe('article list', () => {
  test('loads the visibility, pin and verification filters from the address and sends them', async ({ page }) => {
    const request = page.waitForRequest((candidate) => new URL(candidate.url()).pathname === '/api/articles');
    await page.goto('/?visibility=public&pinned=pinned&verification=verified');
    const query = new URL((await request).url()).searchParams;
    expect([query.get('visibility'), query.get('pinned'), query.get('verification')]).toEqual(['public', 'pinned', 'verified']);
    await expect(page.getByRole('combobox', { name: 'Pin status' })).toHaveValue('pinned');
    await expect(page.getByRole('combobox', { name: 'Visibility' })).toHaveValue('public');
    await expect(page.getByRole('combobox', { name: 'Verified' })).toHaveValue('verified');
  });

  test('defaults the verification filter to all articles, and loads a numeric AGT visibility filter', async ({ page }) => {
    await page.goto('/');
    // With no filter set, the filters wait in the closed Filters disclosure (3.1.0).
    await page.getByText('Filters', { exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Verified' })).toHaveValue('all');
    const request = page.waitForRequest((candidate) => new URL(candidate.url()).pathname === '/api/articles');
    await page.goto('/?visibility=0');
    expect(new URL((await request).url()).searchParams.get('visibility')).toBe('0');
    await expect(page.getByRole('combobox', { name: 'Visibility' })).toHaveValue('0');
  });

  test('keeps the less used filters in a Filters disclosure that counts them and clears them (3.1.0)', async ({ page }) => {
    await page.goto('/?search=Waypoint');
    const details = page.locator('details.filter-details');
    const summary = details.locator('summary');
    await expect(summary).toHaveText('Filters');
    await expect(details).not.toHaveAttribute('open');
    await expect(page.getByRole('combobox', { name: 'Pin status' })).toBeHidden();
    // Search, Tag and Sort stay in view.
    for (const name of ['Search title and content', 'Tag', 'Sort by']) await expect(page.getByRole(name === 'Search title and content' ? 'textbox' : 'combobox', { name })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);

    // Setting one counts it, from the keyboard too.
    await summary.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('combobox', { name: 'Verified' }).selectOption('verified');
    await expect(summary).toHaveText('Filters (1)');
    await page.getByRole('combobox', { name: 'Pin status' }).selectOption('pinned');
    await expect(summary).toHaveText('Filters (2)');
    await expectAccessible(page, 'open Filters');

    // A link with filters opens the disclosure by itself.
    await page.goto('/?search=Waypoint&protection=protected');
    await expect(details).toHaveAttribute('open', '');
    await expect(summary).toHaveText('Filters (1)');

    // Clear filters keeps the search.
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(summary).toHaveText('Filters');
    await expect(page).toHaveURL(/\?search=Waypoint$/);
    await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);
  });

  test('fits the Filters disclosure at 300 px with the 2× text size', async ({ page }) => {
    await page.setViewportSize({ width: 300, height: 800 });
    await preferences(page, { fontScale: '2' });
    await page.goto('/?pinned=pinned&verification=verified');
    await expect(page.locator('details.filter-details summary')).toHaveText('Filters (2)');
    await expectNoHorizontalScroll(page, 'Filters at 300 px and 2× text');
  });

  test('shows the total, and loads the next page with the cursor (API-8)', async ({ page }) => {
    // Other specs add articles too; the thirteen seeded waypoints are found by their word.
    await page.goto('/?search=Waypoint');
    await expect(page.getByText('Results: 13 · shown: 12')).toBeVisible();
    const next = page.waitForRequest((candidate) => new URL(candidate.url()).searchParams.has('cursor'));
    await page.getByRole('button', { name: 'Load more' }).click();
    const query = new URL((await next).url()).searchParams;
    expect(query.get('limit')).toBe('12');
    await expect(page.getByText('Results: 13 · shown: 13')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Load more' })).toBeHidden();
  });

  test('sorts a search by relevance, pages it, and returns to the previous sort when the search is cleared (#82)', async ({ page }) => {
    await page.goto('/');
    const sort = page.getByRole('combobox', { name: 'Sort by' });
    await expect(sort.getByRole('option', { name: 'Relevance' })).toHaveCount(0);
    const direction = page.getByRole('button', { name: 'Descending' });
    await expect(direction).toBeVisible();

    const search = page.getByRole('textbox', { name: 'Search title and content' });
    await search.fill('Waypoint');
    const request = page.waitForRequest((candidate) => new URL(candidate.url()).searchParams.get('search') === 'Waypoint');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    expect(new URL((await request).url()).searchParams.get('sort')).toBe('relevance');
    await expect(page).toHaveURL(/[?&]sort=relevance/);
    await expect(sort).toHaveValue('relevance');
    // Relevance always lists the best match first: no direction.
    await expect(direction).toBeHidden();
    await expect(page.getByText('Results: 13 · shown: 12')).toBeVisible();
    await page.getByRole('button', { name: 'Load more' }).click();
    await expect(page.getByText('Results: 13 · shown: 13')).toBeVisible();

    // The address keeps it (FE-4).
    await page.reload();
    await expect(sort).toHaveValue('relevance');

    // Clearing the search drops relevance and brings back the default order.
    await search.fill('');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page).not.toHaveURL(/sort=/);
    await expect(sort).toHaveValue('modifiedAt');
    await expect(direction).toBeVisible();

    // A sort the reader picked stays when they search.
    await sort.selectOption('title');
    await search.fill('Waypoint');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page).toHaveURL(/search=Waypoint/);
    await expect(sort).toHaveValue('title');
  });
});

test.describe('as a moderator', () => {
  test.use({ storageState: auth.moderator });

  test('filters by a canonical tag ID instead of free text', async ({ page }) => {
    await page.goto('/');
    const tagFilter = page.getByRole('combobox', { name: 'Tag' });
    await expect(tagFilter).toBeEnabled();
    const request = page.waitForRequest((candidate) => new URL(candidate.url()).searchParams.has('tagId'));
    await tagFilter.selectOption({ label: 'portal' });
    expect(new URL((await request).url()).searchParams.get('tagId')).toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.locator('.article-card')).toHaveCount(1);
  });

  test('shows the status indicators between the title and the excerpt, and labels numeric visibility', async ({ page }) => {
    await page.goto('/?search=Portal&pinned=pinned');
    const card = page.locator('.article-card', { has: page.getByRole('heading', { name: 'Portal Guide', exact: true }) });
    await expect(card.getByText('Internal')).toHaveClass(/visibility-internal/);
    await expect(card.locator('.visibility-eye-icon')).toHaveCount(1);
    await expect(card.getByText('Verified', { exact: true })).toHaveClass(/verified/);
    await expect(card.getByText('Pinned', { exact: true })).toHaveClass(/pinned/);
    await expect(card.getByText('Protected', { exact: true })).toHaveClass(/protected/);
    const order = await card.evaluate((element) => {
      const status = element.querySelector('.article-card-status');
      return [status?.previousElementSibling?.className, status?.nextElementSibling?.className, status?.nextElementSibling?.nextElementSibling?.className];
    });
    expect(order[0]).toContain('article-card-heading');
    expect(order[1]).toContain('excerpt');
    expect(order[2]).toContain('tag-list');
    await page.goto('/?search=Secret');
    await expect(page.locator('.article-card', { hasText: 'Secret Plans' }).getByText('Top Secret')).toHaveClass(/visibility-top-secret/);
  });

  test('shows the Tags link and the Moderator badge', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Manage tags' })).toHaveAttribute('href', '/?view=tags');
    // MEM-8: the account button shows the username and role.
    await expect(page.locator('.identity-badge', { hasText: `${moderator.username} · Moderator` })).toHaveClass(/moderator/);
  });
});

test.describe('as an editor', () => {
  test.use({ storageState: auth.editor });

  test('hides tag management and the Moderator badge', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.identity-badge', { hasText: `${editor.username} · Editor` })).not.toHaveClass(/moderator/);
    await expect(page.getByRole('link', { name: /tags/i })).toHaveCount(0);
  });
});

test.describe('Markdown (SEC-12, SEC-13)', () => {
  test.use({ storageState: auth.moderator });

  test('shows raw HTML as text, drops unsafe URLs, and gives headings the table of contents ids', async ({ page }) => {
    await page.route(/\/api\/member\/articles\/[0-9a-f-]{36}$/, async (route) => {
      const response = await route.fetch();
      const article = await response.json() as Record<string, unknown>;
      article.content = [
        '# Portal Guide', '', 'Hello <b onclick="x()">bold</b>', '', '<script>alert(1)</script>', '',
        '[bad](javascript:alert(1)) ![pixel](data:image/png;base64,AAAA)', '',
        '[out](https://example.org) [in](#steps)', '', '![Portal map](https://example.org/map.png)', '',
        '## Steps', '', '## Steps',
      ].join('\n');
      await route.fulfill({ response, json: article });
    });
    await page.route('https://example.org/map.png', (route) => route.abort());
    await page.goto('/');
    await page.getByRole('link', { name: 'Portal Guide' }).first().click();
    const body = page.locator('.article-body');
    await expect(body).toContainText('<b onclick="x()">bold</b>');
    await expect(body).toContainText('<script>alert(1)</script>');
    expect(await body.locator('b, script').count()).toBe(0);
    expect(await body.getByRole('link', { name: 'bad' }).getAttribute('href') ?? '').toBe('');
    await expect(body.locator('img[src^="data:"]')).toHaveCount(0);
    const external = body.getByRole('link', { name: 'out' });
    await expect(external).toHaveAttribute('target', '_blank');
    await expect(external).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(body.getByRole('link', { name: 'in' })).not.toHaveAttribute('target');
    await expect(body.getByRole('img', { name: 'Portal map' })).toHaveText('[Image: Portal map]');
    expect(await body.locator('h1, h2').evaluateAll((headings) => headings.map((heading) => heading.id))).toEqual(['portal-guide', 'steps', 'steps-2']);
  });

  test('loads external images lazily without a referrer', async ({ page }) => {
    await page.route(/\/api\/member\/articles\/[0-9a-f-]{36}$/, async (route) => {
      const response = await route.fetch();
      const article = await response.json() as Record<string, unknown>;
      article.content = '# Map\n\n![Portal map](https://example.org/map.png)';
      await route.fulfill({ response, json: article });
    });
    await page.route('https://example.org/map.png', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' }));
    await page.goto('/');
    await page.getByRole('link', { name: 'Portal Guide' }).first().click();
    const image = page.locator('img[alt="Portal map"]');
    await expect(image).toHaveAttribute('loading', 'lazy');
    await expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
  });
});

test.describe('page chrome (UI-7)', () => {
  test('shows the brand lockup, a support link, and labelled icon buttons', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.brand-name')).toHaveText('Alliance of Galactic Travellers');
    await expect(page.locator('img.brand-logo')).toHaveAttribute('src', '/AgtOfficialLogo.webp');
    await expect(page.locator('img.brand-logo')).toHaveAttribute('aria-hidden', 'true');
    await expect(page.getByRole('link', { name: 'Support' })).toHaveAttribute('href', 'https://www.nms-agt.com/support');
    for (const button of await page.locator('.header-actions .button-icon').all()) {
      const label = await button.getAttribute('aria-label');
      expect(label).toBeTruthy();
      expect(await button.getAttribute('title')).toBe(label);
    }
  });

  for (const [who, state] of [['visitors', undefined], ['editors', auth.editor], ['moderators', auth.moderator]] as const) {
    test(`never links ${who} to the admin panel or an API reference (API-14)`, async ({ browser }) => {
      const context = await browser.newContext(state ? { storageState: state } : {});
      const page = await context.newPage();
      await page.goto('/');
      await expect(page.locator('main')).toBeVisible();
      await expect(page.locator('a[href^="/admin"]')).toHaveCount(0);
      await expect(page.locator('a[href^="/api"]')).toHaveCount(0);
      await expect(page.getByRole('link', { name: /API reference|admin/i })).toHaveCount(0);
      await context.close();
    });
  }
});

test.describe('member sign-in (FE-3)', () => {
  test('describes local credentials, signs in, returns to the requested page, and keeps nothing in localStorage', async ({ page }) => {
    await page.goto(`/?view=login&next=${encodeURIComponent('/?view=new')}`);
    await expect(page.getByText(/AGT Knowledge Base account/)).toBeVisible();
    await expect(page.getByText(/cognito/i)).toHaveCount(0);
    await page.getByLabel('Username or email').fill(editor.username);
    await page.getByLabel('Password', { exact: true }).fill(editor.password);
    await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/\?view=new$/);
    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key !== 'agt_knowledge_base_settings'))).toEqual([]);
    // The session is the HttpOnly cookie, which survives a reload.
    await page.reload();
    // Sign out is in the account dialog (MEM-8).
    await page.getByRole('button', { name: `${editor.username} · Editor` }).click();
    await page.getByRole('dialog', { name: 'Account' }).getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  });

  test('never returns to another site after signing in', async ({ page }) => {
    await page.goto(`/?view=login&next=${encodeURIComponent('https://evil.example/')}`);
    await expect(page).toHaveURL(/\/\?view=login$/);
    await page.getByLabel('Username or email').fill(editor.username);
    await page.getByLabel('Password', { exact: true }).fill(editor.password);
    await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
  });

  test('shows the sign-in error and stays on the page', async ({ page }) => {
    await page.goto('/?view=login');
    await page.getByLabel('Username or email').fill(editor.username);
    await page.getByLabel('Password', { exact: true }).fill('Wrong-password-1!');
    await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText('The username or password is wrong.');
    await expect(page.getByRole('main').getByRole('button', { name: 'Sign in' })).toBeEnabled();
    await expect(page).toHaveURL(/view=login/);
  });

  test('signs out locally even when the logout request fails', async ({ browser }) => {
    const context = await browser.newContext({ storageState: auth.editor });
    const page = await context.newPage();
    await page.route('**/api/member/logout', (route) => route.abort());
    await page.goto('/');
    await page.getByRole('button', { name: `${editor.username} · Editor` }).click();
    await page.getByRole('dialog', { name: 'Account' }).getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await context.close();
  });
});

test.describe('site header (3.1.0)', () => {
  test.use({ storageState: auth.moderator });

  /** Whether the header's controls sit on the brand's line, in one row. */
  async function headerOnOneLine(page: import('@playwright/test').Page) {
    return page.evaluate(() => {
      const brand = document.querySelector<HTMLElement>('.brand')!;
      const nav = document.querySelector<HTMLElement>('.header-actions')!;
      const tallest = Math.max(...[...nav.children].map((child) => (child as HTMLElement).offsetHeight));
      return nav.offsetTop <= brand.offsetTop + brand.offsetHeight / 2 && nav.offsetHeight <= tallest * 1.5;
    });
  }

  test('labels the buttons where they fit, keeps icons where they do not, and never wraps', async ({ page }) => {
    const header = page.locator('.site-header');
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto('/');
    await expect(header.getByRole('link', { name: 'Browse articles' })).toHaveText('Browse articles');
    await expect(header.getByRole('link', { name: 'Manage tags' })).toHaveText('Manage tags');
    await expect(header.getByRole('button', { name: 'Settings', exact: true })).toHaveText('Settings');
    // Sign out is in the account dialog only (MEM-8).
    await expect(header.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
    expect(await headerOnOneLine(page)).toBe(true);
    await expectAccessible(page, 'labelled header');

    await page.setViewportSize({ width: 900, height: 900 });
    await expect(header.getByRole('link', { name: 'Browse articles' })).toHaveText('');
    await expect(header.getByRole('link', { name: 'Browse articles' })).toHaveAttribute('title', 'Browse articles');
    expect(await headerOnOneLine(page)).toBe(true);
    // Labels come back once the window is wider again.
    await page.setViewportSize({ width: 1600, height: 900 });
    await expect(header.getByRole('link', { name: 'Browse articles' })).toHaveText('Browse articles');

    for (const { language, fontScale } of [{ language: 'en', fontScale: '2' }, { language: 'fr', fontScale: '1' }, { language: 'fr', fontScale: '2' }]) {
      await preferences(page, { language, fontScale });
      for (const width of [1600, 1280, 1024, 800]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/');
        await expect(page.locator('.header-actions > *').first()).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        // Once the fonts have loaded, labels never make the header wrap. (At 2× text even the icons need two lines
        // below about 1,350 px, as before 3.1.0.)
        await expect.poll(async () => await page.locator('.header-nav-button').count() === 0 || await headerOnOneLine(page),
          `${language} at ${fontScale}× text, ${width} px`).toBe(true);
        if (fontScale === '1' && width === 1600) await expect(page.locator('.header-nav-button').first(), 'labels where they fit').toBeVisible();
      }
    }
  });
});
