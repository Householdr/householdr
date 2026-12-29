import type { Page } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  openBarMenu,
  openRow,
  signIn,
  test,
} from './fixtures';
import { accessibilityUrl, privacyUrl } from './global-setup';
import type { TestAccount } from '@householdr/auth/testing';

// The account's own page, where its holder corrects their name (ADR-0012 §6, ADR-0010 §1,
// clarification), saved from the version the form was loaded with (ADR-0019 §5).

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** The name field: the error summary's heading also says "Your name". */
const nameField = (page: Page) => page.getByRole('textbox', { name: 'Your name' });

/** Signs in to `account`, which is in a household, and opens the account page. */
const openAccountPage = async (page: Page, account: TestAccount, household: string) => {
  await signIn(page, account, `/households/${household}`);
  await page.goto('/account');
  await openRow(page, 'Your name');
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member corrects their own name', async ({ page, accounts, account }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await (await openBarMenu(page)).getByRole('link', { name: 'Your account' }).click();
      await expect(page).toHaveURL('/account');
      await expect(page).toHaveTitle('Your account · Householdr');
      if (javaScriptEnabled) await expectAccessible(page, 'the rows, all closed');
      await expect(nameField(page)).toBeHidden();
      await openRow(page, 'Your name');
      await expect(nameField(page)).toHaveValue('Robin');
      await expect(page.getByRole('main')).toContainText(account.email);
      // The instance's privacy policy (ADR-0012 §9).
      const privacy = page.getByRole('link', {
        name: 'Read the privacy policy Opens in a new tab',
      });
      await expect(privacy).toHaveAttribute('href', privacyUrl);
      await expect(privacy).toHaveAttribute('target', '_blank');
      // And its accessibility statement (ADR-0011 §9).
      await expect(
        page.getByRole('link', { name: 'Read the accessibility statement Opens in a new tab' }),
      ).toHaveAttribute('href', accessibilityUrl);
      if (javaScriptEnabled) await expectAccessible(page, 'the account page');

      await nameField(page).fill('Robin Peeters');
      await page.getByRole('button', { name: 'Save your name' }).click();
      await expect(page.getByRole('status')).toHaveText('Your name is saved.');
      await expect(nameField(page)).toBeVisible();
      // The bar has the new name at once.
      await expect(page.getByRole('banner').locator('summary')).toHaveText(/Menu of Robin Peeters/);
      // Opened again, not reloaded: without JavaScript a reload would send the form again.
      await page.goto('/account');
      await expect(page.getByRole('main')).toContainText('Robin Peeters');
      await openRow(page, 'Your name');
      await expect(nameField(page)).toHaveValue('Robin Peeters');

      await page.getByRole('link', { name: 'Householdr' }).click();
      // With one household, its own page.
      await expect(page).toHaveURL(`/households/${id}`);
    });

    test('an empty name is refused, with the reason by the field', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await openAccountPage(page, account, id);
      await nameField(page).fill(' ');
      await page.getByRole('button', { name: 'Save your name' }).click();

      const summary = page.getByRole('region', { name: 'Your name wasn’t saved' });
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveText(
        'Type your name, in at most 100 characters.',
      );
      await expect(nameField(page)).toHaveAttribute('aria-invalid', 'true');
      if (javaScriptEnabled) await expectAccessible(page, 'a refused name');
    });

    test('a name saved from another device since is never overwritten (ADR-0019 §5, TEST-10)', async ({
      page,
      browser,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await openAccountPage(page, account, id);

      const device = await deviceOf(browser, 'other', flags, { javaScriptEnabled });
      try {
        const other = await device.newPage();
        await openAccountPage(other, account, id);
        await nameField(other).fill('Rob');
        await other.getByRole('button', { name: 'Save your name' }).click();
        await expect(other.getByRole('status')).toHaveText('Your name is saved.');
      } finally {
        await device.close();
      }

      await nameField(page).fill('Robbie');
      await page.getByRole('button', { name: 'Save your name' }).click();
      await expect(page.getByRole('region', { name: 'Your name wasn’t saved' })).toBeFocused();
      await expect(page.getByText('Your name now: Rob')).toBeVisible();
      await expect(nameField(page)).toHaveValue('Robbie');
      if (javaScriptEnabled) await expectAccessible(page, 'a conflict');
      // Saving again keeps the name typed on this device.
      await page.getByRole('button', { name: 'Save your name' }).click();
      await expect(page.getByRole('status')).toHaveText('Your name is saved.');
      await page.goto('/account');
      await openRow(page, 'Your name');
      await expect(nameField(page)).toHaveValue('Robbie');
    });

    test('each row says what it is set to now, and deleting comes last', async ({
      page,
      context,
      baseURL,
      account,
    }) => {
      await forceFlags(context, baseURL, {
        ...flags,
        'choose-language': true,
        'calendar-address': true,
      });
      await signIn(page, account, '/');
      await page.goto('/account');
      const main = page.getByRole('main');
      for (const [name, path] of [
        [`E-mail address ${account.email}`, '/security#email'],
        ['Language and country English, Belgium', '/account/language'],
        ['Notification settings', '/notification-settings'],
        ['Security How you sign in, and your devices', '/security'],
        ['Your calendar No address yet', '/account/calendar'],
        ['Start a household', '/households/new'],
      ] as const) {
        await expect(main.getByRole('link', { name, exact: true })).toHaveAttribute('href', path);
      }
      await expect(main.getByRole('listitem').last()).toHaveText('Delete your account');
      if (javaScriptEnabled) await expectAccessible(page, 'every row');

      // The page of a row leads back here.
      await main.getByRole('link', { name: 'Your calendar' }).click();
      await expect(page).toHaveTitle('Your calendar · Householdr');
      await main.getByRole('link', { name: 'Your account' }).click();
      await expect(page).toHaveURL('/account');
    });
  });
}
