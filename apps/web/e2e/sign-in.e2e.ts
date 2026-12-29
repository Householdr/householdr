import { expect, expectAccessible, test } from './fixtures';
import { accessibilityUrl } from './global-setup';

// Signing in with a password (ADR-0010 §2).

/** An address without an account, of this test's own, so failures elsewhere don't count. */
const unknownAddress = () => `nobody-${test.info().testId}@example.org`;

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('signs in, with a password manager’s help', async ({ page, context, account }) => {
      await page.goto('/sign-in');
      await expect(page).toHaveTitle('Sign in to Householdr');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to Householdr');
      // For whoever opens the address without knowing what it is.
      await expect(
        page.getByText('Householdr divides household chores fairly among the members'),
      ).toBeVisible();
      // What password managers fill in (UI-14).
      await expect(page.getByLabel('E-mail address')).toHaveAttribute('autocomplete', 'username');
      await expect(page.getByLabel('Password')).toHaveAttribute('autocomplete', 'current-password');
      // The instance's accessibility statement, also for whoever can't get in (ADR-0011 §9).
      await expect(
        page.getByRole('link', { name: 'Read the accessibility statement (opens in a new tab)' }),
      ).toHaveAttribute('href', accessibilityUrl);
      if (javaScriptEnabled) await expectAccessible(page);
      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByLabel('Password').fill(account.password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page).toHaveURL('/');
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
      await page.getByLabel('E-mail address').fill(email);
      await page.getByLabel('Password').fill('not the password');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      const summary = page.getByRole('region', { name: 'Signing in didn’t work' });
      await expect(summary).toHaveText(/The e-mail address or the password is incorrect\./);
      await expect(summary).toBeFocused();
      await expect(page.getByLabel('E-mail address')).toHaveValue(email);
      if (javaScriptEnabled) await expectAccessible(page, 'signing in failed');
    });
  });
}
