import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  expect,
  expectAccessible,
  forceFlags,
  openBarMenu,
  openRow,
  signIn,
  test,
} from './fixtures';

// The app runs, and an error gets a page of its own that says nothing of the error itself
// (ADR-0017 §3), signed out too.

/** What gives an error page its look: of the page, its card, its texts and its button. */
const lookOf = (page: Page) =>
  page.evaluate(() =>
    ['body', 'main', 'h1', 'main p', 'main a'].map((selector) => {
      const elements = [...document.querySelectorAll(selector)];
      const shown = elements.find((element) => element.checkVisibility());
      if (!shown) return selector;
      const { x, y, width, height } = shown.getBoundingClientRect();
      const style = getComputedStyle(shown);
      const { color, backgroundColor, borderRadius } = style;
      const { fontFamily, fontSize, fontWeight, lineHeight } = style;
      const box = selector === 'body' || selector === 'h1' ? {} : { x, y, width, height };
      const border = style.borderTopWidth === '0px' ? 'none' : style.borderTopColor;
      // Without the empty shadows that Tailwind puts before its own.
      const shadow = style.boxShadow.replaceAll('rgba(0, 0, 0, 0) 0px 0px 0px 0px, ', '');
      return {
        ...{ selector, box, color, backgroundColor, borderRadius, border, shadow },
        ...{ fontFamily, fontSize, fontWeight, lineHeight },
      };
    }),
  );

test('an unknown address shows the error page, in English and accessible', async ({
  page,
  context,
  baseURL,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true });
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  await expect(page).toHaveTitle('You can’t open this page · Householdr');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('main')).toHaveText(
    /^\s*You can’t open this page\s*The address may be wrong, or the page isn’t open to you\.\s*Go to the start page\s*$/,
  );
  await expectAccessible(page);
  await page.getByRole('link', { name: 'Go to the start page' }).click();
  await expect(page).toHaveURL('/sign-in');
});

test('a page that fails says so, without the error', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
  await signIn(page, account, '/');
  // What the server answers when the page's load fails.
  const error = { status: 500, message: 'a detail of the error' };
  await page.route('**/security/__data.json*', (route) =>
    route.fulfill({
      contentType: 'text/sveltekit-data',
      body: `${JSON.stringify({ type: 'data', nodes: [{ type: 'skip' }, { type: 'error', error }] })}\n`,
    }),
  );
  await (await openBarMenu(page)).getByRole('link', { name: 'Security' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Something went wrong');
  await expect(page).toHaveTitle('Something went wrong · Householdr');
  await expect(page.getByText('a detail of the error')).toHaveCount(0);
  await expectAccessible(page);
});

test('a form that fails says so too, and the heading takes the focus', async ({
  page,
  context,
  baseURL,
  account,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
  await signIn(page, account, '/');
  await page.goto('/account');
  await openRow(page, 'Your name');
  const error = { status: 500, message: 'a detail of the error' };
  await page.route('**/account?/name', (route) =>
    route.fulfill({ status: 500, json: { type: 'error', status: 500, error } }),
  );
  await page.getByRole('textbox', { name: 'Your name' }).press('Enter');
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Something went wrong');
  await expect(heading).toBeFocused();
  await expect(page.getByText('a detail of the error')).toHaveCount(0);
});

test.describe('without the service worker, whose requests `page.route` doesn’t see', () => {
  test.use({ serviceWorkers: 'block' });

  test('an error before any page can be drawn has one too', async ({
    page,
    context,
    baseURL,
    account,
  }) => {
    await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
    await signIn(page, account, '/');
    // Someone else's household, or none: the guard answers before there is a page (ADR-0017 §2).
    const address = `/households/${crypto.randomUUID()}`;
    expect((await page.goto(address))?.status()).toBe(404);
    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toHaveText('You can’t open this page');
    await expectAccessible(page, 'not found');
    // It looks like the app's own, although it has a stylesheet of its own.
    const plain = await lookOf(page);
    await page.goto('/no-such-page');
    expect(await lookOf(page)).toEqual(plain);

    const html = readFileSync(new URL('../src/error.html', import.meta.url), 'utf8');
    for (const [status, title] of [
      [403, 'You can’t open this page'],
      [500, 'Something went wrong'],
    ] as const) {
      const body = html.replace('%sveltekit.status%', String(status));
      await page.route(`**${address}`, (route) =>
        route.fulfill({ status, contentType: 'text/html', body }),
      );
      await page.goto(address);
      await expect(heading).toHaveText(title);
      await expectAccessible(page, String(status));
    }
    await page.getByRole('link', { name: 'Go to the start page' }).click();
    await expect(page).toHaveURL('/');
  });
});
