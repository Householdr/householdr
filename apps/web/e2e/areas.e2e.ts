import type { Page } from '@playwright/test';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// A household's areas group its tasks (ADR-0001 §1 with its clarification): heads add, rename and
// remove them, and give tasks one.

/** The page that adds a task (ADR-0049 §1). */
const adding = (page: Page) => page.getByRole('main');

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head adds areas, gives a task one, and the list is grouped by them', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks`);
      await page.getByRole('link', { name: 'Areas' }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Areas');
      await expect(page.getByText('There are no areas yet.')).toBeVisible();

      const add = page.getByRole('region', { name: 'Add an area' });
      await add.getByLabel('Name').fill('Kitchn');
      await add.getByRole('button', { name: 'Add an area' }).click();
      await expect(page.getByRole('status')).toHaveText('Kitchn is added.');
      await page.getByLabel('Kitchn').fill('Kitchen');
      await page.getByRole('button', { name: 'Rename Kitchn' }).click();
      await expect(page.getByRole('status')).toHaveText('The area is now called Kitchen.');
      await add.getByLabel('Name').fill('kitchen');
      await add.getByRole('button', { name: 'Add an area' }).click();
      await expect(add.getByText('That name is taken by Kitchen.')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'areas');

      // The breadcrumb leads back up.
      await page
        .getByRole('navigation', { name: 'Breadcrumb' })
        .getByRole('link', { name: 'Tasks' })
        .click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tasks');
      await page.goto(`/households/${id}/tasks/new`);
      const form = adding(page);
      await form.getByLabel('What needs doing').fill('Do the dishes');
      await form.getByLabel('How long it takes, in minutes').fill('20');
      await form.getByLabel('Area').selectOption({ label: 'Kitchen' });
      await page.getByRole('button', { name: 'Add task' }).click();
      await expect(form.getByRole('status')).toHaveText('Do the dishes is added.');
      await form.getByLabel('What needs doing').fill('Pay the bills');
      await form.getByLabel('How long it takes, in minutes').fill('15');
      await page.getByRole('button', { name: 'Add task' }).click();
      await expect(form.getByRole('status')).toHaveText('Pay the bills is added.');

      await page.goto(`/households/${id}/tasks`);
      await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Kitchen', 'No area']);
      await expect(page.getByRole('rowgroup', { name: 'Kitchen' })).toContainText('Do the dishes');
      await expect(page.getByRole('rowgroup', { name: 'No area' })).toContainText('Pay the bills');

      // Removing the area leaves its tasks without one.
      await page.getByRole('link', { name: 'Areas' }).click();
      await page.getByRole('button', { name: 'Remove Kitchen' }).click();
      await expect(page.getByRole('status')).toHaveText(
        'Kitchen is removed. Its tasks have no area now.',
      );
      await page.goto(`/households/${id}/tasks`);
      await expect(page.getByRole('table', { name: 'Tasks' })).toContainText('Do the dishes');
    });
  });
}
