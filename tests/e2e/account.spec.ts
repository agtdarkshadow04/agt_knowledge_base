import { expect, test } from '@playwright/test';
import { auth, csrf, expectAccessible, expectDialogBehaviour, expectNoHorizontalScroll, preferences } from './fixtures';

/**
 * The member's account (spec MEM-8): the account button in the header shows the username and role and opens the
 * account dialog, where a local member changes their own password (MEM-6) and signs out. The test makes its own
 * member, so the shared members' sessions stay as they are, and deletes it afterwards.
 */

const member = { username: 'account-e2e', displayName: 'Account Tester', password: 'Account-Pass-1!', next: 'Account-Pass-2!' };

test.describe.configure({ mode: 'serial' });

let memberId = '';

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: auth.admin });
  const created = await context.request.post('/api/admin/members', {
    headers: csrf,
    data: { username: member.username, displayName: member.displayName, role: 'Editor', password: member.password },
  });
  expect(created.status(), await created.text()).toBe(201);
  memberId = (await created.json()).member.id;
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: auth.admin });
  if (memberId) await context.request.delete(`/api/admin/members/${memberId}`, { headers: csrf });
  await context.close();
});

test('lets a local member change their own password from the account button, then sign out', async ({ page }) => {
  await page.goto('/?view=login');
  await page.getByLabel('Username or email').fill(member.username);
  await page.getByLabel('Password', { exact: true }).fill(member.password);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();

  const opener = page.getByRole('button', { name: `${member.username} · Editor` });
  await expectDialogBehaviour(page, opener, 'Account');
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Account' });
  await expect(dialog.getByText('Local account', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Change password' })).toBeVisible();
  await expectAccessible(page, 'account dialog');
  await expectNoHorizontalScroll(page, 'account dialog');

  // FE-6: the shared rules first, then the server's answer for a wrong current password.
  await dialog.getByLabel('Current password').fill(member.password);
  await dialog.getByLabel('New password', { exact: true }).fill('short');
  await dialog.getByLabel('Confirm new password').fill('short');
  await dialog.getByRole('button', { name: 'Change password' }).click();
  await expect(dialog.getByLabel('New password', { exact: true })).toHaveAttribute('aria-invalid', 'true');

  await dialog.getByLabel('Current password').fill('Wrong-Password-9!');
  await dialog.getByLabel('New password', { exact: true }).fill(member.next);
  await dialog.getByLabel('Confirm new password').fill(member.next);
  await dialog.getByRole('button', { name: 'Change password' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('The username or password is wrong.');

  await dialog.getByLabel('Current password').fill(member.password);
  await dialog.getByRole('button', { name: 'Change password' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Your password was changed. Your other sessions were signed out.');
  await expect(dialog.getByLabel('Current password')).toHaveValue('');

  // The renewed session still works; then Sign out in the dialog ends it.
  await page.reload();
  await page.getByRole('button', { name: `${member.username} · Editor` }).click();
  await page.getByRole('dialog', { name: 'Account' }).getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();

  await page.goto('/?view=login');
  await page.getByLabel('Username or email').fill(member.username);
  await page.getByLabel('Password', { exact: true }).fill(member.next);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: `${member.username} · Editor` })).toBeVisible();
});

test('offers the account as an icon button on a phone (UI-12)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/?view=login');
  await page.getByLabel('Username or email').fill(member.username);
  await page.getByLabel('Password', { exact: true }).fill(member.next);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: `${member.username} · Editor` })).toBeHidden();
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Account' })).toBeVisible();
  await expectNoHorizontalScroll(page, 'account dialog on a phone');
});

test('shows and hides a typed password with the toggle, by mouse and keyboard, and hides it again on submit (#76)', async ({ page }) => {
  await page.goto('/?view=login');
  const password = page.getByLabel('Password', { exact: true });
  const toggle = page.getByRole('button', { name: 'Show password' });
  await password.fill('Typed-Secret-1!');
  await expect(password).toHaveAttribute('type', 'password');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expectAccessible(page, 'sign-in page with the password toggle');

  await toggle.click();
  await expect(password).toHaveAttribute('type', 'text');
  await expect(password).toHaveValue('Typed-Secret-1!');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  // The toggle follows the field in the tab order and works with the keyboard.
  await password.focus();
  await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Space');
  await expect(password).toHaveAttribute('type', 'password');
  await page.keyboard.press('Enter');
  await expect(password).toHaveAttribute('type', 'text');

  // Submitting hides it again, so nothing is stored or shown as plain text afterwards.
  await page.getByLabel('Username or email').fill(member.username);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('The username or password is wrong.');
  await expect(password).toHaveAttribute('type', 'password');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');

  // Every password field has its own toggle: the Admin's sign-in too.
  await page.goto('/admin');
  const adminPassword = page.getByLabel('Password', { exact: true });
  await adminPassword.fill('Admin-Typed-1!');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(adminPassword).toHaveAttribute('type', 'text');
});

test('keeps the password toggle beside its field at 300 px with the 2× text size (UI-12, #76)', async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 740 });
  await preferences(page, { fontScale: '2' });
  await page.goto('/?view=login');
  await expect(page.locator('html')).toHaveAttribute('data-font-scale', '2');
  const field = await page.getByLabel('Password', { exact: true }).boundingBox();
  const toggle = await page.getByRole('button', { name: 'Show password' }).boundingBox();
  expect(field && toggle && toggle.x >= field.x + field.width && Math.abs(toggle.y + toggle.height / 2 - (field.y + field.height / 2)) < 2).toBe(true);
  await expectNoHorizontalScroll(page, 'sign-in with the password toggle at 300 px');
});

test('offers Keep me signed in on this device only while the Admin has switched Remember me on (#79, spec MEM-11)', async ({ browser, page }) => {
  await page.goto('/?view=login');
  await expect(page.getByLabel('Username or email')).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);

  // The Admin switches it on in the Settings tab.
  const adminContext = await browser.newContext({ storageState: auth.admin });
  try {
    const admin = await adminContext.newPage();
    await admin.goto('/admin');
    await admin.getByRole('tab', { name: 'Settings' }).click();
    await admin.getByRole('checkbox', { name: 'Let members choose to stay signed in on a device' }).check();
    await admin.getByLabel(/Days a remembered session lasts/).fill('20');
    await admin.getByRole('button', { name: 'Save settings' }).click();
    await expect(admin.getByRole('status').filter({ hasText: 'The settings were saved.' })).toBeVisible();

    await page.goto('/?view=login');
    const remember = page.getByRole('checkbox', { name: 'Keep me signed in on this device' });
    await expect(remember).not.toBeChecked();
    await expect(remember).toHaveAccessibleDescription(/shared or public device/);
    await expectAccessible(page, 'sign-in with Keep me signed in');
    await page.getByLabel('Username or email').fill(member.username);
    await page.getByLabel('Password', { exact: true }).fill(member.next);
    await remember.check();
    await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('button', { name: `${member.username} · Editor` })).toBeVisible();
    // The cookie outlives the browser: it expires about rememberMeDays from now, not session.ttlHours.
    const cookie = (await page.context().cookies()).find((entry) => entry.name === 'agt_knowledge_base_member_session');
    const days = ((cookie?.expires ?? 0) * 1000 - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(19.9);
    expect(days).toBeLessThanOrEqual(20);

    // It starts unticked on every visit, also at 300 px with the 2× text size (UI-12).
    await page.context().clearCookies();
    await page.setViewportSize({ width: 300, height: 740 });
    await preferences(page, { fontScale: '2' });
    await page.goto('/?view=login');
    await expect(page.getByRole('checkbox', { name: 'Keep me signed in on this device' })).not.toBeChecked();
    await expectNoHorizontalScroll(page, 'sign-in with Keep me signed in at 300 px');
  } finally {
    await adminContext.request.put('/api/admin/settings', { headers: csrf, data: { values: { 'session.rememberMe': null, 'session.rememberMeDays': null } } });
    await adminContext.close();
  }
});

/** A second device: the member signed in through the API in a context of its own. */
async function otherDevice(browser: import('@playwright/test').Browser) {
  const context = await browser.newContext();
  const signedIn = await context.request.post('/api/member/login', { headers: csrf, data: { username: member.username, password: member.next } });
  expect(signedIn.status(), await signedIn.text()).toBe(200);
  return context;
}

test('signs out on all devices from the account dialog, behind a confirmation (#79)', async ({ browser, page }) => {
  const phone = await otherDevice(browser);
  await page.goto('/?view=login');
  await page.getByLabel('Username or email').fill(member.username);
  await page.getByLabel('Password', { exact: true }).fill(member.next);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  const opener = page.getByRole('button', { name: `${member.username} · Editor` });

  // Cancelling keeps every session, and focus goes back to the account button.
  await opener.click();
  await page.getByRole('dialog', { name: 'Account' }).getByRole('button', { name: 'Sign out on all devices' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Sign out on all devices?' });
  await expect(confirm).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Account' })).toBeHidden();
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expectAccessible(page, 'sign out on all devices confirmation');
  await expectNoHorizontalScroll(page, 'sign out on all devices confirmation');
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(opener).toBeFocused();
  expect((await phone.request.get('/api/member/session')).status()).toBe(200);

  await opener.click();
  await page.getByRole('dialog', { name: 'Account' }).getByRole('button', { name: 'Sign out on all devices' }).click();
  await page.getByRole('alertdialog', { name: 'Sign out on all devices?' }).getByRole('button', { name: 'Sign out everywhere' }).click();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  expect((await page.request.get('/api/member/session')).status()).toBe(401);
  expect((await phone.request.get('/api/member/session')).status(), 'the other device is signed out too').toBe(401);
  await phone.close();
});

test('lets the Admin sign a member out on every device without deactivating them (#79)', async ({ browser }) => {
  const phone = await otherDevice(browser);
  const context = await browser.newContext({ storageState: auth.admin });
  const page = await context.newPage();
  await page.goto('/admin');
  const card = page.locator('details.admin-user-card').filter({ hasText: member.displayName });
  await card.locator('summary').click();
  const opener = card.getByRole('button', { name: 'Sign out', exact: true });
  await expectDialogBehaviour(page, opener, `Sign out “${member.displayName}”?`, 'alertdialog');
  await opener.click();
  const confirm = page.getByRole('alertdialog', { name: `Sign out “${member.displayName}”?` });
  await expect(confirm).toContainText('The account stays active');
  await expectAccessible(page, 'the Admin\'s sign-out confirmation');
  await confirm.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'was signed out' })).toHaveText(`“${member.displayName}” was signed out on every device.`);
  expect((await phone.request.get('/api/member/session')).status()).toBe(401);
  await expect(card.locator('.status-pill.active')).toHaveText('Active');
  await phone.close();
  await context.close();
});
