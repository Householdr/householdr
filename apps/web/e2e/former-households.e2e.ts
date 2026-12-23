import type { Page, TestInfo } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// The households an account has left, on its own page, where the person changes how the history of
// each shows them (ADR-0018 §2, clarifications). Behind its release flag (CODE-20).

const flags = {
  'sign-in': true,
  onboarding: true,
  'former-households': true,
};

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/**
 * `household`, whose head is the test's account, with this week's plan published, and Alex, who just
 * left it on `page`, shown as "Former member", and is on the account page.
 */
const left = async (
  page: Page,
  accounts: Parameters<Parameters<typeof test>[2]>[0]['accounts'],
  account: { email: string; password: string },
  testInfo: TestInfo,
  household = 'Ash Lane',
) => {
  const id = await accounts.addHousehold(account.email, household);
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  // So that the household's history keeps their record.
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  await signIn(page, alex, `/households/${id}`);
  await page.goto(`/households/${id}/leave`);
  await page.getByRole('button', { name: 'Leave the household' }).click();
  await expect(page).toHaveURL('/?left');
  await page.goto('/account');
  return { id, alex };
};

const sectionOf = (page: Page) =>
  page.getByRole('region', { name: 'Households you were in before' });
const choiceIn = (page: Page) =>
  sectionOf(page).getByRole('group', { name: 'How should the history of Ash Lane show you?' });
const asFormer = (page: Page) => choiceIn(page).getByRole('radio', { name: 'As “Former member”' });
const asName = (page: Page) => choiceIn(page).getByRole('radio', { name: 'Under your name, Alex' });
const save = (page: Page) =>
  sectionOf(page).getByRole('button', { name: 'Save for Ash Lane' }).click();

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('someone who left changes how the history shows them, and back', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      await left(page, accounts, account, testInfo);
      await expect(asFormer(page)).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'a household left');

      await asName(page).check();
      await save(page);
      const status = sectionOf(page).getByRole('status');
      await expect(status).toHaveText('The history of Ash Lane shows you under your name.');
      await expect(asName(page)).toBeChecked();
      if (javaScriptEnabled) {
        // The button stays, and the focus with it (UI-7).
        const button = sectionOf(page).getByRole('button', { name: 'Save for Ash Lane' });
        await expect(button).toBeFocused();
        await expect(button).toHaveAccessibleDescription(/^You were in it until /);
        await expectAccessible(page, 'a choice saved');
      }
      // Opened again, not reloaded: without JavaScript a reload would send the form again.
      await page.goto('/account');
      await expect(asName(page)).toBeChecked();

      await asFormer(page).check();
      await save(page);
      await expect(status).toHaveText('The history of Ash Lane shows you as “Former member”.');
      // Saved once more as it is, it stays as it is.
      await save(page);
      await expect(status).toHaveText('The history of Ash Lane shows you as “Former member”.');
      await expect(asFormer(page)).toBeChecked();
    });

    test('a choice saved from another device since is never overwritten (ADR-0019 §5, TEST-10)', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { alex } = await left(page, accounts, account, testInfo);
      const device = await deviceOf(browser, 'other', flags, { javaScriptEnabled });
      try {
        const other = await device.newPage();
        await signIn(other, alex, '/');
        await other.goto('/account');
        await asName(other).check();
        await save(other);
        await expect(sectionOf(other).getByRole('status')).toHaveText(
          'The history of Ash Lane shows you under your name.',
        );
      } finally {
        await device.close();
      }

      await save(page);
      const summary = page.getByRole('region', { name: 'Your choice wasn’t saved' });
      await expect(summary).toBeFocused();
      await expect(summary).toContainText('You changed this on another device a moment ago.');
      await expect(sectionOf(page)).toContainText(
        'The history of Ash Lane shows you under your name.',
      );
      // The choice made here stays, and saving again keeps it.
      await expect(asFormer(page)).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'a conflict');
      await save(page);
      await expect(sectionOf(page).getByRole('status')).toHaveText(
        'The history of Ash Lane shows you as “Former member”.',
      );
      await page.goto('/account');
      await expect(asFormer(page)).toBeChecked();
    });

    test('a household that closed since stays, with nothing to choose', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { id } = await left(page, accounts, account, testInfo);
      const device = await deviceOf(browser, 'head', flags, { javaScriptEnabled });
      try {
        // With no other adult with an account, the head's leaving closes it.
        const head = await device.newPage();
        await signIn(head, account, `/households/${id}`);
        await head.goto(`/households/${id}/leave`);
        await head.getByRole('button', { name: 'Leave and close the household' }).click();
        await expect(head).toHaveURL('/?left');
      } finally {
        await device.close();
      }

      await page.goto('/account');
      await expect(sectionOf(page)).toContainText(
        'Ash Lane is closed: nobody can open it any more. It leaves this list once it is deleted.',
      );
      await expect(sectionOf(page).getByRole('radio')).toHaveCount(0);
      await expect(sectionOf(page).getByRole('button')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'a closed household');
    });
  });
}

test('says so when the household is no longer in the list', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  await left(page, accounts, account, testInfo);
  // As a page opened before the household was deleted sends it: one that isn't there.
  await sectionOf(page)
    .locator('input[name="household"]')
    .evaluate((input: HTMLInputElement) => (input.value = crypto.randomUUID()));
  await save(page);
  const summary = page.getByRole('region', { name: 'Your choice wasn’t saved' });
  await expect(summary).toBeFocused();
  await expect(summary).toContainText('That household is no longer in the list');
  await expectAccessible(page, 'a household gone');
});

test('a long name fits 320 px, also with text at 200% (UI-16)', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const long = 'Ash'.repeat(30);
  await left(page, accounts, account, testInfo, long);
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(sectionOf(page).getByRole('group')).toHaveCount(1);
  for (const size of ['100%', '200%']) {
    const { scrollWidth, clientWidth } = await page.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
    }, size);
    expect(scrollWidth, `text at ${size}`).toBe(clientWidth);
  }
});

test('is not there while its flag is off (CODE-20)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}, testInfo) => {
  await left(page, accounts, account, testInfo);
  await forceFlags(context, baseURL, { ...flags, 'former-households': false });
  await page.goto('/account');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your account');
  await expect(sectionOf(page)).toHaveCount(0);
});
