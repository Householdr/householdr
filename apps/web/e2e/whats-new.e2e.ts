import type { BrowserContext } from '@playwright/test';
import { testWhatsNewCookie, type TestWhatsNewEntry } from '../src/lib/server/forced-whats-new';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// What's new in the app, for adults, with a marker until they open it (ADR-0032), with entries of
// the test's own.

const flags = { 'sign-in': true, onboarding: true };

const first: TestWhatsNewEntry = {
  number: 1,
  date: '2027-01-31',
  title: 'A first thing',
  text: 'It does one thing.',
};
const second: TestWhatsNewEntry = {
  number: 2,
  date: '2027-02-28',
  title: 'A second thing',
  text: 'It does another thing.',
};

const release = (context: BrowserContext, url: string | undefined, entries: TestWhatsNewEntry[]) =>
  context.addCookies([
    { name: testWhatsNewCookie, value: encodeURIComponent(JSON.stringify(entries)), url },
  ]);

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('an adult sees that there is something new until they open it', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await release(context, baseURL, [first]);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      const unread = page.getByRole('link', {
        name: 'What’s new New since you last looked',
        exact: true,
      });
      const read = page.getByRole('link', { name: 'What’s new', exact: true });
      await expect(unread).toBeVisible();
      if (javaScriptEnabled) {
        await expectAccessible(page, 'something new');
        // Pointing at the link doesn't open it.
        await unread.hover();
        await page.waitForLoadState('networkidle');
        await page.reload();
      }
      await unread.focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL('/whats-new');
      await expect(page).toHaveTitle('What’s new · Householdr');
      await expect(page.getByRole('heading')).toHaveText(['What’s new', 'A first thing']);
      await expect(page.getByText('31 January 2027')).toBeVisible();
      await expect(page.getByText('It does one thing.')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'what is new');

      await page.getByRole('link', { name: 'Back to your households' }).click();
      await expect(page).toHaveURL(`/households/${id}`);
      await expect(read).toBeVisible();
      await expect(unread).toHaveCount(0);

      // The next release has one more, newest first.
      await release(context, baseURL, [second, first]);
      await page.reload();
      await unread.click();
      await expect(page.getByRole('heading')).toHaveText([
        'What’s new',
        'A second thing',
        'A first thing',
      ]);
    });
  });
}

test('a child has neither the link nor the page', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}, testInfo) => {
  await release(context, baseURL, [first]);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const sam = { email: `${testInfo.testId}-sam@example.org`, password: account.password };
  await accounts.add(sam);
  await accounts.addMember(sam.email, id, 'Sam', 'child');
  await signIn(page, sam, `/households/${id}`);
  await expect(page.getByRole('link', { name: 'Your account' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'What’s new' })).toHaveCount(0);
  expect((await page.goto('/whats-new'))?.status()).toBe(404);
});

test('without entries there is neither the link nor the page', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await expect(page.getByRole('link', { name: 'Your account' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'What’s new' })).toHaveCount(0);
  expect((await page.goto('/whats-new'))?.status()).toBe(404);
});
