import type { Page } from '@playwright/test';
import { expect, expectAccessible, forceFlags, openRow, signIn, signOut, test } from './fixtures';

// Someone chooses light or dark themselves on the account page, whatever their device says (ADR-0011
// §3). The page comes from the server in it, so it never shows the other one first.

const flags = { 'sign-in': true };
const colours = { light: 'oklch(0.972 0.006 225)', dark: 'oklch(0.185 0.018 235)' };
/** The same, as `app.html` gives them to the browser's own bar (ADR-0048 §1). */
const bars = { light: '#f2f7f9', dark: '#0b141a' };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

const choice = (page: Page) =>
  page.getByRole('group', { name: 'How the app looks on this device' });
const choose = async (page: Page, name: string) => {
  await openRow(page, 'Light or dark');
  await choice(page).getByRole('radio', { name }).check();
  await page.getByRole('button', { name: 'Save how it looks' }).click();
  await expect(page.getByText('How the app looks is saved.')).toBeVisible();
  await expect(choice(page).getByRole('radio', { name })).toBeChecked();
};
/** Checks the page's own colours, and that the browser draws its controls to match. */
const expectTheme = async (page: Page, theme: 'light' | 'dark') => {
  await expect(page.locator('body')).toHaveCSS('background-color', colours[theme]);
  expect(
    await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement('div'));
      probe.style.setProperty('color', 'canvas');
      const { color } = getComputedStyle(probe);
      probe.remove();
      return color;
    }),
  ).toBe(theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(18, 18, 18)');
};

/** Checks which colour the browser's own bar takes: the first that goes for the device. */
const expectBar = async (page: Page, theme: 'light' | 'dark') => {
  expect(
    await page.evaluate(
      () =>
        [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].find(
          ({ media }) => matchMedia(media).matches,
        )?.content,
    ),
  ).toBe(bars[theme]);
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('someone chooses light or dark, or to follow the device again', async ({
      page,
      context,
      account,
    }) => {
      await page.emulateMedia({ colorScheme: 'light' });
      await signIn(page, account);
      await page.goto('/account');
      await openRow(page, 'Light or dark');
      await expect(
        choice(page).getByRole('radio', { name: 'As set on this device' }),
      ).toBeChecked();
      await expectTheme(page, 'light');
      await expectBar(page, 'light');
      await choose(page, 'Always dark');
      await expectTheme(page, 'dark');
      await expectBar(page, 'dark');
      // Every page has it from its first byte.
      const html = await (await page.goto('/security'))?.text();
      expect(html).toMatch(/^<!doctype html>\s*<html lang="en" data-theme="dark">/);
      await expectTheme(page, 'dark');

      // On paper it stays light.
      await page.emulateMedia({ media: 'print' });
      await expectTheme(page, 'light');
      await page.emulateMedia({ media: 'screen' });

      await page.goto('/account');
      if (javaScriptEnabled) await expectAccessible(page, 'the account page, always dark');
      await page.emulateMedia({ colorScheme: 'dark' });
      await choose(page, 'Always light');
      await expectTheme(page, 'light');
      await expectBar(page, 'light');
      if (javaScriptEnabled) await expectAccessible(page, 'the account page, always light');

      // It stays on this browser after signing out.
      await page.emulateMedia({ colorScheme: 'dark' });
      await signOut(page);
      await expect(page).toHaveURL('/sign-in');
      await expectTheme(page, 'light');
      await signIn(page, account);
      await page.goto('/account');
      await choose(page, 'As set on this device');
      await expectTheme(page, 'dark');
      await expectBar(page, 'dark');
      const kept = (await context.cookies()).map(({ name }) => name);
      expect(kept).not.toContain('__Host-householdr.theme');
    });
  });
}
