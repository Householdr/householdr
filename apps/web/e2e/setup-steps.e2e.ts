import type { Page } from '@playwright/test';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// Setting up a household step by step, with back and skip, resuming where the head left off, from
// the start page only (ADR-0007 §2, clarification).

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

const goOn = (page: Page) => page.getByRole('button', { name: 'Continue', exact: true }).click();
const goBack = (page: Page) =>
  page.getByRole('link', { name: 'Back to the previous step' }).click();

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head goes through the steps, leaves, and resumes where they were', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      const at = (path: string) => expect(page).toHaveURL(`/households/${id}${path}`);
      const step = (n: number) =>
        expect(page.getByText(`Step ${String(n)} of 7`, { exact: true })).toBeVisible();

      // The members, on the household's own page.
      await signIn(page, account, `/households/${id}`);
      await step(2);
      if (javaScriptEnabled) await expectAccessible(page, 'step 2');
      await goOn(page);

      // The questions about the home, skipped, lead to the tasks; those answers aren't kept.
      await at('/tasks/catalogue');
      await step(3);
      if (javaScriptEnabled) await expectAccessible(page, 'step 3');
      await page.getByRole('link', { name: 'Skip these questions' }).click();
      await at('/tasks/catalogue?home=#choices');
      await step(4);
      await page.goto('/');
      await at('/tasks/catalogue');
      await step(3);

      // As they were ticked, the tasks hold the waste collection's, so step 5 is next.
      await page.getByRole('button', { name: 'Add the tasks' }).click();
      await expect(page).toHaveURL(/\/tasks\/calendar\?added=\d+$/);
      await step(5);
      if (javaScriptEnabled) await expectAccessible(page, 'step 5');
      // A task's own days lead back to this step only, not out of the steps (ADR-0049 §2).
      const trail = page.getByRole('navigation', { name: 'Breadcrumb' });
      await expect(trail).toHaveCount(0);
      await page
        .getByRole('link', { name: /^Set the days / })
        .first()
        .click();
      await expect(trail.getByRole('link')).toHaveText(['Set the collection days']);
      await trail.getByRole('link').click();
      await at('/tasks/calendar');
      await step(5);
      await goOn(page);

      await at('/shares');
      await step(6);
      await expect(page.getByText('You can leave this step as it is')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'step 6');

      // Back, a step at a time, which undoes nothing.
      await goBack(page);
      await at('/tasks/calendar');
      await goBack(page);
      await at('/tasks');
      await step(4);
      if (javaScriptEnabled) await expectAccessible(page, 'step 4, from the task list');
      await goBack(page);
      await at('/tasks/catalogue');
      await step(3);
      await goBack(page);
      await at('');
      await expect(page.getByRole('region', { name: 'Setting up' })).toContainText(
        'The members below are step 2.',
      );
      await page.goto('/');
      await at('/shares');

      // The household's page stays reachable, and leads on.
      await page.getByRole('link', { name: 'Back to the household' }).click();
      await at('');
      const setup = page.getByRole('region', { name: 'Setting up' });
      await expect(setup).toContainText('You’re at step 6 of 7.');
      await setup.getByRole('link', { name: 'Continue setting up' }).click();
      await at('/shares');
      await goOn(page);

      await at('/start');
      await step(7);
      if (javaScriptEnabled) await expectAccessible(page, 'step 7');
      await page.getByRole('radio', { name: /^Start on / }).check();
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await at('?started');
      await expect(setup).toHaveCount(0);
      await page.goto('/');
      await at('');
      await page.goto(`/households/${id}/shares`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Shares');
      await expect(page.getByText(/^Step \d of 7$/)).toHaveCount(0);
    });

    test('a head with only tasks of their own goes on from the task list', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await signIn(page, account, `/households/${id}`);
      // Opened before its turn, a later step leads back to the one setup is at, and finishes nothing.
      await page.goto(`/households/${id}/shares`);
      await goOn(page);
      await expect(page).toHaveURL(`/households/${id}`);
      await goOn(page);
      await expect(page).toHaveURL(`/households/${id}/tasks/catalogue`);
      await page.goto(`/households/${id}/tasks`);
      await goOn(page);
      // None follows an outside calendar, so step 5 is passed over, both ways.
      await expect(page).toHaveURL(`/households/${id}/shares`);
      await goBack(page);
      await expect(page).toHaveURL(`/households/${id}/tasks`);
    });
  });
}

test('with several households, the start page leads to where each one’s setup resumes', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const ash = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addHousehold(account.email, 'Birch Court');
  await signIn(page, account, '/');
  await page.goto(`/households/${ash}`);
  await goOn(page);
  await expect(page).toHaveURL(`/households/${ash}/tasks/catalogue`);
  await page.goto('/');
  await page.getByRole('link', { name: 'Ash Lane' }).click();
  await expect(page).toHaveURL(`/households/${ash}/tasks/catalogue`);
});
