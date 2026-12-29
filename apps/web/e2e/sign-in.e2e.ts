import type { Page } from '@playwright/test';
import { expect, expectAccessible, forceFlags, test, typeSignIn } from './fixtures';
import { accessibilityUrl } from './global-setup';

// Signing in with a password (ADR-0010 §2), while its release flag is off by default (CODE-20).

test('the sign-in page isn’t there while its flag is off', async ({ page }) => {
  const response = await page.goto('/sign-in');
  expect(response?.status()).toBe(404);
});

/** An address without an account, of this test's own, so failures elsewhere don't count. */
const unknownAddress = () => `nobody-${test.info().testId}@example.org`;

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });
    test.beforeEach(async ({ context, baseURL }) => {
      await forceFlags(context, baseURL, { 'sign-in': true });
    });

    test('signs in, with a password manager’s help', async ({ page, context, account }) => {
      await page.goto('/sign-in');
      await expect(page).toHaveTitle('Sign in to Householdr');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to Householdr');
      // What password managers fill in (UI-14).
      await expect(page.getByRole('textbox', { name: 'E-mail address' })).toHaveAttribute(
        'autocomplete',
        'username',
      );
      // One question at a time (ADR-0048).
      await expect(page.getByLabel('Password')).toHaveCount(0);
      // The instance's accessibility statement, also for whoever can't get in (ADR-0011 §9).
      await expect(
        page.getByRole('link', { name: 'Read the accessibility statement (opens in a new tab)' }),
      ).toHaveAttribute('href', accessibilityUrl);
      if (javaScriptEnabled) await expectAccessible(page);
      await page.getByRole('textbox', { name: 'E-mail address' }).fill(account.email);
      await page.keyboard.press('Enter');
      const field = page.getByLabel('Password');
      await expect(field).toBeFocused();
      await expect(field).toHaveAttribute('autocomplete', 'current-password');
      // The address goes with it, for a password manager to fill in and save both.
      const address = page.getByRole('textbox', { name: 'E-mail address' });
      await expect(address).toHaveValue(account.email);
      await expect(address).toHaveAttribute('autocomplete', 'username');
      await expect(page).toHaveURL('/sign-in');
      if (javaScriptEnabled) await expectAccessible(page, 'the password');
      await field.fill(account.password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page).toHaveURL('/security');
      const session = (await context.cookies()).find(
        (cookie) => cookie.name === '__Host-householdr.session_token',
      );
      expect(session).toMatchObject({ path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
    });

    test('says the e-mail address or password is incorrect, and keeps the address', async ({
      page,
    }) => {
      const email = unknownAddress();
      await page.goto('/sign-in');
      await typeSignIn(page, { email, password: 'not the password' });
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      const summary = page.getByRole('region', { name: 'Signing in didn’t work' });
      await expect(summary).toHaveText(/The e-mail address or the password is incorrect\./);
      await expect(summary).toBeFocused();
      await expect(page.getByRole('textbox', { name: 'E-mail address' })).toHaveValue(email);
      if (javaScriptEnabled) await expectAccessible(page, 'signing in failed');
    });

    test('goes back to the e-mail address to change it', async ({ page, account }) => {
      await page.goto('/sign-in');
      await typeSignIn(page, { email: unknownAddress(), password: 'not the password' });
      await page.keyboard.press('Enter');
      const summary = page.getByRole('region', { name: 'Signing in didn’t work' });
      await expect(summary).toBeVisible();
      await page.getByRole('button', { name: 'Change the e-mail address' }).click();
      const address = page.getByRole('textbox', { name: 'E-mail address' });
      await expect(address).toBeFocused();
      await expect(address).toHaveValue(unknownAddress());
      await expect(address).toBeEditable();
      // What went wrong was about the other step.
      await expect(summary).toHaveCount(0);
      await typeSignIn(page, account);
      await expect(summary).toHaveCount(0);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL('/security');
    });

    test('goes back with the browser’s own button', async ({ page, account }) => {
      await page.goto('/forgot-password');
      await page.goto('/sign-in');
      await typeSignIn(page, account);
      await page.goBack();
      await expect(page).toHaveURL('/sign-in');
      await expect(page.getByLabel('Password')).toHaveCount(0);
      await expect(page.getByRole('textbox', { name: 'E-mail address' })).toBeEditable();
      await page.goBack();
      await expect(page).toHaveURL('/forgot-password');
    });
  });
}

/** The sign-in page's first field; its password step has a button that names the address too. */
const addressOn = (page: Page) => page.getByRole('textbox', { name: 'E-mail address' });

test('coming back from another page starts at the e-mail address, and stays there while typing', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true, 'password-reset': true });
  await page.goto('/sign-in');
  await addressOn(page).fill(account.email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page).toHaveURL('/forgot-password');
  await page.goBack();
  await expect(page).toHaveURL('/sign-in');
  await addressOn(page).pressSequentially(account.email);
  await expect(addressOn(page)).toHaveValue(account.email);
  await expect(addressOn(page)).toBeFocused();
  await expect(page.getByLabel('Password')).toHaveCount(0);
  await typeSignIn(page, account);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/security');
});

test('after a reload at the password, the browser’s Back leads to the e-mail address', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true });
  await page.goto('/sign-in');
  await typeSignIn(page, account);
  await page.reload();
  await expect(page.getByLabel('Password')).toHaveCount(0);
  await expect(addressOn(page)).toHaveValue('');
  await typeSignIn(page, account);
  await page.goBack();
  await expect(page.getByLabel('Password')).toHaveCount(0);
  await expect(addressOn(page)).toBeEditable();
  await expect(addressOn(page)).toBeFocused();
  await expect(addressOn(page)).toHaveValue(account.email);
});

test('going forward again is about the e-mail address that was tried', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true });
  const tried = unknownAddress();
  await page.goto('/sign-in');
  await typeSignIn(page, { email: tried, password: 'not the password' });
  await page.keyboard.press('Enter');
  const summary = page.getByRole('region', { name: 'Signing in didn’t work' });
  await expect(summary).toBeVisible();
  await page.goBack();
  await expect(summary).toHaveCount(0);
  await expect(addressOn(page)).toBeFocused();
  await addressOn(page).fill(account.email);
  await page.goForward();
  await expect(summary).toBeVisible();
  await expect(addressOn(page)).toHaveValue(tried);
  // Continuing with the other address is about that one, and nothing went wrong with it yet.
  await page.goBack();
  await expect(addressOn(page)).toHaveValue(account.email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(addressOn(page)).toHaveValue(account.email);
  await expect(page.getByLabel('Password')).toBeFocused();
  await expect(summary).toHaveCount(0);
});
