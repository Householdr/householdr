import type { Page } from '@playwright/test';
import { totpCode } from '@householdr/auth/testing';
import {
  addPasskeyOnPage,
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  signInWithForm,
  test,
  withAuthenticator,
} from './fixtures';
import { forgetMail, mailTo, resetLink } from './mail';

// Choosing a new password through an e-mailed link (ADR-0010 §8), while its release flag is off by
// default (CODE-20).

test('the reset pages aren’t there while their flag is off', async ({ page, context, baseURL }) => {
  await forceFlags(context, baseURL, { 'sign-in': true });
  for (const path of ['/forgot-password', '/reset-password', '/reset-password/a-token']) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(404);
  }
  await page.goto('/sign-in');
  await expect(page.getByRole('link', { name: 'Forgot your password?' })).toHaveCount(0);
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });
    test.beforeEach(async ({ context, baseURL }) => {
      await forceFlags(context, baseURL, { 'sign-in': true, 'password-reset': true });
    });

    test('sends a link that sets a new password once', async ({ page, account }) => {
      await forgetMail(account.email);
      await page.goto('/sign-in');
      await page.getByRole('link', { name: 'Forgot your password?' }).click();
      await expect(page).toHaveURL('/forgot-password');
      await expect(page).toHaveTitle('Forgot your password? · Householdr');
      if (javaScriptEnabled) await expectAccessible(page);
      // Remembered after all.
      await page.getByRole('link', { name: 'Back to signing in' }).click();
      await expect(page).toHaveURL('/sign-in');
      await page.goBack();
      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByRole('button', { name: 'Send the link' }).click();
      await expect(page.getByRole('status')).toHaveText(
        `If ${account.email} has an account, we’ve sent it a link to choose a new password. The link works once, within 30 minutes.`,
      );
      if (javaScriptEnabled) await expectAccessible(page, 'link sent');

      // The token leaves the address bar at once, and no page it leads to sends a referrer to
      // another site (ADR-0017 §4, clarification).
      const link = await resetLink(account.email);
      const response = await page.goto(link);
      await expect(page).toHaveURL('/reset-password');
      expect(response?.headers()['referrer-policy']).toBe('same-origin');
      await expect(page).toHaveTitle('Choose a new password · Householdr');
      await expect(page.getByText(`For the Householdr account of ${account.email}.`)).toBeVisible();
      const field = page.getByLabel('New password');
      // What password managers fill in (UI-14).
      await expect(field).toHaveAttribute('autocomplete', 'new-password');
      await expect(field).toHaveAccessibleDescription(
        'At least 12 characters, and no other rules.',
      );
      // For an account with only a password, a new one is all it asks for (ADR-0037 §1).
      await expect(page.getByLabel(/code/i)).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'new password');

      const newPassword = `a new password for ${test.info().project.name}`;
      await field.fill(newPassword);
      await page.getByRole('button', { name: 'Save the new password' }).click();
      await expect(page).toHaveURL('/sign-in?password=changed');
      await expect(page.getByRole('status')).toHaveText(
        'Your password is changed. Sign in with the new one.',
      );
      if (javaScriptEnabled) await expectAccessible(page, 'password changed');
      await mailTo(account.email, 'Your Householdr password was changed');
      await signInWithForm(page, { ...account, password: newPassword });

      // A link works once.
      await page.goto(link);
      await expect(page.getByText('This page has expired or was used already.')).toBeVisible();
      await expect(page.getByLabel('New password')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'link used');
      await page.getByRole('link', { name: 'Ask for a new link' }).click();
      await expect(page).toHaveURL('/forgot-password');
    });

    test('answers the same for an address without an account (ADR-0010 §2)', async ({ page }) => {
      const email = `nobody-${test.info().testId}@example.org`;
      await page.goto('/forgot-password');
      await page.getByLabel('E-mail address').fill(email);
      await page.getByRole('button', { name: 'Send the link' }).click();
      await expect(page.getByRole('status')).toHaveText(
        `If ${email} has an account, we’ve sent it a link to choose a new password. The link works once, within 30 minutes.`,
      );
    });

    test('says why a new password is refused, and keeps the link', async ({ page, account }) => {
      await forgetMail(account.email);
      await page.goto('/forgot-password');
      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByRole('button', { name: 'Send the link' }).click();
      await page.goto(await resetLink(account.email));
      // The browser's own check comes first (UI-2); the server's is what a browser without one sees.
      const field = page.getByLabel('New password');
      await expect(field).toHaveAttribute('minlength', '12');
      await page.locator('form').evaluate((form: HTMLFormElement) => {
        form.noValidate = true;
      });
      await field.fill('too short');
      await page.getByRole('button', { name: 'Save the new password' }).click();
      const summary = page.getByRole('region', { name: 'Saving the password didn’t work' });
      await expect(summary).toHaveText(/Use at least 12 characters\./);
      await expect(summary).toBeFocused();
      // A form that doesn't reload keeps the password; the server never sends it back (ADR-0011
      // §6, clarification).
      await expect(page.getByLabel('New password')).toHaveValue(
        javaScriptEnabled ? 'too short' : '',
      );
      await expect(page.getByLabel('New password')).toHaveAttribute('aria-invalid', 'true');
      if (javaScriptEnabled) await expectAccessible(page, 'password refused');
      await page.getByLabel('New password').fill('a long enough new password');
      await page.getByRole('button', { name: 'Save the new password' }).click();
      await expect(page).toHaveURL('/sign-in?password=changed');
    });
  });
}

test.describe('a new passkey with the link (ADR-0010 §8)', () => {
  const flags = { 'sign-in': true, 'password-reset': true, passkeys: true };

  /** Asks for a link on `page` for `email`, and opens it there. */
  const openLink = async (page: Page, email: string) => {
    await page.goto('/forgot-password');
    await expect(page.getByText('Lost your passkey?')).toBeVisible();
    await page.getByLabel('E-mail address').fill(email);
    await page.getByRole('button', { name: 'Send the link' }).click();
    await expect(page.getByRole('status')).toContainText(email);
    await page.goto(await resetLink(email));
    await expect(page).toHaveURL('/reset-password');
  };

  test('registers it with a recovery code, signs every device out, and signs in with it', async ({
    page,
    browser,
    accounts,
    account,
  }) => {
    // The device whose passkey is lost, still signed in.
    const old = await deviceOf(browser, 'old', flags);
    const there = await old.newPage();
    await withAuthenticator(there);
    await signInWithForm(there, account);
    await addPasskeyOnPage(there, account.password);
    const [recoveryCode = ''] = await accounts.giveRecoveryCodes(account.email);

    await forceFlags(page.context(), test.info().project.use.baseURL, flags);
    await withAuthenticator(page);
    await forgetMail(account.email);
    await openLink(page, account.email);
    const section = page.getByRole('form', { name: 'Or add a new passkey' });
    // The account has a passkey, so the link asks for a recovery code too (ADR-0037 §1), and says
    // what to do without one (ADR-0030 §3, §4).
    const code = section.getByLabel('Recovery code');
    await expect(code).toHaveAccessibleDescription(/K3X9-APM7-QRT2-WZ4H/);
    await expect(page.getByText('Don’t have a code? Then a head of your household')).toBeVisible();
    // Without JavaScript no passkey can be made, and the page says so. Playwright's text locators
    // skip what is inside <noscript> (TEST-3 exception).
    const plain = await deviceOf(browser, 'plain', flags, { javaScriptEnabled: false });
    const plainPage = await plain.newPage();
    await plainPage.goto(await resetLink(account.email));
    await expect(plainPage.locator('noscript p')).toBeVisible();
    await expect(plainPage.locator('noscript p')).toContainText(
      'This browser can’t make a new one.',
    );
    await expect(plainPage.getByLabel('New password')).toBeVisible();
    await plain.close();
    await expectAccessible(page, 'a password or a passkey');
    await code.fill('AAAA-AAAA-AAAA-AAAA');
    await section.getByRole('button', { name: 'Add a new passkey' }).click();
    await expect(page.getByRole('region', { name: 'Adding a passkey didn’t work' })).toContainText(
      'The recovery code is incorrect, or it was used already.',
    );
    await expectAccessible(page, 'wrong recovery code for a passkey');
    await code.fill(recoveryCode);
    await section.getByRole('button', { name: 'Add a new passkey' }).click();
    await expect(page).toHaveURL('/sign-in?passkey=added');
    await expect(page.getByRole('status')).toHaveText(
      'Your new passkey is added. Sign in with it. If you lost a device, remove its passkey on the security page: until then it still works. If you used a recovery code, that works only after 7 days.',
    );
    await expectAccessible(page, 'passkey added');
    await mailTo(account.email, 'A new passkey was added to your Householdr account');

    await there.goto('/security');
    await expect(there).toHaveURL('/sign-in?next=/security');
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await expect(page).toHaveURL('/security');
    await expect(page.getByRole('list', { name: 'Passkeys' }).getByRole('listitem')).toHaveCount(2);
    await old.close();
  });

  test('a new password for an account with a passkey needs a recovery code too (ADR-0037 §1)', async ({
    page,
    browser,
    accounts,
    account,
  }) => {
    await accounts.addPasskey(account.email);
    const [recoveryCode = ''] = await accounts.giveRecoveryCodes(account.email);
    await forgetMail(account.email);
    // Also without JavaScript (CODE-13).
    const plain = await deviceOf(browser, 'plain', flags, { javaScriptEnabled: false });
    await page.close();
    const form = await plain.newPage();
    await openLink(form, account.email);
    await form.getByLabel('New password').fill('a whole new password');
    await form.getByLabel('Recovery code').fill('AAAA-AAAA-AAAA-AAAA');
    await form.getByRole('button', { name: 'Save the new password' }).click();
    await expect(
      form.getByRole('region', { name: 'Saving the password didn’t work' }),
    ).toContainText('The recovery code is incorrect, or it was used already.');
    await form.getByLabel('New password').fill('a whole new password');
    await form.getByLabel('Recovery code').fill(recoveryCode);
    await form.getByRole('button', { name: 'Save the new password' }).click();
    await expect(form).toHaveURL('/sign-in?password=changed');
    await signInWithForm(form, { ...account, password: 'a whole new password' });
    await plain.close();
  });

  test('asks for a code while two-factor is on, and not again if no passkey was made', async ({
    page,
    browser,
    accounts,
    account,
  }) => {
    const both = { ...flags, 'two-factor': true };
    const old = await deviceOf(browser, 'old', both);
    const there = await old.newPage();
    await withAuthenticator(there);
    await signInWithForm(there, account);
    await addPasskeyOnPage(there, account.password);
    const [first = ''] = await accounts.giveRecoveryCodes(account.email);
    const twoFactor = there.getByRole('region', { name: 'Two-factor authentication' });
    await twoFactor.getByRole('button', { name: 'Turn on two-factor authentication' }).click();
    const key = ((await twoFactor.getByRole('code').textContent()) ?? '').replaceAll(' ', '');
    await twoFactor.getByLabel('Code from the app').fill(totpCode(key));
    await twoFactor.getByLabel('Your current password').fill(account.password);
    await twoFactor.getByLabel('One of your recovery codes').fill(first);
    await twoFactor.getByRole('button', { name: 'Turn on', exact: true }).click();
    await expect(twoFactor.getByRole('status')).toHaveText('Two-factor authentication is on.');
    const [recoveryCode = ''] = await accounts.giveRecoveryCodes(account.email);
    await old.close();

    await forceFlags(page.context(), test.info().project.use.baseURL, both);
    await withAuthenticator(page);
    await forgetMail(account.email);
    await openLink(page, account.email);
    const section = page.getByRole('form', { name: 'Or add a new passkey' });
    const code = section.getByLabel('Code from your authenticator app, or a recovery code');
    const add = section.getByRole('button', { name: 'Add a new passkey' });
    await code.fill('AAAA-AAAA-AAAA-AAAA');
    await add.click();
    const summary = page.getByRole('region', { name: 'Adding a passkey didn’t work' });
    await expect(summary).toContainText('The code is incorrect');
    await expect(summary).toBeFocused();
    await expect(code).toHaveAttribute('aria-invalid', 'true');
    await expectAccessible(page, 'wrong code for a passkey');

    // The browser makes none the first time, as when the person cancels.
    await page.evaluate(() => {
      const { credentials } = navigator;
      const create = credentials.create.bind(credentials);
      credentials.create = () => {
        credentials.create = create;
        return Promise.reject(new DOMException('Cancelled', 'NotAllowedError'));
      };
    });
    await code.fill(recoveryCode);
    await add.click();
    await expect(summary).toContainText('No passkey was added. Try again.');
    await expect(code).toHaveCount(0);

    // The passkey is registered, but the browser gets no clear answer: none at all on a phone, a
    // server error on a desktop. The link is used up by then.
    const lost = test.info().project.name === 'phone';
    await page.route('**/reset-password/passkey', async (route) => {
      await route.fetch();
      if (lost) await route.abort();
      else await route.fulfill({ status: 500, json: { message: 'Internal Error' } });
    });
    await add.click();
    await expect(summary).toContainText('We can’t tell whether the passkey was added.');
    await expect(code).toHaveValue('');
    await expectAccessible(page, 'a passkey that may have been added');
    await page.goto('/sign-in');
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await expect(page).toHaveURL('/security');
  });
});
