import type { TestAccount } from '@householdr/auth/testing';
import type { Page, TestInfo } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { toggleChoices, unfold } from './plan';

// A plan to take in at a glance: whoever looks at it finds their own tasks open and everyone else's
// folded to a name and how far they are, side by side where there is room (ADR-0011 §2). What someone
// opens stays open, and what a head has to act on is never folded.

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

type Accounts = Parameters<Parameters<typeof test>[2]>[0]['accounts'];

/** Ash Lane with Robin, a head, and Alex, with two tasks each. */
const household = async (accounts: Accounts, robin: TestAccount, testInfo: TestInfo) => {
  await accounts.addSecondFactor(robin.email);
  const id = await accounts.addHousehold(robin.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: robin.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  for (const name of ['Dishes', 'Laundry', 'Vacuum', 'Windows']) {
    await accounts.addTask(id, { name, duration: 20, frequency: 'weekly' });
  }
  return { id, alex };
};

const thisWeek = (page: Page) => page.getByRole('region', { name: /^This week: / });
const nextWeek = (page: Page) => page.getByRole('region', { name: /^Next week: / });

/** How far the page can be scrolled sideways, which is never (UI-16). */
const sideways = (page: Page) =>
  page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    return scrollWidth - clientWidth;
  });

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('everyone else’s tasks are folded to how many are done, and open for what was sent from there', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      const { id } = await household(accounts, account, testInfo);
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/plan`);
      const robins = thisWeek(page).getByRole('region', { name: 'Robin (you)' });
      const alexs = thisWeek(page).getByRole('region', { name: 'Alex' });
      await expect(robins).toContainText('0 of 2 done');
      await expect(robins.getByRole('listitem')).toHaveCount(2);
      await expect(alexs).toContainText('0 of 2 done');
      await expect(alexs.getByRole('listitem')).toHaveCount(0);

      await robins
        .getByRole('checkbox', { name: /^Done: / })
        .first()
        .click();
      await expect(robins).toContainText('1 of 2 done');

      await unfold(alexs);
      const task = alexs.getByRole('listitem').first();
      await toggleChoices(task);
      await task.getByText('Someone did it?', { exact: true }).click();
      await task.getByRole('button', { name: /^Mark as done: / }).click();
      await expect(alexs).toContainText('1 of 2 done');
      await expect(alexs.getByRole('listitem')).toHaveCount(2);
      const undo = task.getByRole('button', { name: /^Undo: / });
      await expect(undo).toBeVisible();
      if (javaScriptEnabled) {
        await expect(undo).toBeFocused();
        await expectAccessible(page, 'with everyone’s list open');
      }
      await undo.click();
      await expect(alexs).toContainText('0 of 2 done');
      await expect(alexs.getByRole('listitem')).toHaveCount(2);
      // The choices are folded together again, which the focus is on.
      await expect(task.getByText('Someone did it?', { exact: true })).toBeHidden();
      if (javaScriptEnabled) await expect(task.locator('summary').first()).toBeFocused();
    });
  });
}

test('a list stays open or folded as its reader left it when the plan changes (ADR-0019 §4)', async ({
  page,
  browser,
  accounts,
  account,
}, testInfo) => {
  const { id, alex } = await household(accounts, account, testInfo);
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  const stream = page.waitForResponse((response) => response.url().endsWith('/live'));
  await page.goto(`/households/${id}/plan`);
  await stream;
  const robins = thisWeek(page).getByRole('region', { name: 'Robin (you)' });
  const alexs = thisWeek(page).getByRole('region', { name: 'Alex' });
  // Robin folds their own list and opens Alex's.
  await robins.getByRole('heading').click();
  await expect(robins.getByRole('listitem')).toHaveCount(0);
  await unfold(alexs);
  await page.mouse.move(0, 0);

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/plan`);
    await other
      .getByRole('checkbox', { name: /^Done: / })
      .first()
      .click();
    // A list open to be read holds nothing back.
    await expect(alexs).toContainText('1 of 2 done');
    await expect(alexs.getByRole('listitem')).toHaveCount(2);
    await expect(robins.getByRole('listitem')).toHaveCount(0);
  } finally {
    await device.close();
  }
});

test('the focus stays near a task that goes to a folded list meanwhile (UI-7)', async ({
  page,
  accounts,
  account,
  context,
}, testInfo) => {
  const { id } = await household(accounts, account, testInfo);
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  const stream = page.waitForResponse((response) => response.url().endsWith('/live'));
  await page.goto(`/households/${id}/plan`);
  await stream;
  const robins = thisWeek(page).getByRole('region', { name: 'Robin (you)' });
  await robins.getByRole('listitem').first().locator('summary').first().focus();

  const elsewhere = await context.newPage();
  await elsewhere.goto(`/households/${id}/plan`);
  const task = thisWeek(elsewhere)
    .getByRole('region', { name: 'Robin (you)' })
    .getByRole('listitem')
    .first();
  await toggleChoices(task);
  await task.getByText('Move to someone else').click();
  await task.getByRole('radio', { name: 'Alex' }).check();
  await task.getByRole('button', { name: /^Move: / }).click();
  await expect(robins.getByRole('listitem')).toHaveCount(1);
  await expect(page.locator(':focus')).toBeVisible();
  expect(await robins.evaluate((list) => list.contains(document.activeElement))).toBe(true);
});

test('a head goes to next week’s draft from the top, and sees what nobody has without opening anything', async ({
  page,
  browser,
  accounts,
  account,
}, testInfo) => {
  const { id, alex } = await household(accounts, account, testInfo);
  await accounts.publishThisWeek(id);
  const today = Temporal.Now.plainDateISO('Europe/Brussels');
  const monday = today.subtract({ days: today.dayOfWeek - 1 }).add({ weeks: 1 });
  for (const { email } of [account, alex]) {
    await accounts.absent(id, email, monday.toString(), monday.add({ days: 6 }).toString());
  }
  await accounts.draftNextWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  const link = page.getByRole('link', { name: 'Next week’s draft' });
  await expect(link).toBeInViewport();
  await link.click();
  await expect(nextWeek(page).getByRole('heading', { level: 2 })).toBeInViewport();
  const nobody = nextWeek(page).getByRole('region', { name: 'Not given to anyone' });
  await expect(nobody.getByRole('listitem').first()).toBeVisible();
  await expectAccessible(page, 'a draft with tasks nobody has');

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/plan`);
    await expect(thisWeek(other)).toBeVisible();
    await expect(other.getByRole('link', { name: 'Next week’s draft' })).toHaveCount(0);
  } finally {
    await device.close();
  }

  // Once it is published, there is nothing to go there for.
  await nextWeek(page).getByRole('button', { name: 'Publish now' }).click();
  await expect(nextWeek(page).getByRole('status')).toContainText('The plan is published');
  await expect(link).toHaveCount(0);
});

for (const [size, viewport, beside] of [
  ['320 px wide', { width: 320, height: 640 }, false],
  ['a phone on its side', { width: 844, height: 390 }, false],
  ['1024 px wide', { width: 1024, height: 768 }, true],
  ['1920 px wide', { width: 1920, height: 1080 }, true],
] as const) {
  test(`at ${size}, the lists are ${beside ? 'side by side' : 'below each other'}`, async ({
    page,
    accounts,
    account,
  }, testInfo) => {
    const { id } = await household(accounts, account, testInfo);
    await accounts.publishThisWeek(id);
    await page.setViewportSize(viewport);
    await signIn(page, account, `/households/${id}`);
    await page.goto(`/households/${id}/plan`);
    const lists = [/^Robin/, /^Alex/].map((name) => thisWeek(page).getByRole('region', { name }));
    const [robins, alexs] = await Promise.all(lists.map((list) => list.boundingBox()));
    if (!robins || !alexs) throw new Error('Not both lists');
    expect(alexs.x >= robins.x + robins.width).toBe(beside);
    expect(alexs.y >= robins.y + robins.height).toBe(!beside);
    expect(await sideways(page)).toBe(0);
    if (beside) {
      const menu = await page.getByRole('navigation', { name: 'Main menu' }).boundingBox();
      expect((menu?.x ?? 0) + (menu?.width ?? Infinity)).toBeLessThanOrEqual(robins.x);
    }
    // Everything that opens is large enough for a finger (UI-8).
    for (const summary of await page.locator('summary:visible').all()) {
      expect((await summary.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await expectAccessible(page, `the plan, ${size}`);
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    expect(await sideways(page), 'with text at 200%').toBe(0);
  });
}

test('printed, the plan shows everyone’s tasks', async ({ page, accounts, account }, testInfo) => {
  const { id } = await household(accounts, account, testInfo);
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  const alexs = thisWeek(page).getByRole('region', { name: 'Alex' }).locator('li');
  await expect(alexs).toHaveCount(2);
  await expect(alexs.first()).toBeHidden();
  await page.emulateMedia({ media: 'print' });
  for (const task of await alexs.all()) await expect(task).toBeVisible();
  await expect(alexs.first().getByText('Someone else?')).toBeHidden();
});
