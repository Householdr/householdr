import type { Page, TestInfo } from '@playwright/test';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// Someone deletes their own account, from the account page, after reading what it does to each of
// their households (ADR-0010 §10, ADR-0012 §6, clarifications).

const flags = {
  'sign-in': true,
  onboarding: true,
};

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

type Accounts = Parameters<Parameters<typeof test>[2]>[0]['accounts'];

/** Ash Lane, whose head is the test's account, with a published week, and Alex, with an account. */
const household = async (
  accounts: Accounts,
  account: { email: string; password: string },
  testInfo: TestInfo,
) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  return { id, alex };
};

const submit = (page: Page) => page.getByRole('button', { name: 'Delete your account' });

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('someone deletes their account, and can’t sign in to it any more', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      await household(accounts, account, testInfo);
      await accounts.addHousehold(account.email, 'Birch Row');
      await signIn(page, account, '/');
      await page.goto('/account');
      await page.getByRole('link', { name: 'Delete your account' }).click();
      await expect(page).toHaveURL('/account/delete');
      await expect(page).toHaveTitle('Delete your account · Householdr');
      const effects = page.getByRole('region', { name: 'Your households' });
      await expect(effects.getByRole('listitem')).toHaveText([
        'You leave Ash Lane, and Alex becomes head.',
        /^Birch Row closes, as you’re the only adult with an account in it/,
      ]);
      await expect(page.getByRole('radio', { name: 'As “Former member”' })).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'before deleting');

      await submit(page).click();
      await expect(page).toHaveURL('/sign-in?account=deleted');
      await expect(page.getByRole('status')).toHaveText('Your account is deleted.');
      if (javaScriptEnabled) await expectAccessible(page, 'deleted');
      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByLabel('Password').fill(account.password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.getByRole('region', { name: 'Signing in didn’t work' })).toContainText(
        'The e-mail address or the password is incorrect.',
      );
    });

    test('is shown the page again when deleting does something else by now', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      const { id } = await household(accounts, account, testInfo);
      await signIn(page, account, `/households/${id}`);
      await page.goto('/account/delete');
      await page.getByRole('radio', { name: 'Under the name you have in each' }).check();
      // Another household since.
      await accounts.addHousehold(account.email, 'Birch Row');
      await submit(page).click();
      const problem = page.getByRole('region', { name: 'Your account isn’t deleted' });
      await expect(problem).toContainText('This page is up to date again');
      if (javaScriptEnabled) {
        await expect(problem).toBeFocused();
        await expectAccessible(page, 'changed since');
      }
      await expect(
        page.getByRole('listitem').filter({ hasText: 'Birch Row closes' }),
      ).toBeVisible();
      await expect(
        page.getByRole('radio', { name: 'Under the name you have in each' }),
      ).toBeChecked();
      await submit(page).click();
      await expect(page).toHaveURL('/sign-in?account=deleted');
    });
  });
}

test('names each child left without a guardian, with their household or by their account', async ({
  page,
  accounts,
  account,
}) => {
  for (const name of ['Ash Lane', 'Birch Row']) {
    const id = await accounts.addHousehold(account.email, name);
    await accounts.addChild(id, 'Kim', '2016-03-01', account.email);
  }
  await accounts.addChildAccount(account.email, []);
  await signIn(page, account, '/');
  // From the account page, so that the browser makes the page itself.
  await page.goto('/account');
  await page.getByRole('link', { name: 'Delete your account' }).click();
  for (const name of ['Ash Lane', 'Birch Row']) {
    const warning = `Kim in ${name} will have no guardian any more: you’re the only one.`;
    await expect(page.getByText(warning)).toBeVisible();
  }
  const ofAccount = 'Mia’s account will have no guardian any more: you’re the only one.';
  await expect(page.getByText(ofAccount)).toBeVisible();
  await expectAccessible(page, 'children without a guardian');
  await submit(page).click();
  await expect(page).toHaveURL('/sign-in?account=deleted');
});

test('a child with an account of their own deletes it, and their profile stays (ADR-0010 §10)', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await household(accounts, account, testInfo);
  const kim = { email: `${testInfo.testId}-kim@example.org`, password: account.password };
  await accounts.add(kim);
  await accounts.addMember(kim.email, id, 'Kim', 'child');
  await signIn(page, kim, `/households/${id}`);
  await page.goto('/account/delete');
  const effects = page.getByRole('region', { name: 'Your households' });
  await expect(effects).toContainText('You stay in Ash Lane, without an account.');
  await expect(effects).toContainText('none of your parents or guardians is in Ash Lane');
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expectAccessible(page, 'a child’s own account');
  await submit(page).click();
  await expect(page).toHaveURL('/sign-in?account=deleted');
  await signIn(page, account, `/households/${id}`);
  await expect(page.getByText('Kim').first()).toBeVisible();
});

test('pressed twice, deletes it once and says so', async ({ page, accounts, account }) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto('/account/delete');
  let sent = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/account/delete')) sent += 1;
  });
  await submit(page).dblclick();
  await expect(page.getByRole('status')).toHaveText('Your account is deleted.');
  expect(sent).toBe(1);
});

test('a household they left before is changed on the account page first', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id, alex } = await household(accounts, account, testInfo);
  await signIn(page, alex, `/households/${id}`);
  await page.goto(`/households/${id}/leave`);
  await page.getByRole('button', { name: 'Leave the household' }).click();
  await expect(page).toHaveURL('/?left');
  await page.goto('/account/delete');
  // In no household any more, there is nothing to choose here.
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expectAccessible(page, 'in no household');
  await page.getByRole('link', { name: 'See how they show you' }).click();
  await expect(page).toHaveURL('/account/former-households');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Households you were in before' }),
  ).toBeVisible();
});

test('isn’t asked how the history shows them when every household closes', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto('/account/delete');
  await expect(page.getByRole('listitem').filter({ hasText: 'Ash Lane closes' })).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expectAccessible(page, 'every household closes');
  await submit(page).click();
  await expect(page).toHaveURL('/sign-in?account=deleted');
});

test('after an old sign-in, they confirm it’s them first', async ({ page, accounts, account }) => {
  await accounts.addSecondFactor(account.email);
  await signIn(page, account, '/');
  await accounts.signedInLongAgo(account.email);
  await page.goto('/account/delete');
  await expect(submit(page)).toHaveCount(0);
  await expectAccessible(page, 'to confirm');
  await page.getByRole('link', { name: 'Confirm it’s you' }).click();
  await expect(page).toHaveURL('/security?confirm=delete-account');
  const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
  await expect(confirm).toContainText(
    'Deleting your account asks for a sign-in in the last 10 minutes.',
  );
  await confirm.getByLabel('Password').fill(account.password);
  await confirm.getByLabel('Code from your authenticator app').fill(await accounts.appCode());
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Confirmed.' })).toContainText(
    'you can delete your account without confirming again',
  );
  await page.goto('/account/delete');
  await expect(submit(page)).toBeVisible();
});
