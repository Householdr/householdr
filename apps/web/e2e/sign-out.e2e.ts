import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// Every page of a household ends with a button to sign out (ADR-0010 §6, clarification).

const flags = { 'sign-in': true, onboarding: true };

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('signs out from any page of a household', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const pages = ['', '/plan', '/tasks', '/balances', '/settings', '/availability'];
      for (const path of pages) {
        await signIn(page, account, `/households/${id}`);
        await page.goto(`/households/${id}${path}`);
        await page.getByRole('button', { name: 'Sign out' }).click();
        await expect(page).toHaveURL('/sign-in');
        await page.goto(`/households/${id}`);
        await expect(page).toHaveURL('/sign-in');
      }
    });
  });
}

test('the button is the last thing the keyboard reaches, and fits 320 px at 200% (UI-7, UI-16)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  await page.getByRole('main').getByRole('link').last().focus();
  await page.keyboard.press('Tab');
  await expect(signOut).toBeFocused();
  await expect(signOut).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await expectAccessible(page, 'a household page');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/sign-in');
});
