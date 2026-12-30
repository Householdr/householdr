import type { Page } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  openMember,
  signIn,
  test,
} from './fixtures';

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

const openAlexsAccount = async (page: Page) => {
  await openMember(page, 'Alex');
  await page.getByRole('link', { name: 'Alex’s account' }).click();
};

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
      await openAlexsAccount(page);
      await expect(page).toHaveTitle('Alex’s account · Ash Lane · Householdr');
      await expect(page.getByRole('main')).toContainText(alex.email);
      if (javaScriptEnabled) await expectAccessible(page);
      await page.getByRole('button', { name: 'Unlink this account' }).click();

      await expect(page).toHaveURL(new RegExp(`/households/${id}/members/[^/]+\\?unlinked$`));
      await expect(page.getByRole('status').filter({ hasText: 'unlinked' })).toHaveText(
        'The account is unlinked. The profile stays in the household.',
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
      await openAlexsAccount(page);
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
      const members = page.getByRole('list', { name: 'Members', exact: true });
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
  await openAlexsAccount(page);
  await expect(page.getByRole('button', { name: 'Unlink this account' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Invite Alex again' })).toHaveCount(0);
  await expectAccessible(page, 'to confirm');
  const unlinking = new URL(page.url()).pathname;
  await page.getByRole('link', { name: 'Confirm it’s you' }).click();
  await expect(page).toHaveURL(`/security?confirm=unlink-account&next=${unlinking}`);
  const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
  await expect(confirm).toContainText('Unlinking a member’s account and inviting them again');
  await confirm.getByLabel('Password').fill(account.password);
  await confirm.getByLabel('Code from your authenticator app').fill(await accounts.appCode());
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Confirmed.' })).toContainText(
    'you can unlink a member’s account or invite them again',
  );
});

test('a head unlinks a child’s managed account, and reads how the child gets one again', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}) => {
  const children = { ...flags, passkeys: true, 'children-accounts': true };
  await forceFlags(context, baseURL, children);
  await page.setViewportSize({ width: 320, height: 800 });
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const birthDate = Temporal.Now.plainDateISO().subtract({ years: 9 }).toString();
  await accounts.addChildAccount(account.email, [], { household: id, birthDate });
  await signIn(page, account, `/households/${id}`);
  await openMember(page, 'Mia');
  await page.getByRole('link', { name: 'Mia’s account' }).click();
  const main = page.getByRole('main');
  await expect(main).toContainText('The child’s parents or guardians get an e-mail about it');
  await expect(main).toContainText('link the right account on Mia’s profile, or this one again');
  await expect(main).toContainText('approving a device for Mia makes a new one');
  await expect(main).not.toContainText('The wrong person joined');
  await expect(main).not.toContainText('invite');
  await expectAccessible(page, 'a managed account');
  // Nothing sticks out, also with text at 200% (UI-7).
  for (const size of ['100%', '200%']) {
    const spare = await page.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      const left = root.clientWidth - root.scrollWidth;
      root.style.fontSize = '';
      return left;
    }, size);
    expect(spare, `text at ${size}`).toBeGreaterThanOrEqual(0);
  }
  await page.getByRole('button', { name: 'Unlink this account' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'unlinked' })).toHaveText(
    'The account is unlinked. The profile stays in the household.',
  );

  // Who approves a device sees that the account is in no household any more.
  const tablet = await deviceOf(browser, 'tablet', children);
  const asking = await tablet.newPage();
  await asking.goto('/sign-in/device?child');
  await asking.getByRole('button', { name: 'Show a code' }).click();
  const code = (await asking.getByRole('code').textContent()) ?? '';
  await page.goto('/approve-device');
  await page.getByLabel('Code on the new device').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  const who = page.getByRole('group', { name: 'Who is this device for?' });
  await expect(who.getByRole('radio', { name: 'Mia In no household with you' })).toBeVisible();
  await expectAccessible(page, 'an account in no household');
  await tablet.close();
});

test('unlinking a managed account at 18 promises nobody an e-mail (ADR-0010 §7)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'children-accounts': true });
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addChildAccount(account.email, [], { household: id });
  await accounts.turnEighteen(id, 'Mia');
  await accounts.makeGrownAdults(id);
  await signIn(page, account, `/households/${id}`);
  await openMember(page, 'Mia');
  await page.getByRole('link', { name: 'Mia’s account' }).click();
  const main = page.getByRole('main');
  await expect(main).toContainText('Unlink this account at once.');
  await expect(main).not.toContainText('e-mail');
  await expect(main).not.toContainText('activity log');
  await expectAccessible(page, 'a managed account at 18');

  // Once the household has started, the activity log shows it.
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  await page.reload();
  await expect(main).toContainText('Everyone in the household sees in the activity log');
  await expect(main).not.toContainText('e-mail');
});
