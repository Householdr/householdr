import {
  expect,
  expectAccessible,
  forceFlags,
  openBarMenu,
  signIn,
  signInWithForm,
  signOut,
  test,
} from './fixtures';

// Every page that needs a sign-in has a menu in the bar at the top, to sign out among others (ADR-0048
// §2).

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
          await signOut(page);
          await expect(page).toHaveURL('/sign-in');
          await page.goto(`/households/${id}`);
          await expect(page).toHaveURL(`/sign-in?next=/households/${id}`);
        }
      });
    }
  });
}

test('the menu works with the keyboard, and fits 320 px at 200% (UI-7, UI-16)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'choose-language': true });
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  const bar = page.getByRole('banner');
  const opener = bar.locator('summary');
  const button = bar.getByRole('button', { name: 'Sign out' });
  // The logo leads to the start page, and the menu comes after it.
  await bar.getByRole('link', { name: 'Householdr' }).focus();
  await page.keyboard.press('Tab');
  await expect(opener).toBeFocused();
  await expect(opener).toHaveAccessibleName('Menu of Robin');
  await page.keyboard.press('Enter');
  for (const name of ['Your account', 'Security', 'How it works', 'Language']) {
    await page.keyboard.press('Tab');
    await expect(bar.getByRole('link', { name, exact: true })).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await expect(button).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await expectAccessible(page, 'the open menu');

  // Escape leads back to what opened it, and going on past its end closes it.
  await page.keyboard.press('Escape');
  await expect(button).toBeHidden();
  await expect(opener).toBeFocused();
  await page.keyboard.press('Enter');
  await button.focus();
  await page.keyboard.press('Tab');
  await expect(button).toBeHidden();

  await opener.focus();
  await page.keyboard.press('Enter');
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/sign-in');
});

test('the menu closes on the next page and when someone presses elsewhere', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'choose-language': true });
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  const bar = page.getByRole('banner');
  const button = bar.getByRole('button', { name: 'Sign out' });
  // Opening it moves nothing on the page.
  const heading = page.getByRole('heading', { level: 1 });
  const before = await heading.boundingBox();
  await openBarMenu(page);
  await expect(button).toBeVisible();
  expect(await heading.boundingBox()).toEqual(before);
  await page.mouse.click(5, 600);
  await expect(button).toBeHidden();
  await openBarMenu(page);
  await bar.getByRole('link', { name: 'Security' }).click();
  await expect(page).toHaveURL('/security');
  await expect(button).toBeHidden();
  await page.goto('/account');
  await openBarMenu(page);
  await bar.getByRole('link', { name: 'Language' }).click();
  await expect(page).toHaveURL('/account/language');
  await expect(button).toBeHidden();
  await bar.getByRole('link', { name: 'Householdr' }).click();
  await expect(page).toHaveURL(`/households/${id}`);
});

test('a menu opened before the page’s scripts run stays open once they do', async ({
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
  const scripts = Promise.withResolvers<undefined>();
  await page.route(/\/_app\/immutable\/en\/entry\/start\./, async (route) => {
    await scripts.promise;
    await route.continue();
  });
  const root = page.locator('html');
  const opened = page.goto('/security');
  await expect(page).toHaveURL('/security');
  const bar = await openBarMenu(page);
  await expect(root).not.toHaveAttribute('data-hydrated');
  scripts.resolve(undefined);
  await opened;
  await bar.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL('/sign-in');
});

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
  const menu = page.getByRole('banner').locator('summary');
  await signInWithForm(page, account, `/households/${id}`);
  await expect(menu).toHaveCount(1);

  // Pages that anyone may open aren't about the account signed in.
  for (const path of ['/sign-in', '/forgot-password', '/recovery-code', '/sign-up']) {
    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    await expect(menu, path).toHaveCount(0);
  }
  // The page a new device gets has its own, and an error page leads to the start page.
  await page.goto('/signed-in');
  await expect(page.getByRole('main').getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(menu).toHaveCount(0);
  for (const path of ['/no-such-page', `/households/${id}/tasks/${id}`]) {
    await page.goto(path);
    await expect(page.getByRole('link', { name: 'Go to the start page' })).toBeVisible();
    await expect(menu, path).toHaveCount(0);
  }
});

for (const from of ['the menu', 'the page of a new device']) {
  test(`without a connection, ${from} says that they are still signed in`, async ({
    page,
    context,
    baseURL,
    accounts,
    account,
  }) => {
    await forceFlags(context, baseURL, flags);
    await accounts.addSecondFactor(account.email);
    const id = await accounts.addHousehold(account.email, 'Ash Lane');
    const path = from === 'the menu' ? `/households/${id}` : '/signed-in';
    await signIn(page, account, `/households/${id}`);
    await page.goto(path);
    if (from === 'the menu') await openBarMenu(page);
    const button = page.getByRole('button', { name: 'Sign out', exact: true });
    const said = page.getByRole('alert');

    await context.setOffline(true);
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await button.click();
      await expect(said).toHaveText(
        'There was no connection, so you’re still signed in here. Sign out again once there is one.',
      );
      await expect(page).toHaveURL(path);
      await expect(button).toBeFocused();
    }
    await expect(said).toBeInViewport({ ratio: 1 });
    await expectAccessible(page, 'still signed in');

    // Also where the menu is higher than the window (UI-16).
    await page.setViewportSize({ width: 320, height: 640 });
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    await button.click();
    await expect(said).toBeInViewport({ ratio: 1 });

    await context.setOffline(false);
    await button.click();
    await expect(page).toHaveURL('/sign-in');
  });
}

test('a fault of the server while signing out is no lost connection', async ({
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
  // The app's own answer, and one of what stands before it.
  const json = JSON.stringify({ type: 'error', error: { message: 'Internal Error', status: 500 } });
  for (const answer of [
    { status: 500, contentType: 'application/json', body: json },
    { status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' },
  ]) {
    await page.goto(`/households/${id}`);
    await page.route('**/security?/signOut', (route) => route.fulfill(answer));
    const bar = await openBarMenu(page);
    await bar.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Something went wrong');
    await expect(page.getByText('Try again in a moment.')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.unroute('**/security?/signOut');
  }
});
