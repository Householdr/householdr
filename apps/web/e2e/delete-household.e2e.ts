import type { TestInfo } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// The heads of a household delete it together: one starts it, any of them cancels it, and it closes
// once all agreed, after which any of them can restore it (ADR-0012 §6, clarifications).

const flags = { 'sign-in': true, onboarding: true, 'household-deletion': true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

type Accounts = Parameters<Parameters<typeof test>[2]>[0]['accounts'];
interface Credentials {
  email: string;
  password: string;
}

/** Ash Lane, whose heads are the test's account and Alex, both with two factors. */
const household = async (accounts: Accounts, account: Credentials, testInfo: TestInfo) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addSecondFactor(alex.email);
  await accounts.addMember(alex.email, id, 'Alex', 'head');
  return { id, alex };
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('one head starts it, another cancels it, and it closes once both agreed', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex } = await household(accounts, account, testInfo);
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/settings`);
      await page.getByRole('link', { name: 'Delete the household' }).click();
      await expect(page).toHaveTitle('Delete Ash Lane · Householdr');
      await expect(page.getByText('That means: Alex.')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'before starting');
      await page.getByRole('button', { name: 'Start deleting the household' }).click();
      const status = page.getByRole('status');
      await expect(status.filter({ hasText: 'You agreed to delete' })).toBeVisible();
      await expect(page.getByText('Still to agree: Alex.')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'started');

      const device = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      const other = await device.newPage();
      await signIn(other, alex, `/households/${id}`);
      await other.goto(`/households/${id}/notifications`);
      await expect(other.getByText('A head has started deleting the household.')).toBeVisible();
      await other.goto(`/households/${id}`);
      const asked = other.getByRole('region', { name: 'The household is being deleted' });
      await expect(asked).toContainText('You haven’t yet.');
      if (javaScriptEnabled) await expectAccessible(other, 'asked on the household’s page');
      await asked.getByRole('link', { name: 'Agree or cancel' }).click();
      await other.getByRole('button', { name: 'Cancel the deletion' }).click();
      await expect(other.getByText('The deletion is cancelled.')).toBeVisible();

      // Agreeing again starts it anew. Opened again, as a reload could send the form once more.
      await page.goto(`/households/${id}/delete`);
      await page.getByRole('button', { name: 'Start deleting the household' }).click();
      await expect(page.getByText('Still to agree: Alex.')).toBeVisible();
      await other.goto(`/households/${id}/delete`);
      await expect(other.getByText('closes as soon as you agree too')).toBeVisible();
      await other.getByRole('button', { name: 'Agree and close the household' }).click();
      await expect(other).toHaveURL('/?closed');
      await expect(other.getByRole('status').filter({ hasText: 'closed' })).toHaveText(
        'The household is closed. Its heads can restore it for 14 days.',
      );
      if (javaScriptEnabled) await expectAccessible(other, 'closed');

      // The household's own address leads its heads to the page that restores it, for 14 days.
      await page.goto(`/households/${id}`);
      await expect(page).toHaveURL(`/closed-households/${id}`);
      await expect(page).toHaveTitle('Ash Lane is closed · Householdr');
      await expect(page.getByText('Until then, you can restore it.')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'restoring');
      await page.getByRole('button', { name: 'Restore the household' }).click();
      await expect(page).toHaveURL(`/households/${id}?restored`);
      await expect(page.getByText('The household is restored.')).toBeVisible();
      await other.goto(`/households/${id}/notifications`);
      await expect(other.getByText('The household was restored.')).toBeVisible();
      await other.goto(`/households/${id}/activity`);
      await expect(other.getByText('restored the household after it closed.')).toBeVisible();
      await device.close();
    });

    test('a head who hasn’t agreed is told that leaving or stepping down closes it', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex } = await household(accounts, account, testInfo);
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/delete`);
      await page.getByRole('button', { name: 'Start deleting the household' }).click();
      await expect(page.getByText('Still to agree: Alex.')).toBeVisible();

      const device = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      const other = await device.newPage();
      await signIn(other, alex, `/households/${id}`);
      await other.goto(`/households/${id}/step-down`);
      await expect(other.getByText('so it closes when you step down')).toBeVisible();
      await expect(
        other.getByRole('button', { name: 'Step down and close the household' }),
      ).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(other, 'stepping down');
      await other.goto(`/households/${id}/leave`);
      await expect(other.getByText('so it closes when you leave')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(other, 'leaving');
      // Someone can restore it, so they still choose how its history shows them.
      await other.getByLabel('As “Former member”').check();
      await other.getByRole('button', { name: 'Leave and close the household' }).click();
      await expect(other).toHaveURL('/?left');
      // It isn't theirs to restore, and nothing says that it closed.
      await expect(other.getByText('Ash Lane')).toHaveCount(0);
      expect((await other.goto(`/closed-households/${id}`))?.status()).toBe(404);
      await device.close();
      await page.goto('/');
      const closed = page.getByRole('region', { name: 'Closed households' });
      await closed.getByRole('link', { name: 'Ash Lane' }).click();
      await expect(page).toHaveURL(`/closed-households/${id}`);
    });
  });
}

test('after an old sign-in, the head confirms it’s them first', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await household(accounts, account, testInfo);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/delete`);
  await accounts.signedInLongAgo(account.email);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Start deleting' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Confirm it’s you' }).click();
  await expect(page).toHaveURL('/security?confirm=delete-household');
  const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
  await expect(confirm).toContainText('Deleting a household asks for a sign-in');
  await confirm.getByLabel('Password').fill(account.password);
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await expect(page).toHaveURL('/security?confirm=delete-household&confirmed');
  await expect(
    page.getByRole('status').filter({ hasText: 'you can agree to delete a household' }),
  ).toBeVisible();
});

test('nothing shows while its flag is off (CODE-20)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}, testInfo) => {
  const { id } = await household(accounts, account, testInfo);
  await forceFlags(context, baseURL, { ...flags, 'household-deletion': false });
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/settings`);
  await expect(page.getByRole('link', { name: 'Back to the household' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Delete the household' })).toHaveCount(0);
  expect((await page.goto(`/households/${id}/delete`))?.status()).toBe(404);
});
