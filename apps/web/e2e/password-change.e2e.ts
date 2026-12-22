import { expect, expectAccessible, forceFlags, signInWithForm, test } from './fixtures';
import { forgetMail, mailTo } from './mail';

// Setting a new password on the security page (ADR-0010 §2, §6, ADR-0018 §2), and the e-mail that
// says so (ADR-0014 §2). Behind its release flag (CODE-20).

const flags = { 'sign-in': true, 'password-change': true };

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });
    test.beforeEach(async ({ context, baseURL }) => {
      await forceFlags(context, baseURL, flags);
    });

    test('a member changes their password, and is e-mailed that it was', async ({
      page,
      account,
    }) => {
      await forgetMail(account.email);
      await signInWithForm(page, account);
      const section = page.getByRole('region', { name: 'Password', exact: true });
      await expect(section).toContainText('Your password signs in with your e-mail address.');
      const field = section.getByLabel('New password');
      // What password managers fill in (UI-14).
      await expect(field).toHaveAttribute('autocomplete', 'new-password');
      await expect(field).toHaveAccessibleDescription(
        'At least 12 characters, and no other rules.',
      );
      if (javaScriptEnabled) await expectAccessible(page, 'the password section');

      const newPassword = `a new password for ${test.info().project.name}`;
      await field.fill(newPassword);
      await section.getByRole('button', { name: 'Change the password' }).click();
      await expect(section.getByRole('status')).toHaveText(
        'The new password is saved. Your other devices stay signed in.',
      );
      if (javaScriptEnabled) await expectAccessible(page, 'the password saved');
      const mail = await mailTo(
        account.email,
        'A new password was set for your Householdr account',
      );
      expect(mail).toContain('sign out all other devices');

      // The new password signs in; the old one no longer does.
      await page.getByRole('button', { name: 'Sign out' }).first().click();
      await expect(page).toHaveURL('/sign-in');
      await signInWithForm(page, { ...account, password: newPassword });
    });
  });
}

test('the password section isn’t there while its flag is off (CODE-20)', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'password-change': false });
  await signInWithForm(page, account);
  await expect(page.getByRole('region', { name: 'Password', exact: true })).toHaveCount(0);
});
