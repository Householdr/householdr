import {
  addPasskeyOnPage,
  deviceOf,
  expect,
  expectAccessible,
  signInToSecurity,
  signInWithForm,
  test,
  withAuthenticator,
} from './fixtures';
import { forgetMail, mailTo } from './mail';

// Getting back into an account with its e-mail address and a recovery code (ADR-0030 §1).

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a code gets someone back in, who chooses a new password', async ({
      page,
      accounts,
      account,
    }) => {
      const code = await accounts.leaveOneRecoveryCode(account.email);
      await forgetMail(account.email);
      await page.goto('/forgot-password');
      await page.getByRole('link', { name: 'Can’t read your e-mail? Use a recovery code' }).click();
      await expect(page).toHaveTitle('Get back in with a recovery code · Householdr');
      if (javaScriptEnabled) await expectAccessible(page, 'recovery code');

      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByLabel('Recovery code').fill('AAAA-AAAA-AAAA-AAAA');
      await page.getByRole('button', { name: 'Continue' }).click();
      const summary = page.getByRole('region', { name: 'Getting back in didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary).toContainText('The e-mail address or the recovery code is incorrect');
      await expect(page.getByLabel('E-mail address')).toHaveValue(account.email);
      if (javaScriptEnabled) await expectAccessible(page, 'wrong recovery code');

      await page.getByLabel('Recovery code').fill(code.toLowerCase());
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page).toHaveURL('/reset-password');
      const password = `a new password for ${test.info().project.name}`;
      await page.getByLabel('New password').fill(password);
      await page.getByRole('button', { name: 'Save the new password' }).click();
      // It was the last one, so ten new ones come first.
      const codes = page.getByRole('list', { name: 'Your recovery codes' });
      await expect(codes.getByRole('listitem')).toHaveCount(10);
      await page.getByRole('link', { name: 'Continue' }).click();
      await expect(page).toHaveURL('/sign-in?password=changed');
      await mailTo(
        account.email,
        'Someone got back into your Householdr account with a recovery code',
      );
      await signInWithForm(page, { ...account, password });
    });
  });
}

test('a code gets someone back in, who adds a new passkey', async ({
  page,
  browser,
  accounts,
  account,
}) => {
  const old = await deviceOf(browser, 'old');
  const there = await old.newPage();
  await withAuthenticator(there);
  await signInToSecurity(there, account);
  await addPasskeyOnPage(there, account.password);
  const code = await accounts.leaveOneRecoveryCode(account.email);

  await withAuthenticator(page);
  await page.goto('/recovery-code');
  await page.getByLabel('E-mail address').fill(account.email);
  await page.getByLabel('Recovery code').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Add a new passkey' }).click();
  await expect(page.getByRole('heading', { name: 'Your recovery codes' })).toBeFocused();
  await page.getByRole('link', { name: 'Continue' }).click();
  await expect(page).toHaveURL('/sign-in?passkey=added');
  await there.goto('/security');
  await expect(there).toHaveURL('/sign-in');
  await old.close();
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page).toHaveURL('/');
});
