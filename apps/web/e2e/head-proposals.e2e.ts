import type { TestInfo } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  openMember,
  signIn,
  stepUp,
  test,
} from './fixtures';

// A head asks a member to become head, who accepts, and a head steps down (ADR-0010 §3, ADR-0018
// §4, with their clarifications).

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** Ash Lane, whose head is the test's account, and Alex, both with two factors. */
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

    test('a member becomes head once they accept, and the first head steps down', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex } = await household(accounts, account, testInfo);
      await signIn(page, account, `/households/${id}`);
      await openMember(page, 'Alex');
      await page.getByRole('link', { name: 'Propose Alex as head' }).click();
      await expect(page).toHaveTitle('Propose Alex as head · Ash Lane · Householdr');
      if (javaScriptEnabled) await expectAccessible(page, 'proposing');
      await stepUp(page, 'Alex');
      await expect(page).toHaveURL(new RegExp(`/households/${id}/members/[^/]+$`));
      await page.getByRole('link', { name: 'Propose Alex as head' }).click();
      await page.getByRole('button', { name: 'Ask Alex' }).click();
      await expect(page).toHaveURL(new RegExp(`/households/${id}/members/[^/]+$`));
      await expect(page.getByText('Asked to become head. Waiting for their answer.')).toBeVisible();
      await expect(page.getByText(`Joined as Robin, ${alex.email}`)).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'asked');

      const device = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      const other = await device.newPage();
      await signIn(other, alex, `/households/${id}`);
      const question = other.getByRole('region', { name: 'Will you become head?' });
      // Without two factors, they can only decline.
      await expect(question.getByRole('button', { name: 'Become head' })).toHaveCount(0);
      await expect(question.getByRole('button', { name: 'Decline' })).toBeVisible();
      await accounts.addSecondFactor(alex.email);
      await other.reload();
      if (javaScriptEnabled) await expectAccessible(other, 'being asked');
      await question.getByRole('button', { name: 'Become head' }).click();
      await expect(other.getByRole('status').filter({ hasText: 'head' })).toHaveText(
        'You’re head now.',
      );
      await expect(question).toHaveCount(0);
      // The whole question left, so the focus goes to the page's own heading (UI-7).
      if (javaScriptEnabled) {
        await expect(other.getByRole('heading', { level: 1 })).toBeFocused();
      }
      await device.close();

      // The page is from before the answer, so the question can no longer be withdrawn.
      await page.getByRole('button', { name: 'Withdraw the question to Alex' }).click();
      await expect(page).toHaveURL(`/households/${id}?answered`);
      await expect(page.getByText('This isn’t waiting for an answer any more.')).toBeVisible();
      await expect(page.getByRole('list', { name: 'Members', exact: true })).toContainText(
        `Joined as Robin, ${alex.email}`,
      );
      await page.getByRole('link', { name: 'Step down as head' }).click();
      await expect(page.getByText('You become an adult member at once.')).toBeVisible();
      await expect(page.getByText('a head can remove you from the household')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'stepping down');
      await page.getByRole('button', { name: 'Step down' }).click();
      await expect(page).toHaveURL(`/households/${id}?stepped-down`);
      await expect(page.getByText('You’re no longer head.')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Step down as head' })).toHaveCount(0);

      await page.goto(`/households/${id}/activity`);
      await expect(page.getByText('You made Alex head.')).toBeVisible();
    });
  });
}

test('the last head steps down for a successor, and can withdraw the question', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await household(accounts, account, testInfo);
  await signIn(page, account, `/households/${id}`);
  await page.getByRole('link', { name: 'Step down as head' }).click();
  await expect(page.getByText('You’re the household’s last head')).toBeVisible();
  await expectAccessible(page, 'the last head');
  await page.getByRole('group', { name: 'Who becomes head?' }).getByLabel('Alex').check();
  await page.getByRole('button', { name: 'Ask them to become head' }).click();
  await expect(page).toHaveURL(`/households/${id}?proposed`);

  await expect(page.getByRole('list', { name: 'Members', exact: true })).toContainText(
    'asked to become head',
  );
  await openMember(page, 'Alex');
  await expect(page.getByText('Asked to become head. Waiting for their answer.')).toBeVisible();
  await expect(
    page.getByText('The head who asked them steps down as head once they accept.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Withdraw the question to Alex' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Alex' })).toHaveText(
    'Alex is no longer asked to become head.',
  );
  await expect(page.getByRole('link', { name: 'Propose Alex as head' })).toBeVisible();
});

test('after an old sign-in, the head confirms it’s them first', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await household(accounts, account, testInfo);
  await signIn(page, account, `/households/${id}`);
  await accounts.signedInLongAgo(account.email);
  await openMember(page, 'Alex');
  await page.getByRole('link', { name: 'Propose Alex as head' }).click();
  await expect(page.getByRole('button', { name: 'Ask Alex' })).toHaveCount(0);
  await expect(page).toHaveURL(/\/propose$/);
  const asking = new URL(page.url()).pathname;
  await page.getByRole('link', { name: 'Confirm it’s you' }).click();
  await expect(page).toHaveURL(`/security?confirm=head-role&next=${asking}`);
  const confirm = page.getByRole('region', { name: 'Confirm it’s you' });
  await expect(confirm).toContainText('Asking someone to become head and stepping down');
  await confirm.getByLabel('Password').fill(account.password);
  await confirm.getByLabel('Code from your authenticator app').fill(await accounts.appCode());
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await expect(page).toHaveURL(`/security?confirm=head-role&confirmed&next=${asking}`);
  await expect(
    page.getByRole('status').filter({ hasText: 'Confirmed. For the next 10 minutes' }),
  ).toBeVisible();
});
