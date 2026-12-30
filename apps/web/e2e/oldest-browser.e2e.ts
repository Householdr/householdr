import type { Page } from '@playwright/test';
import { deviceOf, expect, test } from './fixtures';
import { newerThanOldest } from './oldest-browser';

/** What of `newerThanOldest` the app's own scripts still find on `page`. */
const left = async (page: Page) => {
  // Looked for at the end of the app's first script, as the app would.
  await page.route(/\/_app\/immutable\/en\/entry\/start\./, async (route) => {
    const response = await route.fetch();
    const look = `globalThis.found = ${JSON.stringify(Object.keys(newerThanOldest))}.filter((path) =>
      path.split('.').reduce((value, name) => value?.[name], globalThis) !== undefined);`;
    await route.fulfill({ response, body: `${await response.text()}\n${look}` });
  });
  await page.goto('/sign-in');
  // The page imports that script itself, so it can still be on its way once the page has loaded.
  const found = await page.waitForFunction(
    () => (globalThis as unknown as { found?: string[] }).found,
  );
  return found.jsonValue();
};

test('every page a test opens lacks what our oldest browser lacks (ADR-0011 §2)', async ({
  page,
  browser,
}) => {
  expect(await left(page)).toEqual([]);
  const other = await deviceOf(browser, 'other', {});
  expect(await left(await other.newPage())).toEqual([]);
  await other.close();
});
