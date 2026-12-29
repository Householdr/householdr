import type { Page, TestInfo } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { openDone, toggleChoices, unfold } from './plan';

// Marking the tasks of this week's published plan done, and undoing it (ADR-0006 §4): one tap for
// one's own, a choice of who did it for anything else, the day for others and the time for those
// it credits only (ADR-0018 §3), and the activity log's "to whom" (ADR-0018 §5). Two members at
// once (TEST-10). The test helpers publish this week's plan as starting now and publishing it do
// (`start.e2e.ts`).

const flags = {
  'sign-in': true,
  onboarding: true,
};

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** Opens the plan from the household's page, and returns this week's. */
const thisWeek = async (page: Page, id: string) => {
  await page.getByRole('link', { name: 'Plan', exact: true }).click();
  await expect(page).toHaveURL(`/households/${id}/plan`);
  const week = page.getByRole('region', { name: /^This week: / });
  // The address changes before the page does.
  await expect(week).toBeVisible();
  return week;
};

/**
 * Ash Lane, whose head Robin, the test's account, has every task of this week's published plan,
 * dishes every day from today: Alex, the other member with an account, has a share of 0.
 */
const household = async (
  accounts: Parameters<Parameters<typeof test>[2]>[0]['accounts'],
  email: string,
  testInfo: TestInfo,
  password: string,
) => {
  await accounts.addSecondFactor(email);
  const id = await accounts.addHousehold(email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.setShare(id, alex.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  return { id, alex };
};

// A completion's time, as “18:30”, in the page's language with the account's conventions (ADR-0008
// §6). Its day is “today”, as these tests mark tasks done the day they read them (ADR-0008 §6,
// clarification).
const time = String.raw`\d{1,2}:\d{2}(?:\s?[AP]M)?`;

/** What marking `task` done says: now and then, it asks how the task was too (ADR-0003 §3b). */
const markedDone = (task: string) =>
  new RegExp(`^${task} is marked done\\.(?: If you like, say below it how hard it was\\.)?$`);

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member marks their own task done with one tap, another sees the day only, and it is undone', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex } = await household(accounts, account.email, testInfo, account.password);
      await signIn(page, account, `/households/${id}`);
      const week = await thisWeek(page, id);
      const own = week.getByRole('region', { name: 'Robin (you)' }).getByRole('listitem').first();
      // A box at the end of the task's name, which says the task and its day.
      const box = own.getByRole('checkbox', { name: /^Done: Dishes, / });
      await expect(box).not.toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'this week, to do');
      await box.click();

      await expect(week.getByRole('status')).toHaveText(markedDone('Dishes'));
      // The time for whom it credits (ADR-0018 §3).
      await expect(own).toContainText(new RegExp(`Done today at ${time} by you\\.`));
      await expect(box).toBeChecked();
      await expect(box).toBeEnabled();
      await expect(own.getByRole('button', { name: /^Undo: / })).toHaveCount(0);
      if (javaScriptEnabled) {
        await expect(box).toBeFocused();
        await expectAccessible(page, 'done');
      }

      // Another member sees the day it was done, never the time, and can't undo it.
      const theirs = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      try {
        const other = await theirs.newPage();
        await signIn(other, alex, `/households/${id}`);
        const robins = (await thisWeek(other, id)).getByRole('region', { name: 'Robin' });
        await unfold(robins);
        const seen = robins.getByRole('listitem').first();
        await expect(seen).toContainText(new RegExp(`Done today by Robin\\.`));
        await expect(seen).not.toContainText(new RegExp(` at ${time}`));
        await expect(seen.getByRole('button', { name: /^Undo: / })).toHaveCount(0);
        await expect(seen.getByRole('checkbox')).toHaveCount(0);
        if (javaScriptEnabled) await expectAccessible(other, 'done, as another member sees it');
      } finally {
        await theirs.close();
      }

      await box.click();
      await expect(week.getByRole('status')).toHaveText('Dishes is open again.');
      await expect(own).not.toContainText('Done today');
      await expect(box).not.toBeChecked();
      if (javaScriptEnabled) {
        await expect(box).toBeFocused();
        await expectAccessible(page, 'undone');
      }
    });

    test('a member marks a task done with someone else, which the activity log shows', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex } = await household(accounts, account.email, testInfo, account.password);
      await signIn(page, account, `/households/${id}`);
      const week = await thisWeek(page, id);
      const own = week.getByRole('region', { name: 'Robin (you)' }).getByRole('listitem').first();
      // A disclosure's summary has no role of its own to find it by (TEST-3).
      await toggleChoices(own);
      await own.getByText('Done together, or by someone else?', { exact: true }).click();
      const who = own.getByRole('group', { name: 'Who did it?' });
      await expect(who.getByRole('checkbox', { name: 'Robin (you)' })).toBeChecked();
      await expect(who.getByRole('checkbox', { name: 'Alex' })).not.toBeChecked();

      // Nobody ticked: the choice says what is missing (UI-10).
      await who.getByRole('checkbox', { name: 'Robin (you)' }).uncheck();
      await own.getByRole('button', { name: /^Mark as done: Dishes, / }).click();
      const summary = page.getByRole('region', { name: 'Marking it done didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary).toContainText('Tick who did Dishes.');
      await expect(who).toHaveAccessibleDescription('Tick who did it.');
      if (javaScriptEnabled) await expectAccessible(page, 'nobody ticked');

      await who.getByRole('checkbox', { name: 'Robin (you)' }).check();
      await who.getByRole('checkbox', { name: 'Alex' }).check();
      await own.getByRole('button', { name: /^Mark as done: Dishes, / }).click();
      await expect(week.getByRole('status')).toHaveText(markedDone('Dishes'));
      await expect(own).toContainText(new RegExp(`Done today at ${time} by Alex and you\\.`));
      await expect(own).toContainText('Logged by you.');

      // Alex is credited too, so sees the time, and may undo it (ADR-0006 §4, clarification).
      const theirs = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      try {
        const other = await theirs.newPage();
        await signIn(other, alex, `/households/${id}`);
        const robins = (await thisWeek(other, id)).getByRole('region', { name: 'Robin' });
        await unfold(robins);
        const seen = robins.getByRole('listitem').first();
        await expect(seen).toContainText(new RegExp(`Done today at ${time} by you and Robin\\.`));
        await expect(seen).toContainText('Logged by Robin.');
        await toggleChoices(seen);
        await expect(seen.getByRole('button', { name: /^Undo: Dishes, / })).toBeVisible();
        // Who did what to whom, never a value (ADR-0018 §5).
        await other.goto(`/households/${id}/activity`);
        const entry = other.getByRole('list', { name: 'Activity' }).getByRole('listitem');
        await expect(entry).toHaveCount(1);
        await expect(entry).toContainText('Robin marked a task done for you.');
        await expect(entry).not.toContainText(/\d+ points?|\d{2}:\d{2}/);
        if (javaScriptEnabled) await expectAccessible(other, 'activity');
      } finally {
        await theirs.close();
      }
    });
  });
}

test('of two members marking a task done at once, the second is told who did it (TEST-10)', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}, testInfo) => {
  // Live updates would show it done first (ADR-0019 §1): Robin's page hasn't heard yet.
  await forceFlags(context, baseURL, { ...flags, 'live-updates': false });
  const { id, alex } = await household(accounts, account.email, testInfo, account.password);
  await signIn(page, account, `/households/${id}`);
  const week = await thisWeek(page, id);
  const own = week.getByRole('region', { name: 'Robin (you)' }).getByRole('listitem').first();
  const box = own.getByRole('checkbox', { name: /^Done: Dishes, / });
  await expect(box).not.toBeChecked();

  // Alex picks it up on a device of their own, while Robin's page still shows it open.
  const theirs = await deviceOf(browser, 'alex', flags);
  try {
    const other = await theirs.newPage();
    await signIn(other, alex, `/households/${id}`);
    const robins = (await thisWeek(other, id)).getByRole('region', { name: 'Robin' });
    await unfold(robins);
    const seen = robins.getByRole('listitem').first();
    // A disclosure's summary has no role of its own to find it by (TEST-3).
    await toggleChoices(seen);
    await seen.getByText('Someone did it?', { exact: true }).click();
    const who = seen.getByRole('group', { name: 'Who did it?' });
    await who.getByRole('checkbox', { name: 'Robin' }).uncheck();
    await who.getByRole('checkbox', { name: 'Alex (you)' }).check();
    await seen.getByRole('button', { name: /^Mark as done: Dishes, / }).click();
    await expect(seen).toContainText(new RegExp(`Done today at ${time} by you\\.`));
  } finally {
    await theirs.close();
  }

  await box.click();
  const summary = page.getByRole('region', { name: 'Marking it done didn’t work' });
  await expect(summary).toBeFocused();
  await expect(summary).toContainText('Dishes is done already, by Alex.');
  // The page now shows it done by Alex, on the day only, which a head may still undo.
  await expect(own).toContainText(new RegExp(`Done today by Alex\\.`));
  await expect(box).toBeChecked();
  await expect(box).toBeEnabled();
  await expectAccessible(page, 'done by someone else first');

  // It became Alex's work, which the activity log shows (ADR-0018 §5, clarification).
  await page.goto(`/households/${id}/activity`);
  const entry = page.getByRole('list', { name: 'Activity' }).getByRole('listitem');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText('Alex picked up a task of yours.');
  await expect(entry).not.toContainText(/Dishes|\d+ points?/);
});

test('a member’s own task done by someone else shows ticked, and they may not untick it', async ({
  page,
  browser,
  accounts,
  account,
}, testInfo) => {
  // Alex has every task this time: Robin's share is 0.
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.setShare(id, account.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);

  // Robin picks up Alex's first task.
  await signIn(page, account, `/households/${id}`);
  const alexs = (await thisWeek(page, id)).getByRole('region', { name: 'Alex' });
  await unfold(alexs);
  const picked = alexs.getByRole('listitem').first();
  await expect(picked.getByRole('checkbox', { name: /^Done: / })).toHaveCount(0);
  // A disclosure's summary has no role of its own to find it by (TEST-3).
  await toggleChoices(picked);
  await picked.getByText('Someone did it?', { exact: true }).click();
  const who = picked.getByRole('group', { name: 'Who did it?' });
  await who.getByRole('checkbox', { name: 'Alex' }).uncheck();
  await who.getByRole('checkbox', { name: 'Robin (you)' }).check();
  await picked.getByRole('button', { name: /^Mark as done: Dishes, / }).click();
  await expect(picked).toContainText(new RegExp(`Done today at ${time} by you\\.`));

  // Alex sees their task ticked, but neither logged it nor did it, so can't untick it.
  const theirs = await deviceOf(browser, 'alex', flags);
  try {
    const other = await theirs.newPage();
    await signIn(other, alex, `/households/${id}`);
    const own = await openDone(
      (await thisWeek(other, id)).getByRole('region', { name: 'Alex (you)' }),
    );
    await expect(own).toContainText(new RegExp(`Done today by Robin\\.`));
    const box = own.getByRole('checkbox', { name: /^Done: Dishes, / });
    await expect(box).toBeChecked();
    await expect(box).toBeDisabled();
    await expectAccessible(other, 'done by someone else, as the assignee sees it');
  } finally {
    await theirs.close();
  }
});

test('what next week’s draft takes over is still this week’s to do, and done shows there (ADR-0002 §2)', async ({
  page,
  accounts,
  account,
}) => {
  // Every task Robin's, with dishes every day and the windows every two weeks from today.
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim', { share: 0 });
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.addTask(id, { name: 'Windows', duration: 15, frequency: 'biweekly' });
  await accounts.publishThisWeek(id);
  // Next week's draft: its own dishes replace this week's, and the windows carry over.
  await accounts.draftNextWeek(id);
  await signIn(page, account, `/households/${id}`);
  const week = await thisWeek(page, id);
  const next = page.getByRole('region', { name: /^Next week: / });
  // Every task left this week can still be marked done.
  const tasks = week.getByRole('listitem');
  await expect(tasks).not.toHaveCount(0);
  await expect(week.getByRole('checkbox', { name: /^Done: / })).toHaveCount(await tasks.count());
  const carried = next.getByRole('listitem').filter({ hasText: 'Windows' });
  await expect(carried).toContainText(/\d+ points?/);

  await week.getByRole('checkbox', { name: /^Done: Windows, / }).click();
  await expect(week.getByRole('status')).toHaveText(markedDone('Windows'));
  // Next week shows it done, and as no work of its own there.
  await expect(carried).toContainText(new RegExp(`Done today at ${time} by you\\.`));
  await expect(carried).not.toContainText(/\d+ points?/);
  await expect(carried.getByRole('checkbox', { name: /^Done: Windows, / })).toBeChecked();
  await expect(next.getByRole('listitem').filter({ hasText: 'Dishes' }).first()).toContainText(
    /\d+ points?/,
  );
  await expectAccessible(page, 'carried over and done');
});

test('a task done earlier this week names its day, as the plan opens from a link', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await household(accounts, account.email, testInfo, account.password);
  await signIn(page, account, `/households/${id}`);
  const week = await thisWeek(page, id);
  const robins = week.getByRole('region', { name: 'Robin (you)' });
  await robins
    .getByRole('checkbox', { name: /^Done: Dishes, / })
    .first()
    .click();
  await expect(robins).toContainText('Done today');
  await page.goto(`/households/${id}`);
  // Early in a week it has no such day, so the plan's data says so of today (TEST-2).
  let changed = 0;
  let when = 'some-days-ago';
  await page.route(/\/plan\/__data\.json/, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    const earlier = body.replaceAll('"today"', `"${when}"`);
    if (earlier !== body) changed += 1;
    await route.fulfill({ response, body: earlier });
  });
  await thisWeek(page, id);
  expect(changed).toBeGreaterThan(0);
  await expect(await openDone(robins)).toContainText(/Done on [A-Z][a-z]+day at /);
  // A longer week can have the weekday twice, so from seven days ago it has its date (ADR-0006 §1).
  when = 'last-week';
  await page.goto(`/households/${id}`);
  await thisWeek(page, id);
  await expect(await openDone(robins)).toContainText(/Done on [A-Z][a-z]+day, \d+ [A-Z][a-z]+ at /);
  // The plan loads once more as its live updates start: that answer is still on its way here.
  await page.unrouteAll({ behavior: 'wait' });
});
