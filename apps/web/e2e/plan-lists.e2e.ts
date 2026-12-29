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
      // The form is folded again; the focus is on what opens the task.
      await expect(task.getByRole('group', { name: 'Who did it?' })).toBeHidden();
      if (javaScriptEnabled) await expect(task.locator('summary').first()).toBeFocused();
    });
  });
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head marks a task done with one tap for someone without an account (ADR-0006 §4)', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await accounts.setShare(id, account.email, 0);
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/plan`);
      const kims = thisWeek(page).getByRole('region', { name: 'Kim' });
      await unfold(kims);
      const box = kims.getByRole('checkbox', { name: /^Done: Dishes, / });
      if (javaScriptEnabled) await expectAccessible(page, 'a task to mark done for Kim');
      await box.click();
      await expect(box).toBeChecked();
      await expect(kims).toContainText('1 of 1 done');
      await expect(kims.getByRole('listitem')).toContainText(
        /Logged by you.*Done today .*by Kim\./s,
      );
      if (javaScriptEnabled) await expect(box).toBeFocused();
      await box.click();
      await expect(box).not.toBeChecked();
      await expect(kims).toContainText('0 of 1 done');
      // Someone else may have done it all the same.
      await toggleChoices(kims.getByRole('listitem'));
      await kims.getByText('Done together, or by someone else?').click();
      await expect(kims.getByRole('checkbox', { name: 'Kim', exact: true })).toBeChecked();
    });

    test('a head picks up a task that nobody has with one tap (ADR-0006 §3)', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
      const today = Temporal.Now.plainDateISO('Europe/Brussels');
      const monday = today.subtract({ days: today.dayOfWeek - 1 });
      const sunday = monday.add({ days: 6 });
      const away: [string, string] = [monday.toString(), sunday.toString()];
      await accounts.absent(id, account.email, ...away);
      await accounts.addProfile(id, 'Kim', { away });
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/plan`);
      const nobodys = thisWeek(page).getByRole('region', { name: 'Not given to anyone' });
      // Who gets the points is said before (ADR-0002 §1).
      await expect(nobodys).toContainText(
        'Marking one done gives the points to you. Did someone else do it? Open the task and choose them.',
      );
      await nobodys.getByRole('checkbox', { name: /^Done: Dishes, / }).click();
      await expect(thisWeek(page).getByText(/Done today .*by you\./)).toBeVisible();
    });
  });
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a task just done stays where it is, and is under Done the next time (ADR-0049 §3)', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      for (const name of ['Dishes', 'Laundry', 'Vacuum']) {
        await accounts.addTask(id, { name, duration: 20, frequency: 'weekly' });
      }
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/plan`);
      const today = thisWeek(page).getByRole('list', { name: 'Today' }).getByRole('listitem');
      const done = thisWeek(page).getByRole('list', { name: 'Done' }).getByRole('listitem');
      const opener = thisWeek(page).getByText('1 task', { exact: true });
      const box = page.getByRole('checkbox', { name: /^Done: Laundry, / });
      await expect(today).toHaveText([/Dishes/, /Laundry/, /Vacuum/]);
      const before = await today.nth(1).boundingBox();
      await box.click();
      await expect(box).toBeChecked();
      await expect(today).toHaveText([/Dishes/, /Laundry/, /Vacuum/]);
      if (javaScriptEnabled) expect((await today.nth(1).boundingBox())?.y).toBe(before?.y);
      await expect(opener).toHaveCount(0);

      await page.goto(`/households/${id}/plan`);
      await expect(today).toHaveText([/Dishes/, /Vacuum/]);
      await expect(done).toHaveCount(0);
      await opener.click();
      await expect(done).toHaveText([/Laundry[^]*Done today/]);
      if (javaScriptEnabled) await expectAccessible(page, 'with what is done open');

      // Undone, it is open among the others again.
      await box.click();
      await expect(box).not.toBeChecked();
      await expect(today).toHaveText([/Dishes/, /Laundry/, /Vacuum/]);
      await expect(opener).toHaveCount(0);
      if (javaScriptEnabled) await expect(box).toBeFocused();

      for (const name of ['Dishes', 'Laundry', 'Vacuum']) {
        const each = page.getByRole('checkbox', { name: new RegExp(`^Done: ${name}, `) });
        await each.click();
        await expect(each).toBeChecked();
      }
      await expect(page.getByText('All done for this week.')).toBeVisible();
    });
  });
}

test('a task opens for why it is the reader’s and what else can be done, one form at a time (ADR-0049 §3)', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await household(accounts, account, testInfo);
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  const robins = thisWeek(page).getByRole('region', { name: 'Robin (you)' });
  const task = robins.getByRole('listitem').first();
  const why = task.getByText(/^Why/);
  await expect(why).toBeHidden();
  await toggleChoices(task);
  await expect(why).toBeVisible();
  const move = task.getByRole('group', { name: 'Who does it?' });
  const swap = task.getByRole('combobox', { name: 'Offer it for' });
  await task.getByText('Move to someone else').click();
  await expect(move).toBeVisible();
  await task.getByText('Swap or hand off').click();
  await expect(swap).toBeVisible();
  await expect(move).toBeHidden();
  await expectAccessible(page, 'a task with a form open');
});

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
  const alexs = thisWeek(page).getByRole('region', { name: 'Alex' });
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
  } finally {
    await device.close();
  }

  // Nor does going to another page and back change it.
  await page.getByRole('link', { name: 'Tasks', exact: true }).click();
  await expect(page).toHaveURL(`/households/${id}/tasks`);
  await page.goBack();
  await expect(alexs.getByRole('listitem')).toHaveCount(2);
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
  // “Publish now” is the page's one filled button, so Add is outlined (ADR-0049 §1).
  const publish = nextWeek(page).getByRole('button', { name: 'Publish now' });
  const filled = await publish.evaluate((button) => getComputedStyle(button).backgroundColor);
  const add = page
    .getByRole('main')
    .locator('summary')
    .filter({ hasText: /^\s*Add\s*$/ });
  await expect(add).not.toHaveCSS('background-color', filled);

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
  await publish.click();
  await expect(nextWeek(page).getByRole('status')).toContainText('The plan is published');
  await expect(link).toHaveCount(0);
  await expect(add).toHaveCSS('background-color', filled);
});

test('the lists are below each other on a phone, and side by side where there is room', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await household(accounts, account, testInfo);
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  const lists = thisWeek(page).getByRole('region', { name: /^(Robin|Alex)/ });
  // Both at one moment: the page still moves a little after the text size changed.
  const places = () =>
    lists.evaluateAll((sections) =>
      sections.map((section) => {
        const { x, y, width, height } = section.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
  for (const [width, height] of [
    [320, 640],
    [844, 390],
    [1024, 768],
    [1920, 1080],
  ] as const) {
    await page.setViewportSize({ width, height });
    const beside = width > 320;
    const [robins, alexs] = await places();
    if (!robins || !alexs) throw new Error('Not both lists');
    expect(alexs.x >= robins.x + robins.width, `beside at ${String(width)}`).toBe(beside);
    expect(alexs.y >= robins.y + robins.height, `below at ${String(width)}`).toBe(!beside);
    expect(await sideways(page)).toBe(0);
    if (width >= 1024) {
      const menu = await page.getByRole('navigation', { name: 'Main menu' }).boundingBox();
      expect((menu?.x ?? 0) + (menu?.width ?? Infinity)).toBeLessThanOrEqual(robins.x);
    }
    // Everything that opens is large enough for a finger (UI-8).
    for (const summary of await page.locator('summary:visible').all()) {
      expect((await summary.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    if (width === 320 || width === 1024) await expectAccessible(page, `at ${String(width)} px`);
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    expect(await sideways(page), `text at 200%, ${String(width)} px wide`).toBe(0);
    await page.evaluate(() => (document.documentElement.style.fontSize = ''));
  }
});

test('printed, the plan shows everyone’s tasks', async ({ page, accounts, account }, testInfo) => {
  const { id } = await household(accounts, account, testInfo);
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  const alexs = thisWeek(page).getByRole('region', { name: 'Alex' }).locator('li');
  await expect(alexs).toHaveCount(2);
  await expect(alexs.first()).toBeHidden();
  await page.emulateMedia({ media: 'print' });
  for (const task of await alexs.all()) {
    await expect(task).toBeVisible();
    // Why it is theirs, which takes a tap on the screen (ADR-0049 §3).
    await expect(task.getByText(/^Why/)).toBeVisible();
  }
  await expect(alexs.first().getByText('Someone did it?')).toBeHidden();
  await expect(
    page
      .getByRole('main')
      .locator('summary')
      .filter({ hasText: /^\s*Add\s*$/ }),
  ).toBeHidden();
});

test('someone who joined during the week reads that the next plan is their first (ADR-0005 §4)', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await signIn(page, alex, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  await expect(thisWeek(page).getByRole('region', { name: 'Alex (you)' })).toContainText(
    'Nothing this week. You join in from the next plan that’s made.',
  );
});
