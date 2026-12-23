import {
  expect,
  expectAccessible,
  forceFlags,
  signInWithForm,
  test,
  withAuthenticator,
} from './fixtures';
import { forgetMail, mailTo } from './mail';
import { create, fillIn, household, openSignUpLink } from './sign-up';

// Setting a new password on the security page, with the current password or a passkey (ADR-0010
// §2, ADR-0018 §2, ADR-0028 §3), and the e-mail that says so (ADR-0014 §2). Behind its release flag
// (CODE-20).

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
      const current = section.getByLabel('Your current password');
      await expect(current).toHaveAttribute('autocomplete', 'current-password');
      await current.fill(account.password);
      await section.getByRole('button', { name: 'Change the password' }).click();
      await expect(section.getByRole('status')).toHaveText(
        'The new password is saved. Your other devices stay signed in.',
      );
      // Focus goes back to the section, where what happened is said (UI-10).
      if (javaScriptEnabled) {
        await expect(section.getByRole('heading', { name: 'Password' })).toBeFocused();
        await expectAccessible(page, 'the password saved');
      }
      const mail = await mailTo(
        account.email,
        'A new password was set for your Householdr account',
      );
      expect(mail).toContain('sign out all other devices');

      // The old password no longer signs in; the new one does.
      await page.getByRole('button', { name: 'Sign out' }).first().click();
      await expect(page).toHaveURL('/sign-in');
      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByLabel('Password').fill(account.password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.getByRole('region', { name: 'Signing in didn’t work' })).toHaveText(
        /The e-mail address or the password is incorrect\./,
      );
      await signInWithForm(page, { ...account, password: newPassword });
    });

    test('says why a new password is refused', async ({ page, account }) => {
      await signInWithForm(page, account);
      const section = page.getByRole('region', { name: 'Password', exact: true });
      // The browser's own check comes first (UI-2); the server's is what a browser without one sees.
      const field = section.getByLabel('New password');
      await expect(field).toHaveAttribute('minlength', '12');
      await section.locator('form').evaluate((form: HTMLFormElement) => {
        form.noValidate = true;
      });
      await field.fill('too short');
      await section.getByRole('button', { name: 'Change the password' }).click();
      const summary = page.getByRole('region', { name: 'The password wasn’t saved' });
      await expect(summary).toHaveText(/Use at least 12 characters\./);
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveAttribute('href', '#new-password');
      // The password never comes back from the server (ADR-0011 §6, clarification).
      await expect(section.getByLabel('New password')).toHaveValue(
        javaScriptEnabled ? 'too short' : '',
      );
      await expect(section.getByLabel('New password')).toHaveAttribute('aria-invalid', 'true');
      if (javaScriptEnabled) await expectAccessible(page, 'the password refused');

      // A wrong current password is said next to it (ADR-0028 §3).
      await section.getByLabel('New password').fill('a long enough new password');
      await section.getByLabel('Your current password').fill('not the password');
      await section.getByRole('button', { name: 'Change the password' }).click();
      await expect(summary).toHaveText(/The password is incorrect\./);
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveAttribute('href', '#password-factor-password');
      await expect(section.getByLabel('Your current password')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      await expect(section.getByLabel('Your current password')).toHaveAccessibleDescription(
        'The password is incorrect.',
      );
      // The old password still signs in.
      await page.getByRole('button', { name: 'Sign out' }).first().click();
      await expect(page).toHaveURL('/sign-in');
      await signInWithForm(page, account);
    });
  });
}

test.describe('an account with only a passkey', () => {
  // A browser in Brussels: the household's country is filled in from its time zone.
  test.use({ timezoneId: 'Europe/Brussels' });

  test('adds a password, which then signs in', async ({ page, context, baseURL }) => {
    await forceFlags(context, baseURL, { ...flags, onboarding: true, passkeys: true });
    await withAuthenticator(page);
    const { email } = await openSignUpLink(page);
    await fillIn(page);
    await create(page).click();
    await expect(page).toHaveURL(household);
    const home = new URL(page.url()).pathname;

    await page.goto('/security');
    const section = page.getByRole('region', { name: 'Password', exact: true });
    await expect(section).toContainText(
      'Your account has no password: you sign in with your passkeys.',
    );
    // Password managers save it under the address it signs in with (UI-14).
    await expect(section.locator('input[autocomplete="username"]')).toHaveValue(email);
    await expectAccessible(page, 'no password yet');
    const password = 'a first password for this account';
    await section.getByLabel('New password').fill(password);
    // Without a password, one of the account's passkeys confirms it (ADR-0028 §3).
    await expect(section).toContainText(
      'Your browser asks for one of your passkeys when you continue.',
    );
    await expect(section.getByLabel('Your current password')).toHaveCount(0);
    await section.getByRole('button', { name: 'Add a password' }).click();
    await expect(section.getByRole('status')).toHaveText(
      'The new password is saved. Your other devices stay signed in.',
    );
    await expect(section).toContainText('Your password signs in with your e-mail address.');

    await page
      .getByRole('list', { name: 'Signed-in devices' })
      .getByRole('button', { name: 'Sign out' })
      .click();
    await expect(page).toHaveURL('/sign-in');
    await signInWithForm(page, { email, password }, home);
  });
});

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
