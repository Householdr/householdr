import type { Page } from '@playwright/test';
import { deviceOf, expect, forceFlags, test } from './fixtures';

// A page a test opens runs its scripts before the test acts on it (TEST-7). A test that selected a
// field's text while Svelte was still taking over the page lost the selection, and typed after
// the text instead of over it: a task renamed "Hoover" was saved as "VacuumHoover".

/**
 * Holds the app's start script back on `page` for a second, as on a slow phone, and counts how
 * often it did: a load that held none back would no longer test the wait. It counts rather than
 * expects one per load, as SvelteKit could fetch the script more than once and the wait still work.
 */
async function slowScripts(page: Page) {
  const held = { count: 0 };
  await page.route(/\/_app\/immutable\/en\/entry\/start\./, async (route) => {
    held.count += 1;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });
  return held;
}

/** Reads the mark once, without waiting for it. */
const marked = async (page: Page) => await page.locator(':root').getAttribute('data-hydrated');

test('a page a test opens or reloads runs its scripts before the test goes on', async ({
  page,
  context,
  baseURL,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true });
  const held = await slowScripts(page);
  await page.goto('/sign-in');
  expect(await marked(page)).toBe('');
  const opened = held.count;
  expect(opened).toBeGreaterThan(0);

  await page.reload();
  expect(await marked(page)).toBe('');
  expect(held.count).toBeGreaterThan(opened);
});

test('a page on another device a test sets up runs its scripts before the test goes on', async ({
  browser,
}) => {
  const device = await deviceOf(browser, 'other', { 'sign-in': true });
  try {
    const page = await device.newPage();
    const held = await slowScripts(page);
    await page.goto('/sign-in');
    expect(await marked(page)).toBe('');
    expect(held.count).toBeGreaterThan(0);
  } finally {
    await device.close();
  }
});

test('a page whose scripts never run fails the test, saying so', async ({
  page,
  context,
  baseURL,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true });
  await page.route(/\/_app\/immutable\/en\/entry\/start\./, (route) => route.abort());
  await expect(page.goto('/sign-in')).rejects.toThrow(
    /\/sign-in wasn't marked data-hydrated \(useHydrationMark\) within 10 s/,
  );
});
