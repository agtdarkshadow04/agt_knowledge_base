import { expect, test } from '@playwright/test';
import { auth, csrf, expectAccessible, expectDialogBehaviour, expectNoHorizontalScroll } from './fixtures';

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
  await page.getByLabel('Password').fill(member.password);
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
  await page.getByRole('dialog', { name: 'Account' }).getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();

  await page.goto('/?view=login');
  await page.getByLabel('Username or email').fill(member.username);
  await page.getByLabel('Password').fill(member.next);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: `${member.username} · Editor` })).toBeVisible();
});

test('offers the account as an icon button on a phone (UI-12)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/?view=login');
  await page.getByLabel('Username or email').fill(member.username);
  await page.getByLabel('Password').fill(member.next);
  await page.getByRole('main').getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: `${member.username} · Editor` })).toBeHidden();
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Account' })).toBeVisible();
  await expectNoHorizontalScroll(page, 'account dialog on a phone');
});
