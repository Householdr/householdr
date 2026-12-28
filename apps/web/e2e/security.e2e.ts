import type { Page } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  signInWithForm,
  test,
  withAuthenticator,
} from './fixtures';
import { create, fillIn, household, openSignUpLink, passRecoveryCodes } from './sign-up';

// The security page's signed-in devices (ADR-0010 §6, ADR-0018 §2), behind sign-in's flag
// (CODE-20).

const flags = { 'sign-in': true };
const firefoxOnLinux = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';
const safariOnIphone =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';

/** The section with the signed-in devices, whose status says what became of them. */
const signedIn = (page: Page) => page.getByRole('region', { name: 'Signed-in devices' });

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

test('without a session, the page sends to the sign-in page (ADR-0017 §2)', async ({ page }) => {
  await page.goto('/security');
  await expect(page).toHaveURL('/sign-in?next=/security');
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('lists this device and another, and signs the other out', async ({
      page,
      browser,
      account,
    }) => {
      const laptop = await deviceOf(browser, 'laptop', flags, {
        javaScriptEnabled,
        userAgent: firefoxOnLinux,
      });
      const elsewhere = await laptop.newPage();
      await signInWithForm(elsewhere, account);
      await signInWithForm(page, account);

      const devices = page.getByRole('list', { name: 'Signed-in devices' });
      const here = devices.getByRole('listitem').first();
      await expect(here).toContainText('This device');
      // It signs out at the end of the page, as on every page (ADR-0010 §6, clarification).
      await expect(here.getByRole('button')).toHaveCount(0);
      const other = devices.getByRole('listitem').filter({ hasText: 'Firefox on Linux' });
      await expect(other).toContainText('Used in the last 24 hours');
      if (javaScriptEnabled) await expectAccessible(page);

      await other.getByRole('button', { name: 'Sign out' }).click();
      await expect(signedIn(page).getByRole('status')).toHaveText('That device is signed out.');
      await expect(other).toHaveCount(0);
      if (javaScriptEnabled) {
        await expect(page.getByRole('heading', { name: 'Signed-in devices' })).toBeFocused();
      }

      // The other device is signed out the next time it asks for a page.
      await elsewhere.goto('/security');
      await expect(elsewhere).toHaveURL('/sign-in?next=/security');
      await laptop.close();
    });

    test('a device signed out in the meantime leaves the list, and the page says so', async ({
      page,
      browser,
      account,
    }) => {
      const laptop = await deviceOf(browser, 'laptop', flags, {
        javaScriptEnabled,
        userAgent: firefoxOnLinux,
      });
      const elsewhere = await laptop.newPage();
      await signInWithForm(elsewhere, account);
      await signInWithForm(page, account);
      const other = page.getByRole('listitem').filter({ hasText: 'Firefox on Linux' });
      await expect(other).toHaveCount(1);

      // It signs itself out while this page is open.
      await elsewhere.getByRole('contentinfo').getByRole('button', { name: 'Sign out' }).click();
      await expect(elsewhere).toHaveURL('/sign-in');

      await other.getByRole('button', { name: 'Sign out' }).click();
      await expect(signedIn(page).getByRole('status')).toHaveText(
        'That device was already signed out.',
      );
      await expect(other).toHaveCount(0);
      if (javaScriptEnabled) {
        await expect(page.getByRole('heading', { name: 'Signed-in devices' })).toBeFocused();
      }
      await laptop.close();
    });

    test('signs this device out', async ({ page, account }) => {
      await signInWithForm(page, account);
      await page.getByRole('contentinfo').getByRole('button', { name: 'Sign out' }).click();
      await expect(page).toHaveURL('/sign-in');
      await page.goto('/security');
      await expect(page).toHaveURL('/sign-in?next=/security');
    });
  });
}

test('signing in again leaves one session on this device, and the other devices’ (ADR-0010 §6)', async ({
  page,
  context,
  browser,
  account,
}) => {
  const laptop = await deviceOf(browser, 'laptop', flags, { userAgent: firefoxOnLinux });
  await signInWithForm(await laptop.newPage(), account);
  await signInWithForm(page, account);
  const tab = await context.newPage();
  await tab.goto('/security');
  await expect(tab.getByRole('listitem')).toHaveCount(2);

  await signInWithForm(page, account);
  await expect(page.getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('listitem').filter({ hasText: 'This device' })).toHaveCount(1);
  await expect(page.getByRole('listitem').filter({ hasText: 'Firefox on Linux' })).toHaveCount(1);
  // Another tab goes on with the new session.
  await tab.reload();
  await expect(tab.getByRole('listitem').filter({ hasText: 'This device' })).toHaveCount(1);
  await laptop.close();
});

test('signs every other device out at once', async ({ page, browser, account }) => {
  const laptop = await deviceOf(browser, 'laptop', flags, { userAgent: firefoxOnLinux });
  const phone = await deviceOf(browser, 'phone', flags, { userAgent: safariOnIphone });
  const others = [await laptop.newPage(), await phone.newPage()];
  for (const other of others) await signInWithForm(other, account);
  await signInWithForm(page, account);
  await expect(page.getByRole('listitem')).toHaveCount(3);

  await page.getByRole('button', { name: 'Sign out all other devices' }).click();
  await expect(signedIn(page).getByRole('status')).toHaveText('All other devices are signed out.');
  await expect(page.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Sign out all other devices' })).toHaveCount(0);
  for (const other of others) {
    await other.goto('/security');
    await expect(other).toHaveURL('/sign-in?next=/security');
  }
  await laptop.close();
  await phone.close();
});

test.describe('an account with only a passkey', () => {
  // A browser in Brussels: the household's country is filled in from its time zone.
  test.use({ timezoneId: 'Europe/Brussels' });

  test('says why it can’t confirm a change where the browser can’t use passkeys (UI-10, PRIN-5)', async ({
    page,
    context,
    browser,
    baseURL,
    accounts,
  }) => {
    const withPasskeys = { ...flags, passkeys: true };
    await forceFlags(context, baseURL, { ...withPasskeys, onboarding: true });
    await withAuthenticator(page);
    const { email: address } = await openSignUpLink(page);
    await fillIn(page);
    await create(page).click();
    await passRecoveryCodes(page);
    await expect(page).toHaveURL(household);
    const why =
      'Confirming this needs one of your passkeys, which this browser can’t use. Try another browser or device, with JavaScript on.';

    // While the browser can, the forms ask for the passkey.
    await page.goto('/security');
    const email = page.getByRole('region', { name: 'E-mail address', exact: true });
    await expect(email.getByRole('button', { name: 'Send the link' })).toBeVisible();
    await expect(page.getByText(why)).toHaveCount(0);
    // So does confirming it's them, which asks for no password (ADR-0010 §6).
    await accounts.signedInLongAgo(address);
    await page.goto('/security?confirm=remove-member');
    const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
    await expect(confirm.getByRole('button')).toHaveText(['Confirm with a passkey']);
    await expect(confirm.getByLabel('Password')).toHaveCount(0);

    // A browser without WebAuthn.
    await page.addInitScript(() => {
      Reflect.deleteProperty(globalThis, 'PublicKeyCredential');
    });
    await page.reload();
    const fields = email.getByRole('group', { name: 'One of your passkeys' });
    await expect(fields.getByText(why)).toBeVisible();
    await expect(confirm.getByText(why)).toBeVisible();
    await expect(confirm.getByRole('button')).toHaveCount(0);
    await expect(email.getByRole('button', { name: 'Send the link' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    const removing = page.getByRole('form', { name: /^Remove the passkey on / });
    await expect(removing.getByText(why)).toBeVisible();
    await expect(removing.getByRole('button')).toHaveCount(0);
    await expectAccessible(page, 'no passkeys in this browser');

    // The same sign-in without JavaScript. What `<noscript>` holds shows, but Playwright's text and
    // role locators skip it, so it is found by its element.
    const plain = await deviceOf(browser, 'plain', withPasskeys, { javaScriptEnabled: false });
    const { cookies } = await context.storageState();
    await plain.addCookies(cookies.filter(({ httpOnly }) => httpOnly));
    const there = await plain.newPage();
    await there.goto('/security');
    const plainEmail = there.getByRole('region', { name: 'E-mail address', exact: true });
    await expect(plainEmail.locator('noscript p')).toBeVisible();
    await expect(plainEmail.locator('noscript p')).toHaveText(why);
    await expect(plainEmail.getByRole('button', { name: 'Send the link' })).toHaveCount(0);
    await plain.close();
  });
});

test('adding a passkey and setting up two-factor fit 320 px, also with text at 200% (UI-16)', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, passkeys: true, 'two-factor': true });
  await withAuthenticator(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await signInWithForm(page, account);
  /** What sticks out of the page's right side, with text at `size`. */
  const sticksOut = (size: string) =>
    page.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      const { scrollWidth, clientWidth } = root;
      const wide = [...document.querySelectorAll('main *')].filter(
        (element) => element.getBoundingClientRect().right > clientWidth,
      );
      root.style.fontSize = '';
      return scrollWidth > clientWidth
        ? [scrollWidth, ...wide.map(({ tagName, textContent }) => `${tagName} ${textContent}`)]
        : [];
    }, size);
  const fits = async (state: string) => {
    for (const size of ['100%', '200%']) {
      expect(await sticksOut(size), `${state}, text at ${size}`).toEqual([]);
    }
  };
  await fits('the page');

  const passkeys = page.getByRole('region', { name: 'Passkeys' });
  await passkeys.getByRole('button', { name: 'Add a passkey' }).click();
  const confirming = passkeys.getByRole('form', { name: 'Add a passkey' });
  await confirming.getByLabel('Your current password').fill('not the password');
  await confirming.getByRole('button', { name: 'Continue' }).click();
  await expect(passkeys.getByRole('region')).toBeVisible();
  await fits('a factor to add a passkey, refused');
  await confirming.getByLabel('Your current password').fill(account.password);
  await confirming.getByRole('button', { name: 'Continue' }).click();
  await expect(passkeys.getByRole('button', { name: 'Add the passkey' })).toBeVisible();
  await fits('adding the passkey');
  // With one, the fields offer it beside the password.
  await passkeys.getByRole('button', { name: 'Add the passkey' }).click();
  await expect(passkeys.getByRole('listitem')).toHaveCount(1);

  const twoFactor = page.getByRole('region', { name: 'Two-factor authentication', exact: true });
  await twoFactor.getByRole('button', { name: 'Turn on two-factor authentication' }).click();
  await twoFactor.getByLabel('Code from the app').fill('123456');
  await twoFactor.getByLabel('Your current password').fill('not the password');
  await twoFactor.getByLabel('One of your recovery codes').fill('AAAA-AAAA-AAAA-AAAA');
  await fits('setting up two-factor');
  await twoFactor.getByRole('button', { name: 'Turn on', exact: true }).click();
  await expect(twoFactor.getByRole('region')).toBeVisible();
  await fits('setting up two-factor, refused');
});
