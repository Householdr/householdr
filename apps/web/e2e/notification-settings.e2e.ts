import type { Page } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { forgetMail, mailTo } from './mail';

// The account's own notification settings (ADR-0014 §3, clarifications): a channel for each
// category, the locked rows, quiet hours and the e-mail fallback, saved from the version
// the form was loaded with (ADR-0019 §5).

const flags = {
  'sign-in': true,
  onboarding: true,
};

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

const published = (page: Page) => page.getByLabel('The week’s plan is published');
const drafted = (page: Page) => page.getByLabel('A draft plan is ready to check');
const fallback = (page: Page) =>
  page.getByRole('checkbox', { name: 'When push can’t reach me, send it by e-mail instead' });

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member chooses how they get each kind, their quiet hours and the fallback', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.getByRole('link', { name: 'Notification settings' }).click();
      await expect(page).toHaveURL('/notification-settings');
      await expect(page).toHaveTitle('Notification settings · Householdr');

      // The catalogue's defaults (ADR-0014 §2–§5), and who gets each kind.
      await expect(published(page)).toHaveValue('push');
      await expect(page.getByText('For everyone with tasks in it.')).toBeVisible();
      await expect(drafted(page)).toHaveValue('push');
      await expect(
        page.getByText('For heads. You can choose it before you are one.'),
      ).toBeVisible();
      await expect(page.getByLabel('From')).toHaveValue('21:30');
      await expect(page.getByLabel('Until')).toHaveValue('07:30');
      await expect(fallback(page)).toBeChecked();
      // Security messages can't be turned off, and the page says why (ADR-0014 §3).
      await expect(page.getByRole('main')).toContainText('Always by e-mail');
      if (javaScriptEnabled) await expectAccessible(page, 'the defaults');

      await published(page).selectOption({ label: 'E-mail' });
      await drafted(page).selectOption({ label: 'Only in the app' });
      await page.getByLabel('From').fill('22:00');
      await page.getByLabel('Until').fill('06:30');
      await fallback(page).uncheck();
      await page.getByRole('button', { name: 'Save the settings' }).click();
      await expect(page.getByRole('status').first()).toHaveText('The settings are saved.');

      await page.reload();
      await expect(published(page)).toHaveValue('email');
      await expect(drafted(page)).toHaveValue('app');
      await expect(page.getByLabel('From')).toHaveValue('22:00');
      await expect(page.getByLabel('Until')).toHaveValue('06:30');
      await expect(fallback(page)).not.toBeChecked();
    });

    test('a member turns the daily overview on, at a time of theirs (ADR-0014 §2)', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, { ...flags, 'daily-overview': true });
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto('/notification-settings');
      const overview = page.getByLabel('Daily overview', { exact: true });
      const time = page.getByLabel('Time of the daily overview');
      await expect(overview).toHaveValue('app');
      await expect(time).toHaveValue('07:30');
      if (javaScriptEnabled) await expectAccessible(page, 'the daily overview');

      await overview.selectOption({ label: 'Push' });
      await time.fill('06:45');
      await page.getByRole('button', { name: 'Save the settings' }).click();
      await expect(page.getByRole('status').first()).toHaveText('The settings are saved.');
      await page.reload();
      await expect(overview).toHaveValue('push');
      await expect(time).toHaveValue('06:45');

      // Switched off, it isn't offered, and what they chose is kept.
      await forceFlags(context, baseURL, { ...flags, 'daily-overview': false });
      await page.reload();
      await expect(published(page)).toBeVisible();
      await expect(time).toBeHidden();
      await page.getByRole('button', { name: 'Save the settings' }).click();
      await expect(page.getByRole('status').first()).toHaveText('The settings are saved.');
      await forceFlags(context, baseURL, { ...flags, 'daily-overview': true });
      await page.reload();
      await expect(overview).toHaveValue('push');
      await expect(time).toHaveValue('06:45');
    });

    test('quiet hours that end when they start are refused, and the choices kept', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto('/notification-settings');
      await published(page).selectOption({ label: 'Push and e-mail' });
      await page.getByLabel('Until').fill('21:30');
      await page.getByRole('button', { name: 'Save the settings' }).click();

      const summary = page.getByRole('region', { name: 'Saving didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveText(
        'Enter a time other than the start, such as 07:30.',
      );
      await expect(page.getByLabel('Until')).toHaveAttribute('aria-invalid', 'true');
      await expect(page.getByLabel('Until')).toHaveValue('21:30');
      await expect(published(page)).toHaveValue('push-and-email');
      if (javaScriptEnabled) await expectAccessible(page, 'quiet hours refused');
    });

    test('a save from another device since is never overwritten (ADR-0019 §5, TEST-10)', async ({
      page,
      browser,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto('/notification-settings');

      const device = await deviceOf(browser, 'other', flags, { javaScriptEnabled });
      try {
        const other = await device.newPage();
        await signIn(other, account, `/households/${id}`);
        await other.goto('/notification-settings');
        await drafted(other).selectOption({ label: 'E-mail' });
        await other.getByRole('button', { name: 'Save the settings' }).click();
        await expect(other.getByRole('status').first()).toHaveText('The settings are saved.');
      } finally {
        await device.close();
      }

      await drafted(page).selectOption({ label: 'Only in the app' });
      await page.getByRole('button', { name: 'Save the settings' }).click();
      await expect(page.getByRole('region', { name: 'Saving didn’t work' })).toBeFocused();
      const now = page.getByRole('region', { name: 'The settings now' });
      await expect(now).toContainText('E-mail');
      await expect(drafted(page)).toHaveValue('app');
      if (javaScriptEnabled) await expectAccessible(page, 'a conflict');
      // Saving again keeps this device's choice.
      await page.getByRole('button', { name: 'Save the settings' }).click();
      await expect(page.getByRole('status').first()).toHaveText('The settings are saved.');
      await page.reload();
      await expect(drafted(page)).toHaveValue('app');
    });
  });
}

test('a member chooses how reminders reach them (ADR-0014 §3)', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto('/notification-settings');
  const reminders = page.getByLabel('Reminders of tasks at set times');
  await expect(reminders).toHaveValue('push');
  await expectAccessible(page, 'reminders to choose');
  await reminders.selectOption({ label: 'Only in the app' });
  await page.getByRole('button', { name: 'Save the settings' }).click();
  await expect(page.getByRole('status').first()).toHaveText('The settings are saved.');
  await page.reload();
  await expect(reminders).toHaveValue('app');
});

test('a member chooses a weekly summary, which comes by e-mail (ADR-0014 §2)', async ({
  page,
  accounts,
  account,
}) => {
  await forgetMail(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await signIn(page, account, `/households/${id}`);
  await page.goto('/notification-settings');
  const summary = page.getByRole('checkbox', {
    name: 'E-mail me my tasks for the coming week, once its plan is published',
  });
  await expect(summary).not.toBeChecked();
  await summary.check();
  await page.getByRole('button', { name: 'Save the settings' }).click();
  await expect(page.getByRole('status').first()).toHaveText('The settings are saved.');
  await page.reload();
  await expect(summary).toBeChecked();
  await expectAccessible(page, 'the weekly summary chosen');

  await accounts.publishThisWeek(id);
  await accounts.sendMorningEmail(id, account.email);
  const text = await mailTo(account.email, /: your morning e-mail for /);
  expect(text).toMatch(/^Your tasks in Ash Lane for .+:\s+- Dishes: any day\.\s/);
  expect(text).toContain(`/households/${id}/plan`);
  expect(text).not.toContain('is published');
});

test('that a member left shows as a locked row (ADR-0014 §3)', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto('/notification-settings');
  const row = page.getByText('A member left or was removed');
  await expect(row).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toContainText('For heads.');
  await expect(main).toContainText(
    'So that leaving a household stays quiet: it’s never pushed or e-mailed.',
  );
  // On and locked: nothing to choose for it.
  await expect(page.getByLabel('A member left or was removed')).toHaveCount(0);
  await expectAccessible(page, 'the locked membership row');
});

test('the list of notifications leads to the settings', async ({ page, accounts, account }) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/notifications`);
  await page.getByRole('link', { name: 'Choose how you get notifications' }).click();
  await expect(page).toHaveURL('/notification-settings');
});

test('what a guardian is always told of a child shows as a locked row, once children have accounts', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  const name = 'Your child was removed from a household, or now runs their own account';
  await page.goto('/notification-settings');
  await expect(page.getByText('Always by e-mail')).toBeVisible();
  await expect(page.getByText(name)).toHaveCount(0);
  await forceFlags(context, baseURL, { ...flags, 'children-accounts': true });
  await page.reload();
  await expect(page.getByText(name)).toBeVisible();
  await expect(page.getByText('Always by push and e-mail')).toBeVisible();
  // Unlike what the page says of everything else (ADR-0014 §2, clarification).
  await expect(page.getByText('it isn’t in a household’s notifications')).toBeVisible();
  await expect(page.getByLabel(name)).toHaveCount(0);
  await expectAccessible(page, 'the locked row about a child');
});
