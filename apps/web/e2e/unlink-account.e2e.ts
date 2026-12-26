import type { Page } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// A head unlinks a member's account from their profile, or invites a member again who lost their
// account, after a recent sign-in (ADR-0010 §5, §6, §8; ADR-0030 §3).

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** Ash Lane, started, whose head is the test's account, with Alex, with an account. */
const household = async (
  { accounts, account }: Pick<Parameters<Parameters<typeof test>[2]>[0], 'accounts' | 'account'>,
  testId: string,
) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  return { id, alex };
};

const alexsAccount = (page: Page) =>
  page.getByRole('link', { name: 'Alex’s account: unlink or invite again' });

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head unlinks an account, and the log shows it', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex } = await household({ accounts, account }, testInfo.testId);
      await signIn(page, account, `/households/${id}`);
      await alexsAccount(page).click();
      await expect(page).toHaveTitle('Alex’s account · Ash Lane · Householdr');
      await expect(page.getByRole('main')).toContainText(alex.email);
      if (javaScriptEnabled) await expectAccessible(page);
      await page.getByRole('button', { name: 'Unlink this account' }).click();

      await expect(page).toHaveURL(`/households/${id}?unlinked`);
      await expect(page.getByRole('status').filter({ hasText: 'unlinked' })).toHaveText(
        'The account is unlinked. You can invite someone to the profile again.',
      );
      // Alex's profile stays, and can be invited as any other.
      await expect(page.getByRole('button', { name: 'Invite Alex' })).toBeVisible();
      await page.goto(`/households/${id}/activity`);
      await expect(page.getByText('You unlinked Alex’s account from their profile.')).toBeVisible();
    });

    test('someone invited again takes over the profile with another account', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex } = await household({ accounts, account }, testInfo.testId);
      await signIn(page, account, `/households/${id}`);
      await alexsAccount(page).click();
      await page.getByRole('button', { name: 'Invite Alex again' }).click();
      const link = page.getByLabel('Invitation link for Alex', { exact: true });
      await expect(link).toHaveAccessibleDescription(/It works once, for 7 days\./);
      await expect(link).toBeFocused();
      if (javaScriptEnabled) await expectAccessible(page, 'link made');
      const address = await link.inputValue();

      const again = { email: `${testInfo.testId}-again@example.org`, password: account.password };
      await accounts.add(again);
      const device = await deviceOf(browser, 'invitee', flags, { javaScriptEnabled });
      const invitee = await device.newPage();
      await signIn(invitee, again, '/');
      await invitee.goto(address);
      await invitee.getByRole('button', { name: 'Join the household' }).click();
      await expect(invitee).toHaveURL(`/households/${id}`);
      await expect(invitee.getByText('Alex (you)')).toBeVisible();
      await device.close();

      await page.goto(`/households/${id}`);
      const members = page.getByRole('list', { name: 'Members' });
      await expect(members).toContainText(again.email);
      await expect(members).not.toContainText(alex.email);
    });
  });
}

test('after an old sign-in, the head confirms it’s them first', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await household({ accounts, account }, testInfo.testId);
  await signIn(page, account, `/households/${id}`);
  await accounts.signedInLongAgo(account.email);
  await alexsAccount(page).click();
  await expect(page.getByRole('button', { name: 'Unlink this account' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Invite Alex again' })).toHaveCount(0);
  await expectAccessible(page, 'to confirm');
  await page.getByRole('link', { name: 'Confirm it’s you' }).click();
  await expect(page).toHaveURL('/security?confirm=unlink-account');
  const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
  await expect(confirm).toContainText('Unlinking a member’s account and inviting them again');
  await confirm.getByLabel('Password').fill(account.password);
  await confirm.getByLabel('Code from your authenticator app').fill(await accounts.appCode());
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Confirmed.' })).toContainText(
    'you can unlink a member’s account or invite them again',
  );
});
