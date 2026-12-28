import type { Page } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  signIn,
  test,
  withAuthenticator,
} from './fixtures';

// Signing in a new device by approving it on one that is signed in (ADR-0010 §4). The new device is a
// browser of its own, from another network.

const flags = { 'sign-in': true, passkeys: true };

/** The code the new device shows, once it is asked for one. */
async function showCode(page: Page) {
  await page.goto('/sign-in');
  await page.getByRole('link', { name: 'Sign in with another device' }).click();
  await page.getByRole('button', { name: 'Show a code' }).click();
  await expect(page.getByRole('img', { name: 'QR code' })).toBeVisible();
  await expect(page).toHaveTitle('Your code to sign in · Householdr');
  return (await page.getByRole('code').textContent()) ?? '';
}

test('a new device shows a code, is approved by it, and says which account it is in', async ({
  page,
  context,
  baseURL,
  browser,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await signIn(page, account);
  const laptop = await deviceOf(browser, 'laptop', flags);
  const asking = await laptop.newPage();
  await withAuthenticator(asking);
  const code = await showCode(asking);
  await expectAccessible(asking, 'the code');

  await page.getByRole('link', { name: 'Sign in a new device' }).click();
  await expectAccessible(page, 'asking for the code');
  await page.getByLabel('Code on the new device').fill('AAAA-AAAA');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('region', { name: 'No device found' })).toContainText(
    'No device is waiting with this code.',
  );
  await page.getByLabel('Code on the new device').fill(code.toLowerCase());
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Approve this device?' })).toBeVisible();
  await expect(page.getByRole('code')).toHaveText(code);
  await expect(page.getByText(account.email)).toBeVisible();
  await expectAccessible(page, 'the device that asks');
  await page.getByRole('button', { name: 'Approve this device' }).click();
  await expect(page.getByRole('heading', { name: 'Device approved' })).toBeVisible();
  await expectAccessible(page, 'approved');

  // It goes on by itself.
  await expect(asking.getByRole('heading', { name: 'You’re signed in' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(asking.getByText(`the account of ${account.email}`)).toBeVisible();
  await expect(asking.getByRole('link', { name: 'Add a passkey' })).toBeVisible();
  await expectAccessible(asking, 'signed in');
  await asking.getByRole('button', { name: 'Sign out' }).click();
  await expect(asking).toHaveURL('/sign-in');
  await laptop.close();
});

test('the link of the QR code asks to sign in, and leads back to the device', async ({
  page,
  context,
  baseURL,
  browser,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  const laptop = await deviceOf(browser, 'laptop', flags);
  const code = await showCode(await laptop.newPage());
  await page.goto(`/approve-device/${code}`);
  // The code has left the address bar (ADR-0017 §4).
  await expect(page).toHaveURL('/sign-in?next=approve-device');
  await page.getByLabel('E-mail address').fill(account.email);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('/approve-device');
  await expect(page.getByRole('code')).toHaveText(code);
  await laptop.close();
});

test('a code replaced by a new one can’t be approved any more, and the page says so', async ({
  page,
  context,
  baseURL,
  browser,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await signIn(page, account);
  const laptop = await deviceOf(browser, 'laptop', flags);
  const asking = await laptop.newPage();
  const code = await showCode(asking);
  await page.goto('/approve-device');
  await page.getByLabel('Code on the new device').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('code')).toHaveText(code);

  await asking.getByRole('button', { name: 'Show a new code' }).click();
  await expect(asking.getByRole('code')).not.toHaveText(code);
  await page.getByRole('button', { name: 'Approve this device' }).click();
  await expect(page.getByRole('region', { name: 'No device found' })).toContainText(
    'No device is waiting with this code.',
  );
  await expect(page.getByLabel('Code on the new device')).toBeVisible();
  await expectAccessible(page, 'the code that was replaced');
  await laptop.close();
});

test('a code that stops working while the page is open takes no one back to the top (UI-7)', async ({
  page,
  context,
  baseURL,
}) => {
  await forceFlags(context, baseURL, flags);
  await showCode(page);
  await page.getByRole('button', { name: 'Show a new code' }).focus();
  // As after its 10 minutes: the browser no longer sends what it waits with.
  await context.clearCookies({ name: /device/ });
  const again = page.getByRole('button', { name: 'Show a code' });
  await expect(again).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
});

test.describe('without JavaScript (PRIN-5)', () => {
  test.use({ javaScriptEnabled: false });

  test('both devices do the same with their buttons', async ({
    page,
    context,
    baseURL,
    browser,
    account,
  }) => {
    await forceFlags(context, baseURL, flags);
    await signIn(page, account);
    const laptop = await deviceOf(browser, 'laptop', flags, { javaScriptEnabled: false });
    const asking = await laptop.newPage();
    const code = await showCode(asking);
    await asking.getByRole('button', { name: 'continue' }).click();
    await expect(asking.getByRole('region', { name: 'Not signed in yet' })).toContainText(
      'This device isn’t approved yet.',
    );
    await page.goto('/approve-device');
    await page.getByLabel('Code on the new device').fill(code);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Approve this device' }).click();
    await expect(page.getByRole('heading', { name: 'Device approved' })).toBeVisible();
    await asking.getByRole('button', { name: 'continue' }).click();
    await expect(asking.getByText(`the account of ${account.email}`)).toBeVisible();
    await laptop.close();
  });
});
