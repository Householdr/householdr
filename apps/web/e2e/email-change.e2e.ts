import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  signInWithForm,
  test,
  withAuthenticator,
} from './fixtures';
import { emailChangeLink, forgetMail, mailTo } from './mail';

// Changing the account's e-mail address on the security page, with the current password (ADR-0028
// §3), confirmed by a link to the new one while signed in to the account (ADR-0010 §1, §2, ADR-0017
// §2), and the e-mail that tells the previous one (ADR-0014 §2). Behind its release flag (CODE-20).

const flags = { 'sign-in': true, 'email-change': true };

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });
    test.beforeEach(async ({ context, baseURL }) => {
      await forceFlags(context, baseURL, flags);
    });

    test('a member changes their address through a link to the new one', async ({
      page,
      account,
    }) => {
      const newAddress = `new-${test.info().testId}@example.org`;
      await forgetMail(account.email);
      await forgetMail(newAddress);
      await signInWithForm(page, account);
      const section = page.getByRole('region', { name: 'E-mail address', exact: true });
      await expect(section).toContainText(`Your account’s address is ${account.email}.`);
      const field = section.getByLabel('New e-mail address');
      // What password managers and browsers fill in (UI-14).
      await expect(field).toHaveAttribute('autocomplete', 'email');
      await expect(field).toHaveAccessibleDescription(
        'We send it a link. Your address changes once you confirm it through the link.',
      );
      if (javaScriptEnabled) await expectAccessible(page, 'the e-mail address section');

      await field.fill(newAddress);
      await section.getByLabel('Your current password').fill(account.password);
      await section.getByRole('button', { name: 'Send the link' }).click();
      await expect(section.getByRole('status')).toHaveText(
        `If ${newAddress} can be used, we’ve sent it a link. Your address changes once you confirm it through the link, within 30 minutes; until then it stays as it is.`,
      );

      // The token leaves the address bar at once, and opening the link changes nothing yet.
      const link = await emailChangeLink(newAddress);
      const response = await page.goto(link);
      await expect(page).toHaveURL('/change-email');
      expect(response?.headers()['referrer-policy']).toBe('same-origin');
      await expect(page).toHaveTitle('Confirm your new e-mail address · Householdr');
      await expect(page.getByRole('main')).toContainText(
        `Use ${newAddress} for your Householdr account?`,
      );
      if (javaScriptEnabled) await expectAccessible(page, 'confirming the new address');
      await page.getByRole('button', { name: 'Use this address' }).click();
      await expect(page.getByRole('status')).toHaveText(
        `Your e-mail address is now ${newAddress}.`,
      );
      // The button leaves, so the focus stays on the page, at its heading (UI-7).
      if (javaScriptEnabled) {
        await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
        await expectAccessible(page, 'the new address in use');
      }

      // The link works once.
      await page.goto(link);
      await expect(page.getByRole('status')).toHaveText(
        'This link no longer works. It works once, within 30 minutes. Ask for a new one on the security page.',
      );

      // The previous address is told, without the new one (ADR-0018 §2).
      const notice = await mailTo(
        account.email,
        'The e-mail address of your Householdr account was changed',
      );
      expect(notice).toContain('First get in: sign in with a passkey if you still can');
      // A head reports it to whoever runs the instance (ADR-0028 §2).
      expect(notice).toContain('report it to whoever runs this Householdr');
      expect(notice).not.toContain(newAddress);

      // The new address signs in; this device stayed signed in until now.
      await page.goto('/security');
      await page.getByRole('button', { name: 'Sign out' }).first().click();
      await expect(page).toHaveURL('/sign-in');
      await signInWithForm(page, { ...account, email: newAddress });
    });

    test('a link needs its account signed in, and says when it no longer works', async ({
      page,
      account,
    }) => {
      // Only the account that asked confirms, so the guard asks to sign in first (ADR-0017 §2).
      await page.goto('/change-email/not-a-token');
      await expect(page).toHaveURL('/sign-in');
      await signInWithForm(page, account);
      await page.goto('/change-email/not-a-token');
      await expect(page).toHaveURL('/change-email');
      await expect(page.getByRole('status')).toHaveText(
        'This link no longer works. It works once, within 30 minutes. Ask for a new one on the security page.',
      );
      await expect(page.getByRole('button', { name: 'Use this address' })).toHaveCount(0);
      // Where to ask for a new one.
      await expect(page.getByRole('link', { name: 'E-mail address settings' })).toHaveAttribute(
        'href',
        '/security#email',
      );
      if (javaScriptEnabled) await expectAccessible(page, 'a link that no longer works');
    });

    test('another account opening the link changes nothing, and it still works for its own (ADR-0017 §2)', async ({
      page,
      browser,
      accounts,
      account,
    }) => {
      const newAddress = `new-${test.info().testId}@example.org`;
      await forgetMail(newAddress);
      await signInWithForm(page, account);
      const section = page.getByRole('region', { name: 'E-mail address', exact: true });
      await section.getByLabel('New e-mail address').fill(newAddress);
      await section.getByLabel('Your current password').fill(account.password);
      await section.getByRole('button', { name: 'Send the link' }).click();
      await expect(section.getByRole('status')).toContainText(newAddress);
      const link = await emailChangeLink(newAddress);

      const other = {
        email: `other-${test.info().testId}@example.org`,
        password: account.password,
      };
      await accounts.add(other);
      const otherDevice = await deviceOf(browser, 'other', flags, { javaScriptEnabled });
      const otherPage = await otherDevice.newPage();
      await signInWithForm(otherPage, other);
      await otherPage.goto(link);
      await expect(otherPage.getByRole('status')).toHaveText(
        'This link is for another account than the one you’re signed in to, so nothing changed. Sign in to that account, then open the link again.',
      );
      await expect(otherPage.getByRole('button', { name: 'Use this address' })).toHaveCount(0);
      // It names neither account.
      await expect(otherPage.getByRole('main')).not.toContainText(newAddress);
      await expect(otherPage.getByRole('main')).not.toContainText(account.email);
      if (javaScriptEnabled) await expectAccessible(otherPage, 'a link of another account');
      await otherPage.goto('/security');
      await expect(
        otherPage.getByRole('region', { name: 'E-mail address', exact: true }),
      ).toContainText(`Your account’s address is ${other.email}.`);
      await otherDevice.close();

      await page.goto(link);
      await page.getByRole('button', { name: 'Use this address' }).click();
      await expect(page.getByRole('status')).toHaveText(
        `Your e-mail address is now ${newAddress}.`,
      );
    });

    test('the current password confirms the change, however old the sign-in (ADR-0028 §3)', async ({
      page,
      accounts,
      account,
    }) => {
      const newAddress = `new-${test.info().testId}@example.org`;
      await forgetMail(newAddress);
      await signInWithForm(page, account);
      await accounts.signedInLongAgo(account.email);
      await page.reload();
      // No step comes first any more.
      await expect(page.getByRole('region', { name: 'Confirm it’s you' })).toHaveCount(0);
      const section = page.getByRole('region', { name: 'E-mail address', exact: true });
      const current = section.getByLabel('Your current password');
      await expect(current).toHaveAttribute('autocomplete', 'current-password');
      await section.getByLabel('New e-mail address').fill(newAddress);
      await current.fill('not the password');
      await section.getByRole('button', { name: 'Send the link' }).click();
      const summary = page.getByRole('region', { name: 'No link was sent' });
      await expect(summary).toContainText('The password is incorrect.');
      await expect(summary).toBeFocused();
      await expect(
        summary.getByRole('link', { name: 'The password is incorrect.' }),
      ).toHaveAttribute('href', '#email-factor-password');
      // What was typed stays, but never the password (ADR-0011 §6, clarification).
      await expect(section.getByLabel('New e-mail address')).toHaveValue(newAddress);
      if (!javaScriptEnabled) await expect(current).toHaveValue('');
      await expect(current).toHaveAttribute('aria-invalid', 'true');
      if (javaScriptEnabled) await expectAccessible(page, 'a wrong current password');

      await current.fill(account.password);
      await section.getByRole('button', { name: 'Send the link' }).click();
      await expect(section.getByRole('status')).toContainText(newAddress);
      await expect(summary).toHaveCount(0);
    });

    test('a refused address says why, next to the field, keeping what was typed (UI-10)', async ({
      page,
      account,
    }) => {
      await signInWithForm(page, account);
      const section = page.getByRole('region', { name: 'E-mail address', exact: true });
      await section.getByLabel('New e-mail address').fill(account.email);
      await section.getByLabel('Your current password').fill(account.password);
      await section.getByRole('button', { name: 'Send the link' }).click();
      const summary = page.getByRole('region', { name: 'No link was sent' });
      await expect(summary).toContainText('That is your address already.');
      await expect(summary).toBeFocused();
      await expect(
        summary.getByRole('link', { name: 'That is your address already.' }),
      ).toHaveAttribute('href', '#new-email');
      const field = section.getByLabel('New e-mail address');
      await expect(field).toHaveValue(account.email);
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      if (javaScriptEnabled) await expectAccessible(page, 'a refused address');
    });
  });
}

test('a passkey of the account sends the link in place of the password (ADR-0028 §3)', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  const newAddress = `new-${test.info().testId}@example.org`;
  await forgetMail(newAddress);
  await forceFlags(context, baseURL, { ...flags, passkeys: true });
  await withAuthenticator(page);
  await signInWithForm(page, account);
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByText('The passkey is added.')).toBeVisible();
  const section = page.getByRole('region', { name: 'E-mail address', exact: true });
  // Its fields say what they ask for: what this account can confirm a change with.
  await expect(section.getByRole('group', { name: 'Your password or a passkey' })).toBeVisible();
  await section.getByLabel('New e-mail address').fill(newAddress);
  await section.getByRole('button', { name: 'Use a passkey instead' }).click();
  await expect(section.getByRole('status')).toHaveText(
    `If ${newAddress} can be used, we’ve sent it a link. Your address changes once you confirm it through the link, within 30 minutes; until then it stays as it is.`,
  );
  await emailChangeLink(newAddress);
});

test('the account page links to the e-mail address while its flag is on (CODE-20)', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  const withAccountPage = { ...flags, 'account-page': true };
  await forceFlags(context, baseURL, withAccountPage);
  await signInWithForm(page, account);
  await page.goto('/account');
  const change = page.getByRole('link', { name: 'Change your e-mail address' });
  await expect(change).toHaveAttribute('href', '/security#email');
  await change.click();
  await expect(page).toHaveURL('/security#email');
  await expect(
    page
      .getByRole('region', { name: 'E-mail address', exact: true })
      .getByLabel('New e-mail address'),
  ).toBeVisible();

  await forceFlags(context, baseURL, { ...withAccountPage, 'email-change': false });
  await page.goto('/account');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Change your e-mail address' })).toHaveCount(0);
});

test('changing the address isn’t there while its flag is off (CODE-20)', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'email-change': false });
  await signInWithForm(page, account);
  await expect(page.getByRole('region', { name: 'E-mail address', exact: true })).toHaveCount(0);
  expect((await page.goto('/change-email/a-token'))?.status()).toBe(404);
});
