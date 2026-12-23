import { readFileSync } from 'node:fs';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// The app runs, and an error gets a page of its own that says nothing of the error itself
// (ADR-0017 §3), signed out too.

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
  await page.getByRole('link', { name: 'Security', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Something went wrong');
  await expect(page).toHaveTitle('Something went wrong · Householdr');
  await expect(page.getByText('a detail of the error')).toHaveCount(0);
  await expectAccessible(page);
});

test('an error before any page can be drawn has one too, in both languages', async ({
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
  const headings = page.getByRole('heading', { level: 1 });
  await expect(headings).toHaveText([
    'You can’t open this page',
    'Je kunt deze pagina niet openen',
  ]);
  await expectAccessible(page, 'not found');

  const html = readFileSync(new URL('../src/error.html', import.meta.url), 'utf8');
  await page.route(`**${address}`, (route) =>
    route.fulfill({
      status: 500,
      contentType: 'text/html',
      body: html.replace('%sveltekit.status%', '500'),
    }),
  );
  await page.goto(address);
  await expect(headings).toHaveText(['Something went wrong', 'Er ging iets mis']);
  await expectAccessible(page, 'failed');
  await page.getByRole('link', { name: 'Go to the start page' }).click();
  await expect(page).toHaveURL('/');
});
