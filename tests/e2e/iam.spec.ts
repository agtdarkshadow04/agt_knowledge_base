import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { iamPort } from './environment';
import { auth, expectAccessible, expectNoHorizontalScroll } from './fixtures';

/**
 * AGT sign-in (issue #30) against the fake AGT IAM (`fake-iam.ts`): the Admin
 * switches `iam.enabled` on in the Settings tab, a traveller signs in with
 * their AGT account, the Admin sees them as an AGT member, and switching the
 * setting off signs them out. The tests run in order and leave the setting
 * off, as every other spec expects.
 */

const traveller = { name: 'Vega Ranger', password: 'Vega "Star", +1\\' };

test.describe.configure({ mode: 'serial' });

async function adminPage(browser: Browser) {
  const context = await browser.newContext({ storageState: auth.admin });
  const page = await context.newPage();
  await page.goto('/admin');
  await expect(page.getByRole('tablist')).toBeVisible();
  return page;
}

async function setAgtSignIn(browser: Browser, on: boolean) {
  const page = await adminPage(browser);
  await page.getByRole('tab', { name: 'Settings' }).click();
  const checkbox = page.getByLabel('Let members sign in with their AGT account (AGT IAM)');
  await expect(page.getByText('AGT IAM is configured.')).toBeVisible();
  await checkbox.setChecked(on);
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'The settings were saved.' })).toBeVisible();
  await page.context().close();
}

/** A link to AGT IAM (IAM-10): `iam.baseUrl`, in a new tab, without an opener or referrer. */
async function expectIamLink(link: Locator) {
  await expect(link).toHaveAttribute('href', `http://127.0.0.1:${iamPort}`);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
}

async function chooseAgt(page: Page) {
  // IAM-10: a labelled radio group, Local account first and chosen.
  const group = page.getByRole('group', { name: 'Sign-in method' });
  await expect(group.getByRole('radio')).toHaveCount(2);
  await expect(group.getByRole('radio', { name: 'Local account' })).toBeChecked();
  // The arrow keys move between the choices (A11Y-4).
  await group.getByRole('radio', { name: 'Local account' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(group.getByRole('radio', { name: 'AGT account' })).toBeChecked();
  await expect(group.getByRole('radio', { name: 'AGT account' })).toBeFocused();
}

test.afterAll(async ({ browser }) => {
  // Leave AGT sign-in off for the other specs, whatever happened above.
  const context = await browser.newContext({ storageState: auth.admin });
  await context.request.put('/api/admin/settings', { headers: { 'x-agt-request': '1' }, data: { values: { 'iam.enabled': null } } });
  await context.close();
});

test('shows only the local sign-in while AGT sign-in is off', async ({ page }) => {
  await page.goto('/?view=login');
  await expect(page.getByLabel('Username or email')).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
});

test('signs a traveller in with their AGT account once the Admin switches it on', async ({ browser, page }) => {
  await setAgtSignIn(browser, true);
  await page.goto('/?view=login');
  // The link to AGT IAM belongs to the AGT form only.
  await expect(page.getByText('Forgot your AGT password?')).toHaveCount(0);
  await chooseAgt(page);
  await expect(page.getByText(/AGT IAM checks them/)).toBeVisible();
  // IAM-10: AGT IAM's own site, where travellers reset their AGT password, in a new tab without a referrer.
  await expect(page.getByText('Forgot your AGT password?')).toBeVisible();
  await expectIamLink(page.getByRole('link', { name: 'Reset it at AGT IAM (opens in a new tab)' }));
  await expectAccessible(page, 'AGT sign-in');
  await expectNoHorizontalScroll(page, 'AGT sign-in');

  // Field errors come from the shared validator before anything is sent.
  await page.getByLabel('Traveller Name').fill('A'.repeat(43));
  await page.getByLabel('Password', { exact: true }).fill('x');
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByLabel('Traveller Name')).toHaveAttribute('maxlength', '42');
  // An email address: only AGT IAM decides, and its answer has its own message (IAM-5).
  await page.getByLabel('Traveller Name').fill('vega@example.com');
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Enter your Traveller Name, not an email address.')).toBeVisible();

  await page.getByLabel('Traveller Name').fill(traveller.name);
  await page.getByLabel('Password', { exact: true }).fill('wrong');
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('The username or password is wrong.');

  await page.getByLabel('Password', { exact: true }).fill(traveller.password);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: `${traveller.name} · Moderator` })).toBeVisible();
  // MEM-8: the account button shows the Traveller Name and role, and opens the account dialog.
  await page.getByRole('button', { name: `${traveller.name} · Moderator` }).click();
  const dialog = page.getByRole('dialog', { name: 'Account' });
  await expect(dialog.getByText('AGT account', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Moderator', { exact: true })).toBeVisible();
  // The security level comes from AGT IAM (#70).
  await expect(dialog.getByText('1 – Private', { exact: true })).toBeVisible();
  // IAM-10: the password belongs to the AGT account, so there is no form.
  await expect(dialog.getByText('You signed in with your AGT account: change your password there.')).toBeVisible();
  await expect(dialog.getByLabel('Current password')).toHaveCount(0);
  await expectIamLink(dialog.getByRole('link', { name: 'Change your password at AGT IAM (opens in a new tab)' }));
  await expectAccessible(page, 'AGT member account dialog');
});

test('tells a traveller whose AGT account has no access to the Knowledge Base', async ({ page }) => {
  await page.goto('/?view=login');
  await chooseAgt(page);
  await page.getByLabel('Traveller Name').fill('Locked Out');
  await page.getByLabel('Password', { exact: true }).fill('Locked-Out-1');
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Your AGT account is not authorized for the Knowledge Base. Ask an AGT administrator for access.');
});

test('shows the AGT member to the Admin with only activation and deletion', async ({ browser }) => {
  const page = await adminPage(browser);
  await page.getByLabel('Search', { exact: true }).fill('Vega');
  const card = page.locator('details.admin-user-card', { hasText: traveller.name });
  await card.locator('summary').click();
  await expect(card.getByText('AGT account · Moderator')).toBeVisible();
  await expect(card.getByText('AGT-E2E-1')).toBeVisible();
  await expect(card.getByLabel('Username')).toHaveCount(0);
  await expect(card.getByLabel('New password')).toHaveCount(0);
  // AGT IAM sets the security level: it is shown, but there is no field for it (#70).
  await expect(card.locator('dd', { hasText: '1 – Private' })).toContainText('set by AGT IAM');
  await expect(card.getByLabel('Security level')).toHaveCount(0);
  // The note and the details sit inside the card's padding, as the form below does.
  const cardBox = (await card.boundingBox())!;
  for (const part of [card.getByText(/signs in with their AGT account/), card.locator('dl')]) {
    const box = (await part.boundingBox())!;
    expect(box.x - cardBox.x, 'left padding').toBeGreaterThanOrEqual(12);
    expect(cardBox.x + cardBox.width - (box.x + box.width), 'right padding').toBeGreaterThanOrEqual(12);
  }
  await expect(card.getByRole('checkbox', { name: 'Active' })).toBeChecked();
  await expectAccessible(page, 'AGT member in the Members tab');
  await page.context().close();
});

test('signs every AGT member out when the Admin switches AGT sign-in off', async ({ browser, page }) => {
  await page.goto('/?view=login');
  await chooseAgt(page);
  await page.getByLabel('Traveller Name').fill(traveller.name);
  await page.getByLabel('Password', { exact: true }).fill(traveller.password);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: `${traveller.name} · Moderator` })).toBeVisible();

  await setAgtSignIn(browser, false);
  await page.goto('/?view=login');
  await expect(page.getByLabel('Username or email')).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByText('Forgot your AGT password?')).toHaveCount(0);
  const settings = await (await page.request.get('/api/settings/public')).json();
  expect(settings.iam, 'no address of AGT IAM while AGT sign-in is off (IAM-1)').toEqual({ signIn: false });
  await expect(page.getByRole('button', { name: `${traveller.name} · Moderator` })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
});
