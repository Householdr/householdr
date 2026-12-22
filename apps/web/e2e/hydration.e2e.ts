import type { Page } from '@playwright/test';
import { expect, forceFlags, otherDevice, test } from './fixtures';

// A page a test opens runs its scripts before the test acts on it (TEST-7). A test that selected a
// field's text while Svelte was still taking over the page lost the selection, and typed after
// the text instead of over it: a task renamed "Hoover" was saved as "VacuumHoover".

/**
 * Holds the app's start script back on `page` for a second, as on a slow phone, and returns how
 * many times it was held back: none would mean the test no longer tests the wait.
 */
async function slowScripts(page: Page) {
  const held = { count: 0 };
  await page.route(/\/_app\/immutable\/entry\/start\./, async (route) => {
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
  expect(held.count).toBe(1);

  await page.reload();
  expect(await marked(page)).toBe('');
  expect(held.count).toBe(2);
});

test('a page on another device a test sets up runs its scripts before the test goes on', async ({
  browser,
  baseURL,
}) => {
  const device = await otherDevice(browser, baseURL, 'Another device', { 'sign-in': true });
  try {
    const page = await device.newPage();
    const held = await slowScripts(page);
    await page.goto('/sign-in');
    expect(await marked(page)).toBe('');
    expect(held.count).toBe(1);
  } finally {
    await device.close();
  }
});
