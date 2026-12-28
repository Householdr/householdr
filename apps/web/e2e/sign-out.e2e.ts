import { expect, expectAccessible, forceFlags, signIn, signInWithForm, test } from './fixtures';

// Every page that needs a sign-in ends with a button to sign out (ADR-0010 §6, clarification).

const flags = { 'sign-in': true, onboarding: true, walkthrough: true };

/** Two tests, as each page takes a sign-in of its own. */
const pages = {
  'in a household': ['', '/plan', '/tasks', '/balances', '/settings', '/availability'].map(
    (path) => `/households/[household]${path}`,
  ),
  'outside one': [
    ...['/', '/account', '/account/delete', '/security', '/notification-settings'],
    ...['/how-it-works', '/households/new', '/approve-device', '/paused'],
  ],
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    for (const [where, paths] of Object.entries(pages)) {
      test(`signs out from any page that needs a sign-in, ${where}`, async ({
        page,
        context,
        baseURL,
        accounts,
        account,
      }) => {
        await forceFlags(context, baseURL, flags);
        await accounts.addSecondFactor(account.email);
        const id = await accounts.addHousehold(account.email, 'Ash Lane');
        for (const path of paths) {
          await signIn(page, account, `/households/${id}`);
          await page.goto(path.replace('[household]', id));
          await page.getByRole('button', { name: 'Sign out', exact: true }).click();
          await expect(page).toHaveURL('/sign-in');
          await page.goto(`/households/${id}`);
          await expect(page).toHaveURL(`/sign-in?next=/households/${id}`);
        }
      });
    }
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

for (const width of [390, 844, 1280]) {
  test(`the button starts where the page does, at ${String(width)} px wide`, async ({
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
    await page.setViewportSize({ width, height: 800 });
    // The second has the narrow column.
    for (const path of ['', '/settings']) {
      await page.goto(`/households/${id}${path}`);
      const heading = await page.getByRole('heading', { level: 1 }).boundingBox();
      const button = await page.getByRole('button', { name: 'Sign out' }).boundingBox();
      expect(button?.x, path).toBe(heading?.x);
    }
  });
}

test('comes and goes with the pages, without loading them anew', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const signOut = page.getByRole('button', { name: 'Sign out', exact: true });
  await signInWithForm(page, account, `/households/${id}`);
  await expect(signOut).toHaveCount(1);

  // Pages that anyone may open aren't about the account signed in.
  for (const path of ['/sign-in', '/forgot-password', '/recovery-code', '/sign-up']) {
    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    await expect(signOut, path).toHaveCount(0);
  }
  // The page a new device gets has its own, and an error page leads to the start page.
  await page.goto('/signed-in');
  await expect(page.getByRole('main').getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(signOut).toHaveCount(1);
  for (const path of ['/no-such-page', `/households/${id}/tasks/${id}`]) {
    await page.goto(path);
    await expect(page.getByRole('link', { name: 'Go to the start page' })).toBeVisible();
    await expect(signOut, path).toHaveCount(0);
  }
});
