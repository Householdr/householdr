import type { Locator } from '@playwright/test';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { openDone } from './plan';

// How a task was, asked of whoever just did it (ADR-0003 §3b).

const flags = { 'sign-in': true, onboarding: true };

/** Ticks the task off, and unticks it to do so again, until the question comes: half are drawn. */
const untilAsked = async (item: Locator, status: Locator) => {
  const box = item.getByRole('checkbox', { name: /^Done: Dishes, / });
  const question = item.getByRole('group', { name: 'How hard was “Dishes” this time?' });
  await expect(async () => {
    if (await box.isChecked()) {
      await box.click();
      await expect(status).toHaveText('Dishes is open again.');
    }
    await box.click();
    await expect(status).toHaveText(/^Dishes is marked done\./);
    await expect(question).toBeVisible({ timeout: 100 });
  }).toPass({ timeout: 60_000, intervals: [0] });
  return { box, question };
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member says how a task was, or skips it, once it is ticked off', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      test.slow();
      await forceFlags(context, baseURL, flags);
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim', { share: 0 });
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.getByRole('link', { name: 'Plan', exact: true }).click();
      const week = page.getByRole('region', { name: /^This week: / });
      const status = week.getByRole('status');
      const item = week.getByRole('listitem').first();

      const { box, question } = await untilAsked(item, status);
      await expect(status).toHaveText(
        'Dishes is marked done. If you like, say below it how hard it was.',
      );
      if (javaScriptEnabled) {
        // Ticking it off is done, and the question doesn't take the focus.
        await expect(box).toBeFocused();
        await expectAccessible(page, 'asked');
        // On paper there is nothing to answer it with (ADR-0049 §3).
        await page.emulateMedia({ media: 'print' });
        await expect(question).toBeHidden();
        await page.emulateMedia({ media: null });
        // At 320 px with text at 200%, all of it stays on the screen (UI-16).
        const size = page.viewportSize();
        await page.setViewportSize({ width: 320, height: 800 });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '200%';
        });
        await question.scrollIntoViewIfNeeded();
        await test.info().attach('320 px, text at 200%', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
        for (const part of [question, ...(await question.getByRole('button').all())]) {
          const place = await part.boundingBox();
          expect((place?.x ?? 0) + (place?.width ?? 321)).toBeLessThanOrEqual(320);
        }
        expect(await question.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '';
        });
        if (size) await page.setViewportSize(size);
        await test.info().attach('asked', {
          body: await question.screenshot(),
          contentType: 'image/png',
        });
      }

      // Skipping takes the question away and leaves the task done.
      await question.getByRole('button', { name: 'Skip' }).click();
      await expect(question).toHaveCount(0);
      await expect(box).toBeChecked();
      if (javaScriptEnabled) await expect(box).toBeFocused();

      await untilAsked(item, status);
      await question.getByRole('button', { name: 'Harder than usual' }).click();
      await expect(status).toHaveText('Thanks, your answer is saved.');
      await expect(question).toHaveCount(0);
      await expect(box).toBeChecked();
      if (javaScriptEnabled) {
        await expect(box).toBeFocused();
        await expectAccessible(page, 'answered');
      }

      // Opened again, the page asks nothing.
      await untilAsked(item, status);
      await page.goto(`/households/${id}/plan`);
      const done = await openDone(week.getByRole('region', { name: 'Robin (you)' }));
      await expect(done.getByRole('checkbox', { name: /^Done: Dishes, / })).toBeChecked();
      await expect(page.getByRole('group', { name: /^How hard was/ })).toHaveCount(0);
    });
  });
}
