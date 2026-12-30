import type { Page } from '@playwright/test';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// Opening a page without a connection shows one of our own, and nothing of the household is kept
// for it (ADR-0019 §7, clarification).

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, {
    'sign-in': true,
    onboarding: true,
    'choose-language': true,
  });
});

const title = 'You’re not connected';

/** Waits until the service worker that the page registered runs, with what it keeps. */
const ready = (page: Page) =>
  page.evaluate(async () => {
    const { active } = await navigator.serviceWorker.ready;
    if (active?.state !== 'activated') {
      await new Promise((resolve) => active?.addEventListener('statechange', resolve));
    }
  });

/** The language of the service worker that runs, and of the one that waits to take its place. */
const workers = (page: Page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const language = (worker?: ServiceWorker | null) =>
      worker ? new URL(worker.scriptURL).searchParams.get('language') : null;
    return { active: language(registration?.active), waiting: language(registration?.waiting) };
  });

/** The address of everything the browser keeps for the site in Cache Storage. */
const kept = (page: Page) =>
  page.evaluate(async () => {
    const caches = await Promise.all(
      (await self.caches.keys()).map((name) => self.caches.open(name)),
    );
    const requests = await Promise.all(caches.map((cache) => cache.keys()));
    return requests.flat().map(({ url }) => new URL(url).pathname);
  });

/**
 * Opens `path` from the page itself: `goto` and `reload` wait until the app runs its scripts
 * (`fixtures.ts`), and the page for when there is no connection has none.
 */
const open = (page: Page, path?: string) =>
  page.evaluate((to) => {
    location.assign(to ?? location.href);
  }, path);

test('without a connection a page says so, and trying again opens it once there is one', async ({
  page,
  context,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await ready(page);

  await context.setOffline(true);
  await open(page, `/households/${id}/tasks?from=setup`);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText(title);
  await expect(page).toHaveTitle(`${title} · Householdr`);
  await expect(page.getByText('Ash Lane')).toHaveCount(0);
  await expect
    .poll(() =>
      page
        .getByRole('img', { name: 'Householdr' })
        .evaluate((logo: HTMLImageElement) => logo.naturalWidth),
    )
    .toBeGreaterThan(0);
  await expect(page.locator('body')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expectAccessible(page, 'no connection');

  // Still without one, the button leads to the same page.
  const again = page.getByRole('link', { name: 'Try again' });
  await again.click();
  await expect(heading).toHaveText(title);

  await context.setOffline(false);
  await again.click();
  await expect(heading).toHaveText('Tasks');
  await expect(page).toHaveURL(`/households/${id}/tasks?from=setup`);

  // Reloading an open page is the same.
  await context.setOffline(true);
  await open(page);
  await expect(heading).toHaveText(title);

  // Only that page and its parts are kept.
  expect(await kept(page)).toEqual([
    '/not-connected.en.html',
    '/error.css',
    '/not-connected.js',
    '/logo.svg',
  ]);
});

test('it fits 320 px, also with text at 200% (UI-16)', async ({ page, context }) => {
  await page.goto('/sign-in');
  await ready(page);
  await context.setOffline(true);
  await open(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await page.setViewportSize({ width: 320, height: 640 });
  for (const size of ['200%', '100%']) {
    const width = await page.evaluate((fontSize) => {
      document.documentElement.style.fontSize = fontSize;
      return document.documentElement.scrollWidth;
    }, size);
    expect(width, size).toBeLessThanOrEqual(320);
  }
});

test('it is in the language of the app, and in another once the app was closed', async ({
  page,
  context,
  account,
}) => {
  await signIn(page, account, '/');
  await page.goto('/account/language');
  await ready(page);
  await page.getByLabel('Your language').selectOption({ label: 'Nederlands' });
  await page.getByRole('button', { name: 'Save your language and country' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  // Another worker waits while a page is open: taking over would cut off a page on its way through the
  // one before it, such as the next one here.
  await expect.poll(() => workers(page)).toEqual({ active: 'en', waiting: 'nl' });
  await page.goto('/how-it-works');
  expect(await workers(page)).toEqual({ active: 'en', waiting: 'nl' });

  // With the app closed it takes the place of the other, and of what that one kept.
  await page.close();
  const again = await context.newPage();
  await again.goto('/account');
  await expect.poll(() => workers(again)).toEqual({ active: 'nl', waiting: null });
  await expect
    .poll(() => kept(again))
    .toEqual(['/not-connected.nl.html', '/error.css', '/not-connected.js', '/logo.svg']);
  await again.goto('/account');
  await context.setOffline(true);
  await open(again);
  await expect(again.locator('html')).toHaveAttribute('lang', 'nl');
  await expect(again.getByRole('heading', { level: 1 })).toHaveText('Je hebt geen verbinding');
  await expectAccessible(again, 'no connection, in Dutch');
});

test('a task marked done on the open plan still waits there and is sent', async ({
  page,
  context,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await ready(page);
  await page.goto(`/households/${id}/plan`);
  const dishes = page.getByRole('checkbox', { name: /^Done: Dishes, / }).first();

  await context.setOffline(true);
  await dishes.click();
  await expect(dishes).toBeChecked();
  await expect(page.getByText('Not sent yet. Keep this page open until it’s sent.')).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
});

test('an open page stays when the connection goes while it loads again', async ({
  page,
  context,
  accounts,
  account,
  isMobile,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await ready(page);
  // Live updates load the plan once more as it opens (ADR-0019 §3); that request is lost on its way.
  const asked = Promise.withResolvers<undefined>();
  const lost = Promise.withResolvers<undefined>();
  await page.route(
    '**/plan/__data.json*',
    async (route) => {
      asked.resolve(undefined);
      await lost.promise;
      await route.abort('internetdisconnected');
    },
    { times: 1 },
  );
  await page.goto(`/households/${id}/plan`);
  await asked.promise;
  await context.setOffline(true);
  const failed = page.waitForEvent('requestfailed', (request) =>
    request.url().includes('/plan/__data.json'),
  );
  lost.resolve(undefined);
  await failed;
  const loaded = page.waitForResponse(
    (response) => response.url().includes('/plan/__data.json') && response.ok(),
  );
  const dishes = page.getByRole('checkbox', { name: /^Done: Dishes, / }).first();
  await dishes.click();
  await expect(page.getByText('Not sent yet. Keep this page open until it’s sent.')).toBeVisible();

  // Once there is a connection, what waited is sent, and the live updates load the page again.
  await context.setOffline(false);
  // No list changes under a mouse that rests on it (ADR-0019 §4), as it does on the task just ticked.
  if (!isMobile) {
    await expect(page.getByRole('button', { name: 'Load again' })).toBeVisible();
    await page.mouse.move(0, 0);
  }
  expect((await loaded).status()).toBe(200);
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
});

test('a link with a token, a download and an error of the server stay as they were', async ({
  page,
  context,
  account,
}) => {
  await signIn(page, account, '/');
  await page.goto('/account');
  await ready(page);
  // The server's own answer goes through as it is.
  expect((await page.goto('/households/00000000-0000-4000-8000-000000000000'))?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('You can’t open this page');

  await page.goto('/account');
  await context.setOffline(true);
  for (const path of ['/reset-password/secret', '/calendar/secret.ics', '/account/export']) {
    await expect(page.goto(path), path).rejects.toThrow('ERR_INTERNET_DISCONNECTED');
    await expect(page.getByText(title)).toHaveCount(0);
  }
});
