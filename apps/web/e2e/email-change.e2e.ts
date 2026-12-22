import { expect, expectAccessible, forceFlags, signInWithForm, test } from './fixtures';
import { emailChangeLink, forgetMail, mailTo } from './mail';

// Changing the account's e-mail address on the security page, confirmed by a link to the new one
// while signed in to the account (ADR-0010 §1, §2, §6, ADR-0017 §2), and the e-mail that tells the
// previous one (ADR-0014 §2). Behind its release flag (CODE-20).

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
      expect(notice).toContain('Sign in with a passkey if you have one');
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
      await expect(page.getByRole('link', { name: 'Continue to Householdr' })).toHaveAttribute(
        'href',
        '/',
      );
      if (javaScriptEnabled) await expectAccessible(page, 'a link that no longer works');
    });
  });
}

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
