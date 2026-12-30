import type { Page } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { toggleChoices, unfold } from './plan';

// Swaps on the plan's page: a task handed off or traded for another, each member seeing what it does
// to their own balance alone before they answer (ADR-0002 §5, clarification). `notifications.e2e.ts`
// has what they hear of it.

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

const waiting = (page: Page) => page.getByRole('region', { name: 'Swaps waiting for an answer' });
const balance = /^Your balance: .+ now, about .+ once it’s done$/;

/** Offers the first `task` that can be swapped to `to`, for the choice named `choice`. */
const offer = async (page: Page, task: string, to: string, choice: string | RegExp) => {
  const item = page
    .getByRole('listitem')
    .filter({ has: page.getByText('Swap or hand off') })
    .filter({ hasText: task })
    .first();
  await toggleChoices(item);
  await item.getByText('Swap or hand off').click();
  // What it is for comes before whom, by member, so a long name cuts off neither.
  const option = item
    .getByLabel('Offer it for')
    .locator(`optgroup[label="${to}"] option`)
    .filter({ hasText: choice });
  const value = await option.first().getAttribute('value');
  await item.getByLabel('Offer it for').selectOption(value);
  await item.getByRole('button', { name: `Offer: ${task}` }).click();
  await expect(page.getByText(`${task} is offered. It moves once they accept.`)).toBeVisible();
  // The task itself says so, where whoever offered it is looking, instead of the form (UI-7).
  const offered = page.getByRole('listitem').filter({ hasText: `Offered to ${to}, waiting` });
  await expect(offered).toHaveCount(1);
  await expect(offered).toContainText(task);
  await expect(offered.getByText(`Offered to ${to}, waiting for an answer.`)).toBeInViewport();
  await expect(offered.getByText('Swap or hand off')).toHaveCount(0);
  return offered;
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
      await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
      await accounts.publishThisWeek(id);

      const device = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      try {
        // Alex offers Robin one of their dishes, for nothing in return, and waits.
        const other = await device.newPage();
        await signIn(other, alex, `/households/${id}`);
        await other.goto(`/households/${id}/plan`);
        const offered = await offer(other, 'Dishes', 'Robin', 'Nothing in return, to Robin');
        if (javaScriptEnabled) {
          await expect(offered.getByText(/^Offered to Robin/)).toBeFocused();
          await expectAccessible(other, 'offered');
        }
        await expect(waiting(other).getByText('Waiting for Robin to answer.')).toBeVisible();
        await expect(waiting(other).getByText(balance)).toHaveCount(1);
        // They can withdraw it, not answer it.
        await expect(waiting(other).getByRole('button')).toHaveText(['Withdraw the offer']);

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
        // Nothing is left to list, so neither is an empty box.
        await expect(waiting(page).getByRole('list')).toHaveCount(0);
        // The button left, so the focus goes to the heading it was under (UI-7).
        if (javaScriptEnabled) {
          await expect(waiting(page).getByRole('heading', { name: 'Swaps' })).toBeFocused();
        }
        const robins = page.getByRole('region', { name: 'Robin (you)' }).getByRole('listitem');
        await expect(robins).toHaveCount(1);
        await expect(robins).toContainText('Dishes');
        // Alex's page, still open, follows: nothing says any more that the offer waits.
        if (javaScriptEnabled) {
          // A mouse left on a list keeps it from changing under it (ADR-0019 §4).
          await other.mouse.move(0, 0);
          await expect(other.getByText('Waiting for Robin to answer.')).toHaveCount(0);
          await expect(other.getByText(/It moves once they accept/)).toHaveCount(0);
        }

        // Robin offers it back for Alex's vacuuming, which Alex declines: nothing moves.
        await offer(page, 'Dishes', 'Alex', 'Vacuum (any day this week), from Alex');
        await other.reload();
        await expect(waiting(other)).toContainText(
          /Robin offers Alex \(you\): Dishes \(.+\), for Vacuum \(any day this week\)\./,
        );
        await waiting(other).getByRole('button', { name: 'Decline' }).click();
        await expect(waiting(other).getByRole('status')).toHaveText('The swap is declined.');
        // Nothing is left to list, so neither is an empty box.
        await expect(waiting(other).getByRole('list')).toHaveCount(0);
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
        await offer(other, 'Dishes', 'Robin', 'Nothing in return, to Robin');

        // Robin has the plan open twice, and declines in one of them.
        await signIn(page, account, `/households/${id}`);
        await page.goto(`/households/${id}/plan`);
        const elsewhere = await context.newPage();
        await elsewhere.goto(`/households/${id}/plan`);
        await waiting(elsewhere).getByRole('button', { name: 'Decline' }).click();
        await expect(waiting(elsewhere).getByRole('status')).toHaveText('The swap is declined.');

        await waiting(page).getByRole('button', { name: 'Accept' }).click();
        const summary = page.getByRole('region', { name: 'The swap didn’t work' });
        await expect(summary).toContainText('That swap isn’t waiting for an answer any more.');
        await expect(waiting(page).getByRole('button')).toHaveCount(0);
        if (javaScriptEnabled) await expect(summary).toBeFocused();
      } finally {
        await device.close();
      }
    });
  });
}

for (const [size, viewport] of [
  ['this size', null],
  ['a phone on its side', { width: 844, height: 390 }],
] as const) {
  test(`a second press of Offer is the same offer, at ${size}`, async ({
    page,
    accounts,
    account,
  }) => {
    if (viewport) await page.setViewportSize(viewport);
    const id = await accounts.addHousehold(account.email, 'Ash Lane');
    const alex = { email: `alex-${account.email}`, password: account.password };
    await accounts.add(alex);
    await accounts.addMember(alex.email, id, 'Alex');
    await accounts.setShare(id, alex.email, 0);
    await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
    await accounts.publishThisWeek(id);
    await signIn(page, account, `/households/${id}`);
    await page.goto(`/households/${id}/plan`);
    const task = page.getByRole('listitem').filter({ hasText: 'Dishes' });
    await toggleChoices(task);
    await task.getByText('Swap or hand off').click();
    await task.getByRole('button', { name: 'Offer: Dishes' }).dblclick();

    const offered = page.getByText('Offered to Alex, waiting for an answer.');
    await expect(offered).toBeFocused();
    await expect(offered).toBeInViewport();
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('The swap didn’t work')).toHaveCount(0);
    await expect(waiting(page).getByRole('listitem')).toHaveCount(1);
  });
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(
    javaScriptEnabled ? 'withdrawing, with JavaScript' : 'withdrawing, without JavaScript',
    () => {
      test.use({ javaScriptEnabled });

      test('whoever offered a task withdraws it, and it can no longer be accepted', async ({
        page,
        context,
        browser,
        baseURL,
        accounts,
        account,
      }, testInfo) => {
        // Live updates are off, so Alex's page still shows the offer once it is withdrawn.
        const on = { ...flags, 'live-updates': false };
        await forceFlags(context, baseURL, on);
        const id = await accounts.addHousehold(account.email, 'Ash Lane');
        const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
        await accounts.add(alex);
        await accounts.addMember(alex.email, id, 'Alex');
        await accounts.setShare(id, alex.email, 0);
        await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
        await accounts.publishThisWeek(id);
        await signIn(page, account, `/households/${id}`);
        await page.goto(`/households/${id}/plan`);
        await offer(page, 'Dishes', 'Alex', 'Nothing in return, to Alex');

        const device = await deviceOf(browser, 'alex', on, { javaScriptEnabled });
        try {
          const other = await device.newPage();
          await signIn(other, alex, `/households/${id}`);
          await other.goto(`/households/${id}/plan`);
          await expect(waiting(other).getByRole('button', { name: 'Accept' })).toBeVisible();
          // Only whoever offered it withdraws it.
          await expect(
            waiting(other).getByRole('button', { name: 'Withdraw the offer' }),
          ).toHaveCount(0);

          const withdraw = waiting(page).getByRole('button', { name: 'Withdraw the offer' });
          await expect(withdraw).toHaveAccessibleDescription(/^Robin \(you\) offers Alex: Dishes/);
          if (javaScriptEnabled) await expectAccessible(page, 'an offer to withdraw');
          await withdraw.press('Enter');
          await expect(waiting(page).getByRole('status')).toHaveText('The offer is withdrawn.');
          await expect(waiting(page).getByRole('list')).toHaveCount(0);
          if (javaScriptEnabled) {
            await expect(waiting(page).getByRole('heading', { name: 'Swaps' })).toBeFocused();
            await expectAccessible(page, 'an offer withdrawn');
          }
          // It is Robin's as before, to offer again.
          const item = page.getByRole('listitem').filter({ hasText: 'Dishes' });
          await expect(item.getByText('Swap or hand off')).toHaveCount(1);

          await waiting(other).getByRole('button', { name: 'Accept' }).click();
          await expect(other.getByRole('region', { name: 'The swap didn’t work' })).toContainText(
            'That swap isn’t waiting for an answer any more.',
          );
          await other.goto(`/households/${id}/notifications`);
          await expect(
            other.getByText(/^Robin offered you Dishes.*, but the offer no longer applies\.$/),
          ).toBeVisible();
        } finally {
          await device.close();
        }
      });
    },
  );
}

test('an offer to withdraw fits 320 px in Dutch, also with text at 200% (UI-16)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}, testInfo) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.setShare(id, alex.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  await offer(page, 'Dishes', 'Alex', 'Nothing in return, to Alex');
  if (!baseURL) throw new Error('No base URL');
  await context.addCookies([{ name: 'PARAGLIDE_LOCALE', value: 'nl', url: baseURL }]);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.reload();
  const withdraw = page.getByRole('button', { name: 'Het aanbod intrekken' });
  await expect(withdraw).toBeVisible();
  await expectAccessible(page, 'an offer to withdraw, in Dutch at 320 px');
  for (const size of ['200%', '100%']) {
    const { scrollWidth, clientWidth } = await page.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
    }, size);
    expect(scrollWidth, `text at ${size}`).toBe(clientWidth);
  }
  await withdraw.click();
  await expect(page.getByRole('status').filter({ hasText: 'Het aanbod' })).toHaveText(
    'Het aanbod is ingetrokken.',
  );
});

test('a task chosen in return that gets done leaves nothing chosen until they choose again', async ({
  page,
  accounts,
  account,
}) => {
  // Robin, a head with two factors, offers Kim's tasks for Kim, who has no account.
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim');
  for (const name of ['Dishes', 'Vacuum', 'Laundry', 'Ironing']) {
    await accounts.addTask(id, { name, duration: 30, frequency: 'weekly' });
  }
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  const kims = page.getByRole('region', { name: 'Kim' });
  await unfold(kims);
  const item = kims.getByRole('listitem').filter({ hasText: 'Swap or hand off' }).first();
  await toggleChoices(item);
  await item.getByText('Swap or hand off').click();
  const choice = item.getByLabel('Offer it for');
  const inReturn = choice.getByRole('option').nth(1);
  const chosen = (await inReturn.getAttribute('value')) ?? '';
  const [task = ''] = ((await inReturn.textContent()) ?? '').trim().split(' (');
  await choice.selectOption(chosen);

  // Robin does what they chose, so it can't be given in return any more.
  await page.getByRole('checkbox', { name: new RegExp(`^Done: ${task}, `) }).click();
  await expect(choice.locator(`option[value="${chosen}"]`)).toHaveCount(0);
  await expect(choice).toHaveValue('');
  await expect(choice.locator('option:checked')).toHaveText(/^\s*Choose\s*$/);
  await expectAccessible(page, 'a choice that is gone');
  // The browser asks for a choice, and nothing is sent (CODE-13).
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') sent.push(request.url());
  });
  await item.getByRole('button', { name: /^Offer: / }).click();
  await expect(choice).toBeFocused();
  await expect(choice.and(page.locator(':invalid'))).toHaveCount(1);
  expect(sent).toEqual([]);

  await choice.selectOption({ label: 'Nothing in return, to Robin (you)' });
  await expect(choice.getByRole('option', { name: 'Choose' })).toHaveCount(0);
  await item.getByRole('button', { name: /^Offer: / }).click();
  await expect(page.getByText(/ is offered\. It moves once they accept\.$/)).toBeVisible();
});
