import { expect, expectAccessible, forceFlags, signIn, test, openSetting } from './fixtures';

// A head says how hard a task is for the household (ADR-0003 §3c).

const flags = { 'sign-in': true, onboarding: true };

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head says how hard a task is for the household', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await accounts.addTask(id, { name: 'Windows', duration: 20, frequency: 'weekly' });
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks`);
      await page.getByRole('link', { name: 'Windows' }).click();
      await openSetting(page, 'How hard it is for your household');
      const field = page.getByLabel('How hard it is for your household');
      await expect(field).toHaveValue('1');
      await expect(field).toHaveAccessibleDescription(
        /^Apart from how long it takes: 1 is an average task/,
      );
      if (javaScriptEnabled) await expectAccessible(page, 'the task');

      await field.fill('1.5');
      await page.getByRole('button', { name: 'Save the task' }).click();
      await expect(page.getByRole('status')).toHaveText('The task is saved.');
      // As the account's conventions write it.
      await expect(field).toHaveValue('1,5');
      await page.reload();
      await openSetting(page, 'How hard it is for your household');
      await expect(field).toHaveValue('1,5');

      if (javaScriptEnabled) {
        // At 320 px with text at 200%, the field and its hint stay on the screen (UI-16).
        await page.setViewportSize({ width: 320, height: 800 });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '200%';
        });
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
          .toBe(320);
      }
    });
  });
}
