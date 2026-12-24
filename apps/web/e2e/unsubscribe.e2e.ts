import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { forgetMail, unsubscribeLink } from './mail';

// Stopping e-mails with the link in one (ADR-0014 §6, clarification): it works without signing in,
// and changes nothing before its button is pressed.

const flags = { 'sign-in': true, onboarding: true };

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('the link in a morning e-mail turns e-mails off, once its button is pressed', async ({
      page,
      context,
      baseURL,
      browser,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      await forgetMail(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
      await signIn(page, account, `/households/${id}`);
      await page.goto('/notification-settings');
      const published = page.getByLabel('Your week’s plan is published');
      const fallback = page.getByRole('checkbox', {
        name: 'When push can’t reach me, send it by e-mail instead',
      });
      await published.selectOption({ label: 'E-mail' });
      await page.getByRole('button', { name: 'Save the settings' }).click();
      await expect(page.getByRole('status').first()).toHaveText('The settings are saved.');
      await accounts.publishThisWeek(id);
      await accounts.sendMorningEmail(id, account.email);
      const link = await unsubscribeLink(account.email);

      // On a device that isn't signed in.
      const device = await deviceOf(browser, 'mail', flags, { javaScriptEnabled });
      try {
        const opened = await device.newPage();
        await opened.goto(link);
        await expect(opened).toHaveURL('/unsubscribe');
        await expect(opened.getByRole('heading', { level: 1 })).toHaveText('Stop e-mails');
        const stop = opened.getByRole('button', { name: 'Stop e-mails' });
        await expect(stop).toBeVisible();
        if (javaScriptEnabled) await expectAccessible(opened, 'before stopping');
        await page.goto('/notification-settings');
        await expect(published).toHaveValue('email');
        await expect(fallback).toBeChecked();

        await stop.click();
        await expect(opened.getByRole('status')).toHaveText(
          'E-mails are off. You can turn them back on in your notification settings.',
        );
        if (javaScriptEnabled) await expectAccessible(opened, 'stopped');
        await page.goto('/notification-settings');
        await expect(published).toHaveValue('app');
        await expect(fallback).not.toBeChecked();

        // It works once.
        await opened.goto(link);
        await expect(opened.getByRole('status')).toContainText('This link no longer works.');
      } finally {
        await device.close();
      }
    });
  });
}
