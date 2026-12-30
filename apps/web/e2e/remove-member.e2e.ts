import type { TestInfo } from '@playwright/test';
import { expect, expectAccessible, forceFlags, openMember, signIn, test } from './fixtures';

// A head removes a member who isn't a head, after a recent sign-in, and everyone sees it in the
// activity log (ADR-0005 §4, ADR-0018 §4–§5, ADR-0010 §6).

const flags = {
  'sign-in': true,
  onboarding: true,
};

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** Ash Lane, whose head is the test's account, with two factors, and Alex, with an account. */
const household = async (
  accounts: Parameters<Parameters<typeof test>[2]>[0]['accounts'],
  account: { email: string; password: string },
  testInfo: TestInfo,
) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  return { id, alex };
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head removes a member, who is no longer listed, and the log shows it', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      const { id } = await household(accounts, account, testInfo);
      // Started, with this week's plan, so it is logged and Alex stays in its history.
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await openMember(page, 'Alex');
      await page.getByRole('link', { name: 'Remove Alex' }).click();
      await expect(page).toHaveURL(new RegExp(`/households/${id}/members/[^/]+/remove$`));
      await expect(page).toHaveTitle('Remove Alex · Ash Lane · Householdr');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Remove Alex');
      if (javaScriptEnabled) await expectAccessible(page);

      await page.getByRole('button', { name: 'Remove Alex' }).click();
      await expect(page).toHaveURL(`/households/${id}?removed`);
      await expect(page.getByRole('status').filter({ hasText: 'removed' })).toHaveText(
        'The member you removed is no longer in the household.',
      );
      const members = page.getByRole('list', { name: 'Members', exact: true });
      await expect(members.getByRole('listitem')).toHaveCount(1);
      if (javaScriptEnabled) await expectAccessible(page, 'removed');

      await page.goto(`/households/${id}/activity`);
      await expect(page.getByText('You removed a former member from the household.')).toBeVisible();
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
  await accounts.signedInLongAgo(account.email);
  await openMember(page, 'Alex');
  await page.getByRole('link', { name: 'Remove Alex' }).click();
  await expect(page.getByText('For this, you need to have confirmed it’s you')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove Alex' })).toHaveCount(0);
  const confirmLink = page.getByRole('link', { name: 'Confirm it’s you' });
  await expectAccessible(page, 'to confirm');
  const removing = new URL(page.url()).pathname;

  // The security page says what it is for, whichever ways of signing in it offers (ADR-0028 §3).
  await confirmLink.click();
  const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
  await expect(confirm).toContainText(
    'Removing a member from a household asks for a sign-in in the last 10 minutes.',
  );
  await expectAccessible(page, 'confirming to remove a member');
  await confirm.getByLabel('Password').fill(account.password);
  await confirm.getByLabel('Code from your authenticator app').fill(await accounts.appCode());
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  // It says what the confirmation is good for: removing the member, not adding a way of signing in.
  await expect(page).toHaveURL(`/security?confirm=remove-member&confirmed&next=${removing}`);
  await expect(
    page.getByRole('status').filter({ hasText: 'Confirmed. For the next 10 minutes' }),
  ).toHaveText(
    'Confirmed. For the next 10 minutes, you can remove the member without confirming again. Go back to remove them.',
  );
  // Straight back to where it was asked (UI-7).
  await page.getByRole('link', { name: 'Go back to that page' }).click();
  await expect(page).toHaveURL(removing);
  await expect(page.getByRole('button', { name: 'Remove Alex' })).toBeVisible();
});

test('what stays is said only of a child who has an account', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await household(accounts, account, testInfo);
  const kim = { email: `${testInfo.testId}-kim@example.org`, password: account.password };
  await accounts.add(kim);
  await accounts.addMember(kim.email, id, 'Kim', 'child');
  await accounts.addChild(id, 'Sam', '2016-03-01', account.email);
  await signIn(page, account, `/households/${id}`);
  const stays = page.getByText('Their account, their guardians and their other households stay');
  for (const [name, count] of [
    ['Kim', 1],
    ['Sam', 0],
  ] as const) {
    await page.goto(`/households/${id}`);
    await openMember(page, name);
    await page.getByRole('link', { name: `Remove ${name}` }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Remove ${name}`);
    await expect(stays).toHaveCount(count);
  }
});

test('a member who isn’t a head can’t remove anyone', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id, alex } = await household(accounts, account, testInfo);
  await signIn(page, alex, `/households/${id}`);
  // Only their own page opens from the list, which removes nobody.
  await openMember(page, 'Alex');
  await expect(page.getByRole('link', { name: /^Remove / })).toHaveCount(0);
  await page.goto(`/households/${id}`);
  const members = page.getByRole('list', { name: 'Members', exact: true });
  await expect(members.getByRole('link')).toHaveCount(1);
});
