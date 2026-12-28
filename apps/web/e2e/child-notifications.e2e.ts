import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// A guardian chooses what a child gets notifications of (ADR-0014 §3).

const flags = {
  ...{ 'sign-in': true, onboarding: true, passkeys: true, reminders: true },
  ...{ 'children-accounts': true, 'week-summary': true },
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a guardian turns reminders on for their child', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      await accounts.addSecondFactor(account.email);
      await accounts.addChildAccount(account.email, ['Firefox']);
      await signIn(page, account, '/');
      await page.goto('/children');
      await page.getByRole('link', { name: 'Notification settings' }).click();
      await expect(page).toHaveTitle('Notifications for Mia · Householdr');
      const reminders = page.getByLabel('Reminders of tasks at set times');
      await expect(reminders).toHaveValue('app');
      await expect(reminders.getByRole('option')).toHaveText(['Push', 'Only in the app']);
      // No child gets the weekly summary (§2, clarification).
      await expect(page.getByRole('checkbox')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'a child’s notifications');
      await reminders.selectOption({ label: 'Push' });
      await page.getByLabel('Until').fill('21:30');
      await page.getByRole('button', { name: 'Save the settings' }).click();
      const summary = page.getByRole('region', { name: 'Saving didn’t work' });
      await expect(summary.getByRole('link')).toHaveCount(1);
      await expect(reminders).toHaveValue('push');
      await page.getByLabel('Until').fill('08:00');
      await page.getByRole('button', { name: 'Save the settings' }).click();
      await expect(page.getByRole('status').first()).toHaveText('The settings are saved.');
      await page.reload();
      await expect(reminders).toHaveValue('push');
      await expect(page.getByLabel('Until')).toHaveValue('08:00');
    });
  });
}

test('works with the keyboard only, and fits 320 px, also with text at 200% (UI-7, UI-16)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await page.setViewportSize({ width: 320, height: 800 });
  await accounts.addSecondFactor(account.email);
  await accounts.addChildAccount(account.email, ['Firefox']);
  await signIn(page, account, '/');
  await page.goto('/children');
  await page.getByRole('link', { name: 'Notification settings' }).press('Enter');
  const until = page.getByLabel('Until');
  await expect(until).toBeVisible();
  for (const size of ['100%', '200%']) {
    const [content, width] = await page.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      const widths = [root.scrollWidth, root.clientWidth] as const;
      root.style.fontSize = '';
      return widths;
    }, size);
    expect(content, `text at ${size}`).toBeLessThanOrEqual(width);
  }
  const save = page.getByRole('button', { name: 'Save the settings' });
  await save.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').first()).toHaveText('The settings are saved.');
  await expect(save).toBeFocused();
});
