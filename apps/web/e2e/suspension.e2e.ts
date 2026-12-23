import { expect, expectAccessible, forceFlags, signInWithForm, test } from './fixtures';

// Signing in to a suspended account says that it is, and nothing else (ADR-0018 §8, clarifications).

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, { 'sign-in': true });
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a suspended account isn’t signed in, and reads whom to contact', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.suspend(account.email);
      await page.goto('/sign-in');
      await signInWithForm(page, account);
      await expect(page).toHaveURL('/suspended');
      await expect(page).toHaveTitle('Account suspended · Householdr');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('This account is suspended');
      await expect(
        page.getByText('For questions, contact whoever runs this Householdr.'),
      ).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page);
      // Nobody is signed in.
      await page.goto('/security');
      await expect(page).toHaveURL('/sign-in');
    });
  });
}

test('the page of a paused household says how long it is kept', async ({ page, account }) => {
  await page.goto('/sign-in');
  await signInWithForm(page, account);
  await expect(page).not.toHaveURL('/sign-in');
  // The page itself: who is led there is the guard's, and only children with an account are.
  await page.goto('/paused');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This household is paused');
  await expect(page.getByText('It is kept for 6 months')).toBeVisible();
  await expectAccessible(page);
});
