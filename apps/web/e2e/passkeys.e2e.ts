import type { Page } from '@playwright/test';
import {
  addPasskeyOnPage,
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  openBarMenu,
  signInWithForm,
  signOut,
  test,
  typeSignIn,
  withAuthenticator,
} from './fixtures';
import { forgetMail, mailTo } from './mail';

// Adding and removing passkeys on the security page, signing in with them, and confirming it's you
// or a change with them (ADR-0010 §2, §6, ADR-0028 §3), behind their release flag (CODE-20).

const flags = { 'sign-in': true, passkeys: true };
const firefoxOnLinux = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';

test('the passkeys aren’t on the security page while their flag is off', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true });
  await signInWithForm(page, account);
  await expect(page.getByRole('heading', { name: 'Passkeys' })).toHaveCount(0);
});

test('adds a passkey, named after the device, and e-mails the member', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await withAuthenticator(page);
  await forgetMail(account.email);
  await signInWithForm(page, account);
  const section = page.getByRole('region', { name: 'Passkeys' });
  await expect(section).toContainText('You have no passkeys yet.');
  await expectAccessible(page);

  await section.getByRole('button', { name: 'Add a passkey' }).click();
  // It asks for one of the account's factors first, with its own legend (ADR-0028 §3).
  const confirming = section.getByRole('form', { name: 'Add a passkey' });
  await expect(confirming.getByRole('heading')).toBeFocused();
  await expect(confirming.getByRole('group', { name: 'Your password' })).toBeVisible();
  await expectAccessible(page, 'a factor to add a passkey');
  await confirming.getByLabel('Your current password').fill('not the password');
  await confirming.getByRole('button', { name: 'Continue' }).click();
  const summary = section.getByRole('region', { name: 'Adding a passkey didn’t work' });
  await expect(summary).toHaveText(/The password is incorrect\./);
  await expect(summary).toBeFocused();
  await confirming.getByLabel('Your current password').fill(account.password);
  await confirming.getByRole('button', { name: 'Continue' }).click();
  // Then the browser makes it, on a click of its own.
  await expect(section.getByRole('heading', { name: 'Add the passkey' })).toBeFocused();
  await expectAccessible(page, 'adding the passkey');
  await section.getByRole('button', { name: 'Add the passkey' }).click();
  await expect(section.getByRole('status')).toHaveText('The passkey is added.');
  await expect(section.getByRole('button', { name: 'Add the passkey' })).toHaveCount(0);
  await expect(section.getByRole('heading', { name: 'Passkeys', exact: true })).toBeFocused();
  const passkeys = section.getByRole('list', { name: 'Passkeys' }).getByRole('listitem');
  await expect(passkeys).toHaveCount(1);
  await expect(passkeys).toContainText(/Chrome on (Windows|Android)/);
  await expect(passkeys).toContainText('Added in the last 24 hours');
  await expectAccessible(page, 'passkey added');
  await mailTo(account.email, 'A passkey was added to your Householdr account');
});

test('whoever opens the menu while the passkey is added keeps it open (UI-7)', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await withAuthenticator(page);
  await signInWithForm(page, account);
  const section = page.getByRole('region', { name: 'Passkeys' });
  await section.getByRole('button', { name: 'Add a passkey' }).click();
  const confirming = section.getByRole('form', { name: 'Add a passkey' });
  await confirming.getByLabel('Your current password').fill(account.password);
  await confirming.getByRole('button', { name: 'Continue' }).click();
  const answer = Promise.withResolvers<undefined>();
  await page.route('**/security/passkeys', async (route) => {
    await answer.promise;
    await route.continue();
  });
  await section.getByRole('button', { name: 'Add the passkey' }).click();
  const bar = await openBarMenu(page);
  answer.resolve(undefined);
  const passkeys = section.getByRole('list', { name: 'Passkeys' }).getByRole('listitem');
  await expect(passkeys).toHaveCount(1);
  await expect(bar.locator('summary')).toBeFocused();
  await bar.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL('/sign-in');
});

test('where a press leaves the focus in another field, what it asks still gets it (UI-7)', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await withAuthenticator(page);
  await signInWithForm(page, account);
  // Some browsers don't give a button the focus when it is pressed.
  await page.evaluate(() => {
    document.addEventListener('mousedown', (event) => {
      event.preventDefault();
    });
  });
  const before = page.getByLabel('New password');
  await before.focus();
  const section = page.getByRole('region', { name: 'Passkeys' });
  const button = section.getByRole('button', { name: 'Add a passkey' });
  await button.hover();
  await page.mouse.down();
  await expect(before).toBeFocused();
  await page.mouse.up();
  const confirming = section.getByRole('form', { name: 'Add a passkey' });
  await expect(confirming.getByRole('heading')).toBeFocused();
});

test('asks for a factor again once a passkey was refused, as its confirmation is used up', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await withAuthenticator(page);
  await signInWithForm(page, account);
  const section = page.getByRole('region', { name: 'Passkeys' });
  await section.getByRole('button', { name: 'Add a passkey' }).click();
  const confirming = section.getByRole('form', { name: 'Add a passkey' });
  await confirming.getByLabel('Your current password').fill(account.password);
  await confirming.getByRole('button', { name: 'Continue' }).click();
  // The server gets something other than the passkey the browser made, and refuses it.
  await page.route('**/security/passkeys', (route) =>
    route.continue({ postData: JSON.stringify({ response: {} }) }),
  );
  await section.getByRole('button', { name: 'Add the passkey' }).click();
  await expect(section.getByRole('status')).toHaveText(
    'Adding the passkey didn’t work. Try again, or add it on another device.',
  );
  await expect(section.getByRole('button', { name: 'Add the passkey' })).toHaveCount(0);
  await expect(section.getByRole('heading', { name: 'Passkeys', exact: true })).toBeFocused();
  await expectAccessible(page, 'passkey refused');
  await page.unroute('**/security/passkeys');
  await addPasskeyOnPage(page, account.password);
});

/** Adds a passkey on the security page `page` shows, and signs out of this device. */
async function addPasskeyAndSignOut(page: Page, password: string) {
  await addPasskeyOnPage(page, password);
  await signOut(page);
  await expect(page).toHaveURL('/sign-in');
}

test('the sign-in page offers no passkey while their flag is off', async ({
  page,
  context,
  baseURL,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true });
  await page.goto('/sign-in');
  await expect(page.getByLabel('E-mail address')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toHaveCount(0);
});

test('signs in with a passkey, first on the sign-in page', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await withAuthenticator(page);
  await signInWithForm(page, account);
  await addPasskeyAndSignOut(page, account.password);

  const passkey = page.getByRole('button', { name: 'Sign in with a passkey' });
  await expect(passkey).toBeVisible();
  // Before the e-mail address and password (ADR-0011 §6).
  await expect(page.getByRole('button').first()).toHaveAccessibleName('Sign in with a passkey');
  await expectAccessible(page, 'sign-in with a passkey');
  await passkey.click();
  await expect(page).toHaveURL('/security');
  await expect(
    page.getByRole('list', { name: 'Signed-in devices' }).getByRole('listitem'),
  ).toContainText('This device');
});

test('says when a passkey doesn’t sign in, and keeps the password', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await withAuthenticator(page);
  await signInWithForm(page, account);
  await addPasskeyOnPage(page, account.password);
  // Removed from the account, though the device still has it, with the passkey itself as the
  // factor (ADR-0028 §3).
  await page
    .getByRole('list', { name: 'Passkeys' })
    .getByRole('button', { name: 'Remove' })
    .click();
  const removing = page.getByRole('form', { name: /^Remove the passkey on / });
  await expect(removing.getByRole('heading')).toBeFocused();
  await expectAccessible(page, 'a factor to remove a passkey');
  await removing.getByRole('button', { name: 'Use a passkey instead' }).click();
  await expect(page.getByText('The passkey is removed.')).toBeVisible();
  await signOut(page);

  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  const summary = page.getByRole('region', { name: 'Signing in didn’t work' });
  await expect(summary).toHaveText(/An older passkey on your device may no longer work\./);
  await expect(summary).toBeFocused();
  await expectAccessible(page, 'passkey refused');
  await typeSignIn(page, account);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('/security');
});

// Two of what still asks for a recent sign-in (ADR-0010 §6).
for (const { what, confirmFor, allowed, back } of [
  {
    what: 'removing a member',
    confirmFor: 'remove-member',
    allowed: 'remove the member without confirming again. Go back to remove them.',
    back: { name: 'Back to your households', url: '/' },
  },
  {
    what: 'a copy of the account’s data',
    confirmFor: 'data-export',
    allowed:
      'ask for a copy of your data and download it without confirming again. Go back to your account to do that.',
    back: { name: 'Back to your account', url: '/account?data' },
  },
]) {
  test(`confirms it’s you with a passkey for ${what}, once the sign-in is 10 minutes old`, async ({
    page,
    context,
    baseURL,
    accounts,
    account,
  }) => {
    await forceFlags(context, baseURL, flags);
    await withAuthenticator(page);
    await signInWithForm(page, account);
    await addPasskeyOnPage(page, account.password);
    await accounts.signedInLongAgo(account.email);
    await page.goto(`/security?confirm=${confirmFor}`);
    const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
    await confirm.getByRole('button', { name: 'Confirm with a passkey' }).click();
    await expect(page).toHaveURL(`/security?confirm=${confirmFor}&confirmed`);
    await expect(
      page.getByRole('status').filter({ hasText: 'Confirmed. For the next 10 minutes' }),
    ).toHaveText(`Confirmed. For the next 10 minutes, you can ${allowed}`);
    // The page's own way back at its end can be the same as this one.
    const straightBack = page.getByRole('link', { name: back.name }).first();
    await expect(straightBack).toHaveAttribute('href', back.url);
  });
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });
    test.beforeEach(async ({ context, baseURL }) => {
      await forceFlags(context, baseURL, flags);
    });

    test('removes a passkey added on another device, and e-mails the member', async ({
      page,
      browser,
      accounts,
      account,
    }) => {
      // Only a browser with JavaScript can add one: a laptop, with Firefox on Linux.
      const laptop = await deviceOf(browser, 'laptop', flags, { userAgent: firefoxOnLinux });
      const there = await laptop.newPage();
      await withAuthenticator(there);
      await signInWithForm(there, account);
      await addPasskeyOnPage(there, account.password);

      await forgetMail(account.email);
      await signInWithForm(page, account);
      const section = page.getByRole('region', { name: 'Passkeys' });
      const passkey = section.getByRole('list', { name: 'Passkeys' }).getByRole('listitem');
      await expect(passkey).toContainText('Firefox on Linux');
      // A browser without JavaScript can't add one, so it isn't offered there.
      await expect(section.getByRole('button', { name: 'Add a passkey' })).toHaveCount(
        javaScriptEnabled ? 1 : 0,
      );
      const remove = passkey.getByRole('button', { name: 'Remove' });
      await expect(remove).toHaveAccessibleDescription(/Firefox on Linux/);
      await remove.click();
      // It asks for a factor first, for that passkey (ADR-0028 §3).
      const removing = section.getByRole('form', {
        name: 'Remove the passkey on Firefox on Linux',
      });
      if (javaScriptEnabled) await expect(removing.getByRole('heading')).toBeFocused();
      // The password needs a recovery code, as the account has a passkey (ADR-0037 §1).
      const [code = ''] = await accounts.giveRecoveryCodes(account.email);
      const codeField = removing.getByLabel('One of your recovery codes');
      await removing.getByLabel('Your current password').fill(account.password);
      await codeField.fill('AAAA-AAAA-AAAA-AAAA');
      await removing.getByRole('button', { name: 'Remove' }).click();
      await expect(
        page.getByRole('region', { name: 'Removing the passkey didn’t work' }),
      ).toContainText('The recovery code is incorrect, or it was used already.');
      if (javaScriptEnabled) await expectAccessible(page, 'wrong recovery code');
      await removing.getByLabel('Your current password').fill(account.password);
      await codeField.fill(code);
      await removing.getByRole('button', { name: 'Remove' }).click();
      await expect(section.getByRole('status')).toHaveText('The passkey is removed.');
      await expect(section).toContainText('You have no passkeys yet.');
      if (javaScriptEnabled) {
        await expect(section.getByRole('heading', { name: 'Passkeys' })).toBeFocused();
      }
      await mailTo(account.email, 'A passkey was removed from your Householdr account');
    });

    test('a passkey removed in the meantime leaves the list, and the page says so', async ({
      page,
      context,
      accounts,
      account,
    }) => {
      // A passkey no device holds.
      await accounts.addPasskey(account.email);
      await signInWithForm(page, account);
      const elsewhere = await context.newPage();
      await elsewhere.goto('/security');

      /** Asks to remove the passkey on `on`, up to the factor it asks for. */
      const askToRemove = async (on: Page, code = '') => {
        const section = on.getByRole('region', { name: 'Passkeys' });
        await section.getByRole('listitem').getByRole('button', { name: 'Remove' }).click();
        const removing = section.getByRole('form', { name: /^Remove the passkey on / });
        await removing.getByLabel('Your current password').fill(account.password);
        await removing.getByLabel('One of your recovery codes').fill(code);
        return { section, confirm: removing.getByRole('button', { name: 'Remove' }) };
      };
      const [first, second] = await accounts.giveRecoveryCodes(account.email);
      const here = await askToRemove(page, first);
      const there = await askToRemove(elsewhere, second);
      await there.confirm.click();
      await expect(there.section.getByRole('status')).toHaveText('The passkey is removed.');

      await here.confirm.click();
      await expect(here.section.getByRole('status')).toHaveText(
        'That passkey was already removed.',
      );
      await expect(here.section).toContainText('You have no passkeys yet.');
      if (javaScriptEnabled) {
        await expect(here.section.getByRole('heading', { name: 'Passkeys' })).toBeFocused();
      }
    });

    test('says so when the passkey was gone before it asked for a factor (UI-7, UI-12)', async ({
      page,
      context,
      accounts,
      account,
    }) => {
      await accounts.addPasskey(account.email);
      await signInWithForm(page, account);
      const elsewhere = await context.newPage();
      await elsewhere.goto('/security');
      const there = elsewhere.getByRole('region', { name: 'Passkeys' });
      await there.getByRole('listitem').getByRole('button', { name: 'Remove' }).click();
      const removing = there.getByRole('form', { name: /^Remove the passkey on / });
      const [code = ''] = await accounts.giveRecoveryCodes(account.email);
      await removing.getByLabel('Your current password').fill(account.password);
      await removing.getByLabel('One of your recovery codes').fill(code);
      await removing.getByRole('button', { name: 'Remove' }).click();
      await expect(there.getByRole('status')).toHaveText('The passkey is removed.');

      const here = page.getByRole('region', { name: 'Passkeys' });
      await here.getByRole('listitem').getByRole('button', { name: 'Remove' }).click();
      await expect(here.getByRole('status')).toHaveText('That passkey was already removed.');
      await expect(here).toContainText('You have no passkeys yet.');
      if (javaScriptEnabled) {
        await expect(here.getByRole('heading', { name: 'Passkeys' })).toBeFocused();
      }
    });

    test('keeps a head’s last passkey without two-factor, and says why (ADR-0010 §3)', async ({
      page,
      accounts,
      account,
    }) => {
      await signInWithForm(page, account);
      // A passkey no device holds, and a password without two-factor.
      await accounts.addPasskey(account.email);
      await accounts.addHousehold(account.email, 'Ash Lane');
      await page.goto('/security');
      const section = page.getByRole('region', { name: 'Passkeys' });
      const passkeys = section.getByRole('list', { name: 'Passkeys' }).getByRole('listitem');
      await expect(passkeys).toHaveCount(1);
      await passkeys.getByRole('button', { name: 'Remove' }).click();
      const removing = section.getByRole('form', { name: /^Remove the passkey on / });
      const [code = ''] = await accounts.giveRecoveryCodes(account.email);
      await removing.getByLabel('Your current password').fill(account.password);
      await removing.getByLabel('One of your recovery codes').fill(code);
      await removing.getByRole('button', { name: 'Remove' }).click();
      const summary = page.getByRole('region', { name: 'Removing the passkey didn’t work' });
      await expect(summary).toContainText(
        'As a head of a household or a child’s guardian, you need two factors to sign in. Add another passkey first, then you can remove this one.',
      );
      await expect(summary).toBeFocused();
      await expect(passkeys).toHaveCount(1);
      await expect(section.getByRole('status')).toHaveText('');
      if (javaScriptEnabled) await expectAccessible(page, 'head keeps the last passkey');
    });

    test('asks to confirm it’s you only for a page that asks for it, not to add one', async ({
      page,
      accounts,
      account,
    }) => {
      await signInWithForm(page, account);
      await accounts.signedInLongAgo(account.email);
      // Adding a passkey asks for a factor of its own instead (ADR-0028 §3).
      await page.reload();
      await expect(page.getByRole('region', { name: 'Confirm it’s you' })).toHaveCount(0);
      await page.goto('/security?confirm=remove-member');
      const section = page.getByRole('region', { name: 'Confirm it’s you' });
      await expect(section.getByRole('heading', { name: 'Confirm it’s you' })).toBeVisible();
      await expect(section).toContainText(
        'Removing a member from a household asks for a sign-in in the last 10 minutes.',
      );
      // Without two-factor on, the password is enough.
      await expect(section.getByLabel('Code from your authenticator app')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'confirm it’s you');

      const field = section.getByLabel('Password');
      // What password managers fill in (UI-14).
      await expect(field).toHaveAttribute('autocomplete', 'current-password');
      await field.fill('not the password');
      await section.getByRole('button', { name: 'Confirm' }).click();
      const summary = page.getByRole('region', { name: 'Confirming didn’t work' });
      await expect(summary).toHaveText(/The password is incorrect\./);
      await expect(summary).toBeFocused();
      if (javaScriptEnabled) await expectAccessible(page, 'confirming failed');

      await section.getByLabel('Password').fill(account.password);
      await section.getByRole('button', { name: 'Confirm' }).click();
      await expect(page).toHaveURL('/security?confirm=remove-member&confirmed');
      await expect(
        page.getByRole('status').filter({ hasText: 'Confirmed. For the next 10 minutes' }),
      ).toHaveText(
        'Confirmed. For the next 10 minutes, you can remove the member without confirming again. Go back to remove them.',
      );
      await expect(page.getByRole('heading', { name: 'Confirm it’s you' })).toHaveCount(0);
      // One device signed in, not two: the confirmation replaced the old session.
      await expect(
        page.getByRole('list', { name: 'Signed-in devices' }).getByRole('listitem'),
      ).toHaveCount(1);
    });
  });
}
