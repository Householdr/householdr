import type { Page } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// Swaps on the plan's page: a task handed off or traded for another, each member seeing what it does
// to their own balance alone before they answer (ADR-0002 §5, clarification). `notifications.e2e.ts`
// has what they hear of it.

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

const waiting = (page: Page) => page.getByRole('region', { name: 'Swaps waiting for an answer' });
const balance = /^Your balance: .+ now, .+ once it’s done$/;

/** Offers the first `task` that can be swapped, for the choice named `choice`. */
const offer = async (page: Page, task: string, choice: string | RegExp) => {
  const item = page
    .getByRole('listitem')
    .filter({ has: page.getByText('Swap or hand off') })
    .filter({ hasText: task })
    .first();
  await item.getByText('Swap or hand off').click();
  const option = item.getByLabel('Offer it to').locator('option').filter({ hasText: choice });
  const value = await option.first().getAttribute('value');
  await item.getByLabel('Offer it to').selectOption(value);
  await item.getByRole('button', { name: `Offer: ${task}` }).click();
  await expect(page.getByText(`${task} is offered. It moves once they accept.`)).toBeVisible();
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('members hand off a task and trade another, each seeing their own balance only', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      // Ash Lane, whose head Robin, the test's account, has a share of 0, so Alex has every task.
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
      await accounts.add(alex);
      await accounts.addMember(alex.email, id, 'Alex');
      await accounts.setShare(id, account.email, 0);
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'daily' });
      await accounts.publishThisWeek(id);

      const device = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      try {
        // Alex offers Robin one of their dishes, for nothing in return, and waits.
        const other = await device.newPage();
        await signIn(other, alex, `/households/${id}`);
        await other.goto(`/households/${id}/plan`);
        await offer(other, 'Dishes', 'Robin, for nothing in return');
        await expect(waiting(other).getByText('Waiting for Robin to answer.')).toBeVisible();
        await expect(waiting(other).getByText(balance)).toHaveCount(1);
        await expect(waiting(other).getByRole('button')).toHaveCount(0);

        // Robin sees what it does to their own balance, and accepts.
        await signIn(page, account, `/households/${id}`);
        await page.goto(`/households/${id}/plan`);
        await expect(waiting(page)).toContainText(
          /Alex offers Robin \(you\): Dishes \(.+\), for nothing in return\./,
        );
        await expect(waiting(page).getByText(balance)).toHaveCount(1);
        if (javaScriptEnabled) await expectAccessible(page, 'a swap to answer');
        await waiting(page).getByRole('button', { name: 'Accept' }).click();
        await expect(waiting(page).getByRole('status')).toHaveText('The swap is done.');
        // The button left, so the focus goes to the heading it was under (UI-7).
        if (javaScriptEnabled) {
          await expect(waiting(page).getByRole('heading', { name: 'Swaps' })).toBeFocused();
        }
        const robins = page.getByRole('region', { name: 'Robin (you)' }).getByRole('listitem');
        await expect(robins).toHaveCount(1);
        await expect(robins).toContainText('Dishes');

        // Robin offers it back for one of Alex's vacuumings, which Alex declines: nothing moves.
        await offer(page, 'Dishes', /^Alex, for Vacuum/);
        await other.reload();
        await expect(waiting(other)).toContainText(
          /Robin offers Alex \(you\): Dishes \(.+\), for Vacuum \(.+\)\./,
        );
        await waiting(other).getByRole('button', { name: 'Decline' }).click();
        await expect(waiting(other).getByRole('status')).toHaveText('The swap is declined.');
        await page.goto(`/households/${id}/plan`);
        await expect(waiting(page)).toHaveCount(0);
        await expect(robins).toHaveCount(1);
        await expect(robins).toContainText('Dishes');
      } finally {
        await device.close();
      }
    });

    test('a swap declined in the meantime leaves the page, which says so', async ({
      page,
      context,
      browser,
      baseURL,
      accounts,
      account,
    }, testInfo) => {
      // Live updates are off, so nothing loads the page in between and drops the swap (ADR-0019 §1).
      await forceFlags(context, baseURL, { ...flags, 'live-updates': false });
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
      await accounts.add(alex);
      await accounts.addMember(alex.email, id, 'Alex');
      await accounts.setShare(id, account.email, 0);
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await accounts.publishThisWeek(id);

      const device = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      try {
        const other = await device.newPage();
        await signIn(other, alex, `/households/${id}`);
        await other.goto(`/households/${id}/plan`);
        await offer(other, 'Dishes', 'Robin, for nothing in return');

        // Robin has the plan open twice, and declines in one of them.
        await signIn(page, account, `/households/${id}`);
        await page.goto(`/households/${id}/plan`);
        const elsewhere = await context.newPage();
        await elsewhere.goto(`/households/${id}/plan`);
        await waiting(elsewhere).getByRole('button', { name: 'Decline' }).click();
        await expect(waiting(elsewhere).getByRole('status')).toHaveText('The swap is declined.');

        await waiting(page).getByRole('button', { name: 'Accept' }).click();
        const summary = page.getByRole('region', { name: 'The swap didn’t work' });
        await expect(summary).toContainText('That swap was answered already.');
        await expect(waiting(page).getByRole('button')).toHaveCount(0);
        if (javaScriptEnabled) await expect(summary).toBeFocused();
      } finally {
        await device.close();
      }
    });
  });
}
