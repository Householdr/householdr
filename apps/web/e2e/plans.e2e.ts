import type { Page } from '@playwright/test';
import { nearDays } from '../src/lib/intl';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  signIn,
  test,
  openSetting,
} from './fixtures';
import { toggleChoices, unfold } from './plan';

// Each week's plan: heads see the draft and can publish it early, everyone sees the published plan,
// and each task says why it went to whoever has it (ADR-0006 §2, ADR-0007 §5). The test helpers take
// the household out of setup and draft next week's plan as the scheduler would (ADR-0007 §2);
// `start.e2e.ts` starts one as a head does.

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** Opens the plan from the household's page. */
const openPlan = async (page: Page, id: string) => {
  await page.getByRole('link', { name: 'Plan', exact: true }).click();
  await expect(page).toHaveURL(`/households/${id}/plan`);
  await expect(page).toHaveTitle('Plan · Ash Lane · Householdr');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Plan');
};

/** Sets the task `task` to never go to `name`, on its page. */
const neverTheirs = async (page: Page, id: string, task: string, name: string) => {
  await page.goto(`/households/${id}/tasks`);
  await page.getByRole('link', { name: task, exact: true }).click();
  await openSetting(page, 'Who does it');
  await page.getByLabel(name, { exact: true }).selectOption('Never theirs');
  await page.getByRole('button', { name: 'Save the task' }).click();
  await expect(page.getByRole('status')).toHaveText('The task is saved.');
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head sees next week’s draft and publishes it early; then everyone sees it', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
      await accounts.add(alex);
      await accounts.addMember(alex.email, id, 'Alex');
      await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await accounts.draftNextWeek(id);

      // Only heads see the draft (ADR-0006 §2, clarification).
      const theirs = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      try {
        const other = await theirs.newPage();
        await signIn(other, alex, `/households/${id}`);
        await openPlan(other, id);
        await expect(other.getByText('There’s no plan to show yet.')).toBeVisible();

        await signIn(page, account, `/households/${id}`);
        await openPlan(page, id);
        const week = page.getByRole('region', { name: /^Next week: / });
        await expect(week.getByText(/^This is a draft\. Only heads see it until/)).toBeVisible();
        await expect(week.getByRole('heading', { level: 3 })).toHaveText([
          'Robin (you)',
          'Everyone else',
        ]);
        await unfold(week.getByRole('region', { name: 'Alex' }));
        // Eight tasks between the two, each saying why it went where it did (ADR-0007 §5).
        const tasks = week.getByRole('listitem');
        await expect(tasks).toHaveCount(8);
        await expect(tasks.filter({ hasText: /Why\s*(You|Alex) had the least to do/ })).toHaveCount(
          8,
        );
        // Points for one's own tasks only (ADR-0003 §5).
        const robins = week.getByRole('region', { name: 'Robin (you)' }).getByRole('listitem');
        const alexs = week.getByRole('region', { name: 'Alex' }).getByRole('listitem');
        await expect(robins.filter({ hasText: /\d+ points?/ })).toHaveCount(await robins.count());
        await expect(alexs.filter({ hasText: /\d+ points?/ })).toHaveCount(0);
        if (javaScriptEnabled) await expectAccessible(page, 'a head’s draft');

        await week.getByRole('button', { name: 'Publish now' }).click();
        await expect(week.getByRole('status')).toHaveText(
          'The plan is published: everyone in the household sees it now.',
        );
        await expect(week.getByRole('button', { name: 'Publish now' })).toHaveCount(0);
        await expect(week.getByText(/^This is a draft/)).toHaveCount(0);
        if (javaScriptEnabled) {
          await expect(week.getByRole('heading', { level: 2 })).toBeFocused();
          await expectAccessible(page, 'published');
        }

        await other.reload();
        const published = other.getByRole('region', { name: /^Next week: / });
        await unfold(published.getByRole('region', { name: 'Robin' }));
        await expect(published.getByRole('listitem')).toHaveCount(8);
        // Whoever looks at the plan comes first.
        await expect(published.getByRole('heading', { level: 3 })).toHaveText([
          'Alex (you)',
          'Everyone else',
        ]);
        await expect(published.getByRole('button')).toHaveCount(0);
        await expect(
          published.getByRole('region', { name: 'Alex (you)' }).getByRole('listitem').first(),
        ).toContainText(/\d+ points?/);
        if (javaScriptEnabled) await expectAccessible(other, 'a member’s plan');
      } finally {
        await theirs.close();
      }
    });
  });
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('tells a head who joined after the draft, and drafts it again for them (ADR-0002 §1, ADR-0006 §2)', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await accounts.draftNextWeek(id);
      // Alex joins after next week's draft was made: it gives them nothing.
      const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
      await accounts.add(alex);
      await accounts.addMember(alex.email, id, 'Alex');
      await signIn(page, account, `/households/${id}`);
      await openPlan(page, id);
      const week = page.getByRole('region', { name: /^Next week: / });
      await expect(week.getByRole('region', { name: 'Alex' })).toContainText('Nothing this week.');
      await expect(
        week.getByText(
          'Alex joined after this draft was made, so it gives them no tasks. Draft it again to share the work with them too.',
        ),
      ).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'joined after the draft');

      await week.getByRole('button', { name: 'Draft it again' }).click();
      await expect(week.getByRole('status')).toHaveText(
        'The draft is made again, with everyone in the household.',
      );
      // Nobody joined since this draft, so it only says what drafting again does (ADR-0006 §2).
      await expect(week.getByText(/joined after this draft/)).toHaveCount(0);
      await expect(
        week.getByText(
          'Drafting it again plans the week anew from the household as it is now. Tasks a head moved stay where they are.',
        ),
      ).toBeVisible();
      if (javaScriptEnabled) {
        await expect(week.getByRole('heading', { level: 2 })).toBeFocused();
        await expectAccessible(page, 'drafted again');
      }
      await unfold(week.getByRole('region', { name: 'Alex' }));
      await expect(
        week.getByRole('region', { name: 'Alex' }).getByRole('listitem'),
      ).not.toHaveCount(0);
    });

    test('a head gives a task in a draft to someone else (ADR-0006 §2)', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
      await accounts.add(alex);
      await accounts.addMember(alex.email, id, 'Alex');
      // With no share, the draft gives Alex nothing; a head still can.
      await accounts.setShare(id, alex.email, 0);
      await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
      await accounts.draftNextWeek(id);
      await signIn(page, account, `/households/${id}`);
      await openPlan(page, id);
      const week = page.getByRole('region', { name: /^Next week: / });
      const robins = week.getByRole('region', { name: 'Robin (you)' }).getByRole('listitem');
      const alexs = week.getByRole('region', { name: 'Alex' }).getByRole('listitem');
      await expect(robins).toHaveCount(1);
      await expect(alexs).toHaveCount(0);

      await toggleChoices(robins);
      await robins.getByText('Move to someone else').click();
      const choice = robins.getByRole('group', { name: 'Who does it?' });
      // Someone else than whoever has it.
      await expect(choice.getByRole('radio', { name: 'Robin (you)' })).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'moving a task');
      await choice.getByRole('radio', { name: 'Alex' }).check();
      await robins.getByRole('button', { name: /^Move: Vacuum, / }).click();

      await expect(week.getByRole('status')).toHaveText('“Vacuum” is moved.');
      await expect(robins).toHaveCount(0);
      await expect(alexs).toHaveCount(1);
      await expect(alexs).toContainText('Vacuum');
      await expect(alexs).toContainText('A head gave it to Alex.');
      await expect(week.getByText(/^This is a draft/)).toBeVisible();
      if (javaScriptEnabled) {
        // Under Alex, with the choice closed again (UI-7).
        await expect(alexs.locator('summary').first()).toBeFocused();
        await expect(alexs.getByRole('group', { name: 'Who does it?' })).toBeHidden();
        await expectAccessible(page, 'moved');
      }
    });

    test('a head takes a task of the draft away from everyone (ADR-0006 §2)', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
      await accounts.add(alex);
      await accounts.addMember(alex.email, id, 'Alex');
      await accounts.setShare(id, alex.email, 0);
      await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
      await accounts.draftNextWeek(id);
      await signIn(page, account, `/households/${id}`);
      await openPlan(page, id);
      const week = page.getByRole('region', { name: /^Next week: / });
      const robins = week.getByRole('region', { name: 'Robin (you)' }).getByRole('listitem');
      await toggleChoices(robins);
      await robins.getByText('Move to someone else').click();
      await robins.getByRole('radio', { name: 'Nobody' }).check();
      await robins.getByRole('button', { name: /^Move: Vacuum, / }).click();

      await expect(week.getByRole('status')).toHaveText('Vacuum isn’t given to anyone now.');
      await expect(robins).toHaveCount(0);
      const nobodys = week.getByRole('region', { name: 'Not given to anyone' });
      await expect(nobodys.getByRole('listitem')).toContainText(
        'A head took it away from everyone.',
      );
      if (javaScriptEnabled) {
        await expect(nobodys.locator('summary').first()).toBeFocused();
        await expectAccessible(page, 'taken away from everyone');
      }

      // Drafting it again leaves it there; a head can give it to someone.
      await week.getByRole('button', { name: 'Draft it again' }).click();
      await expect(week.getByRole('status')).toHaveText(
        'The draft is made again, with everyone in the household.',
      );
      await expect(nobodys.getByRole('listitem')).toHaveCount(1);
      await toggleChoices(nobodys);
      await nobodys.getByText('Move to someone else').click();
      await expect(nobodys.getByRole('radio', { name: 'Nobody' })).toHaveCount(0);
      await nobodys.getByRole('radio', { name: 'Alex' }).check();
      await nobodys.getByRole('button', { name: /^Move: Vacuum, / }).click();
      await expect(week.getByRole('status')).toHaveText('“Vacuum” is moved.');
      await expect(nobodys).toHaveCount(0);
    });

    test('a head is warned that a task is never someone’s, and can move it anyway (ADR-0001 §7)', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
      await accounts.add(alex);
      await accounts.addMember(alex.email, id, 'Alex');
      await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
      await signIn(page, account, `/households/${id}`);
      await neverTheirs(page, id, 'Vacuum', 'Alex');
      await accounts.draftNextWeek(id);
      await page.goto(`/households/${id}/plan`);
      const week = page.getByRole('region', { name: /^Next week: / });
      const robins = week.getByRole('region', { name: 'Robin (you)' }).getByRole('listitem');
      await toggleChoices(robins);
      await robins.getByText('Move to someone else').click();
      await robins.getByRole('radio', { name: 'Alex' }).check();
      await robins.getByRole('button', { name: /^Move: Vacuum, / }).click();

      const warning = page.getByRole('region', { name: 'Check who does it first' });
      await expect(warning).toContainText('Vacuum is set to never go to Alex.');
      await expect(warning).toBeFocused();
      const anyway = robins.getByRole('button', { name: /^Move it to Alex anyway: Vacuum, / });
      await expect(anyway).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'warned about moving a task');
      await anyway.click();
      await expect(week.getByRole('status')).toHaveText('“Vacuum” is moved.');
      const alexs = week.getByRole('region', { name: 'Alex' }).getByRole('listitem');
      await expect(alexs).toContainText('Vacuum');
    });

    test('a task in both weeks’ plans is warned about and moved in the week it was moved in (ADR-0001 §7)', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
      await accounts.add(alex);
      await accounts.addMember(alex.email, id, 'Alex');
      await accounts.addTask(id, { name: 'Windows', duration: 15, frequency: 'biweekly' });
      await signIn(page, account, `/households/${id}`);
      await neverTheirs(page, id, 'Windows', 'Alex');
      await accounts.publishThisWeek(id);
      // Every two weeks from today, so next week's draft carries this week's over.
      await accounts.draftNextWeek(id);
      await page.goto(`/households/${id}/plan`);
      const [thisWeek, nextWeek] = [/^This week: /, /^Next week: /].map((name) =>
        page.getByRole('region', { name }),
      );
      if (!thisWeek || !nextWeek) throw new Error('Not both weeks');
      const robins = nextWeek.getByRole('region', { name: 'Robin (you)' }).getByRole('listitem');
      await toggleChoices(robins);
      await robins.getByText('Move to someone else').click();
      await robins.getByRole('radio', { name: 'Alex' }).check();
      await robins.getByRole('button', { name: /^Move: Windows, / }).click();

      const anyway = { name: /^Move it to Alex anyway: Windows, / };
      await expect(nextWeek.getByRole('button', anyway)).toBeVisible();
      await expect(thisWeek.getByRole('button', anyway)).toHaveCount(0);
      const summary = page.getByRole('region', { name: 'Check who does it first' });
      await summary.getByRole('link', { name: 'Move it to Alex anyway' }).click();
      await expect(nextWeek.getByRole('button', anyway)).toBeFocused();
      await nextWeek.getByRole('button', anyway).click();
      await expect(nextWeek.getByRole('status')).toHaveText('“Windows” is moved.');
      const listed = (week: typeof thisWeek, name: string) =>
        week.getByRole('region', { name }).getByRole('listitem');
      await expect(listed(nextWeek, 'Alex')).toContainText('Windows');
      await expect(listed(thisWeek, 'Robin (you)')).toContainText('Windows');
    });
  });
}

test('shows heads what nobody could take, and why', async ({ page, accounts, account }) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  const today = Temporal.Now.plainDateISO('Europe/Brussels');
  const monday = today.subtract({ days: today.dayOfWeek - 1 }).add({ weeks: 1 });
  const away: [string, string] = [monday.toString(), monday.add({ days: 6 }).toString()];
  await accounts.absent(id, account.email, ...away);
  await accounts.addProfile(id, 'Kim', { away });
  await accounts.draftNextWeek(id);
  await signIn(page, account, `/households/${id}`);
  await openPlan(page, id);
  // Days in the page's language with the account's conventions: Robin's are Belgian (ADR-0008 §6).
  const days = nearDays(
    { first: monday.toString(), last: monday.add({ days: 6 }).toString() },
    'en-BE',
  );
  await expect(page.getByRole('heading', { level: 2, name: `Next week: ${days}` })).toBeVisible();
  const nobody = page.getByRole('region', { name: 'Not given to anyone' });
  await expect(nobody.getByRole('listitem')).toHaveText([
    /^\s*Vacuum\s*Any day next week\s*Move to someone else\s*Who does it\?\s*Robin \(you\)\s*Kim\s*Move\s*Why\s*Nobody can do it then: everyone is away, or not allowed to do it\.\s*$/,
  ]);
  await expect(page.getByRole('region', { name: 'Robin (you)' })).toContainText(
    'Nothing this week.',
  );
  await expectAccessible(page, 'unassigned');
});

test('a task from an earlier week can be done any day of the week it is in (ADR-0004 §4)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  // A monthly task floats: its first time, dated today, goes into the first plan, next week's.
  await accounts.addTask(id, { name: 'Clean the windows', duration: 60, frequency: 'monthly' });
  await accounts.draftNextWeek(id);
  await signIn(page, account, `/households/${id}`);
  await openPlan(page, id);
  const week = page.getByRole('region', { name: /^Next week: / });
  const task = week.getByRole('listitem').filter({ hasText: 'Clean the windows' });
  await expect(task).toContainText('Any day next week');
  await expectAccessible(page, 'any day');
});

test('a task whose time is over keeps its time in sight, at 320 px too (ADR-0049 §8)', async ({
  page,
  context,
  accounts,
  account,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  // The set times end today, so the day has to have some left.
  await accounts.moveToDaytime(id);
  // Someone to divide with, so that the task opens for its reason.
  await accounts.addProfile(id, 'Kim', { share: 0 });
  const window = { from: '00:00', to: '23:59' };
  await accounts.addTask(id, { name: 'Bins', duration: 5, frequency: 'weekly', window });
  await accounts.publishThisWeek(id);
  await accounts.letTimesPass(id, 'Bins');
  await signIn(page, account, `/households/${id}`);
  const stream = page.waitForResponse((response) => response.url().endsWith('/live'));
  await openPlan(page, id);
  await stream;
  const own = page.getByRole('region', { name: 'Robin (you)' });
  const bins = own.getByRole('listitem').filter({ hasText: 'Bins' });
  // On the line in sight, not only in the opened row.
  const time = bins.locator('summary').getByText(/^From .+ until .+/);
  const over = bins.getByText('Its time is over.');
  await expect(time).toBeVisible();
  await expect(over).toBeVisible();
  for (const part of [time, over]) {
    const place = await part.boundingBox();
    expect((place?.x ?? 0) + (place?.width ?? 321)).toBeLessThanOrEqual(320);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await expectAccessible(page, 'a task whose time is over, at 320 px');

  // Marked done elsewhere, it stays as high as it was (UI-12).
  const height = () => bins.evaluate((row) => row.getBoundingClientRect().height);
  const before = await height();
  const elsewhere = await context.newPage();
  await elsewhere.goto(`/households/${id}/plan`);
  const box = elsewhere.getByRole('checkbox', { name: /^Done: Bins, / });
  await box.click();
  await expect(bins).toContainText('Done today');
  await expect(over).toHaveCount(0);
  expect(await height()).toBe(before);

  // Nor does it say so once it is open again with more time, which keeps its room too.
  await accounts.letTimesPass(id, 'Bins', 24 * 60 - 1);
  await box.click();
  await expect(bins).not.toContainText('Done today');
  await expect(time).toBeVisible();
  await expect(bins.locator('[data-text="Its time is over."]')).toBeHidden();
  expect(await height()).toBe(before);
});

test.describe('when each task is for', () => {
  const eachWay = [
    { how: 'with JavaScript', javaScriptEnabled: true },
    { how: 'without JavaScript', javaScriptEnabled: false },
  ];
  for (const { how, javaScriptEnabled } of eachWay) {
    test.describe(how, () => {
      test.use({ javaScriptEnabled });

      test('the reader’s own are in two groups, what is for today first and then what can wait (ADR-0049 §3)', async ({
        page,
        accounts,
        account,
      }) => {
        const id = await accounts.addHousehold(account.email, 'Ash Lane');
        // The set times end today, so the day has to have some left.
        const timeZone = await accounts.moveToDaytime(id);
        await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
        await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
        const window = { from: '00:00', to: '23:59' };
        await accounts.addTask(id, { name: 'Bins', duration: 5, frequency: 'weekly', window });
        await accounts.publishThisWeek(id);
        await accounts.letTimesPass(id, 'Bins');
        await signIn(page, account, `/households/${id}`);
        await openPlan(page, id);
        const week = page.getByRole('region', { name: /^This week: / });
        const tasks = week.getByRole('list', { name: 'Today' }).getByRole('listitem');
        await expect(tasks).toHaveText([/Bins/, /Dishes/, /Vacuum/]);
        const bins = tasks.first();
        await expect(bins).toContainText(/From .+ until .+/);
        await expect(bins).toContainText('Its time is over.');
        await expect(week.getByText('Its time is over.')).toHaveCount(1);
        const isSunday = Temporal.Now.plainDateISO(timeZone).dayOfWeek === 7;
        const [dishes, vacuum] = [tasks.nth(1), tasks.nth(2)];
        // The group says which day it is, and what can wait has its last day. A plan made on Sunday has
        // the dishes once, so for any day that is left.
        if (isSunday) await expect(dishes).toContainText('By the end of today');
        else await expect(dishes).not.toContainText(/day/);
        await expect(vacuum).toContainText(isSunday ? 'By the end of today' : 'By Sunday');
        // One serving of dishes for each day that is left.
        const later = week.getByRole('list', { name: 'Later this week' });
        const left = 7 - Temporal.Now.plainDateISO(timeZone).dayOfWeek;
        await expect(later.getByRole('listitem')).toHaveCount(left);
        if (javaScriptEnabled) await expectAccessible(page, 'when each task is for');

        // It still can be marked done, and then nothing of it is over.
        await bins.getByRole('checkbox', { name: /^Done: Bins, / }).click();
        await expect(bins).toContainText('Done today');
        await expect(week.getByText('Its time is over.')).toHaveCount(0);
      });
    });
  }
});

test('a head publishes only the draft they saw (ADR-0019 §5)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim');
  await accounts.draftNextWeek(id);
  await signIn(page, account, `/households/${id}`);
  await openPlan(page, id);
  const week = page.getByRole('region', { name: /^Next week: / });
  // Drafted again by someone else in the meantime: the version the page holds is behind.
  await week.locator('input[name="version"]').evaluate((input: HTMLInputElement) => {
    input.value = String(Number(input.value) + 1);
  });
  await week.getByRole('button', { name: 'Publish now' }).click();
  const summary = page.getByRole('region', { name: 'Publishing didn’t work' });
  await expect(summary).toBeFocused();
  await expect(summary).toContainText(
    'The draft changed since you opened it. Check it, then publish again.',
  );
  await expect(week.getByText(/^This is a draft/)).toBeVisible();
  await expectAccessible(page, 'publishing refused');
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a draft made again in the meantime is refused once, then publishes (ADR-0019 §5)', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      // A page that follows what others change would show the new draft by itself (ADR-0019 §1).
      await forceFlags(context, baseURL, { ...flags, 'live-updates': false });
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await accounts.draftNextWeek(id);
      await signIn(page, account, `/households/${id}`);
      await openPlan(page, id);
      const elsewhere = await context.newPage();
      await elsewhere.goto(`/households/${id}/plan`);
      const nextWeek = elsewhere.getByRole('region', { name: /^Next week: / });
      await nextWeek.getByRole('button', { name: 'Draft it again' }).click();
      await expect(
        elsewhere.getByText('The draft is made again, with everyone in the household.'),
      ).toBeVisible();

      const week = page.getByRole('region', { name: /^Next week: / });
      const publish = week.getByRole('button', { name: 'Publish now' });
      await publish.click();
      const summary = page.getByRole('region', { name: 'Publishing didn’t work' });
      await expect(summary).toContainText('The draft changed since you opened it.');
      if (javaScriptEnabled) await expect(summary).toBeFocused();
      // The page now holds the draft as it is, so publishing again is enough.
      await publish.click();
      await expect(publish).toHaveCount(0);
      await expect(summary).toHaveCount(0);
      await expect(week.getByText(/^This is a draft/)).toHaveCount(0);
    });
  });
}

test('a household’s plan is not found for anyone outside it', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const other = { email: `${testInfo.testId}-other@example.org`, password: account.password };
  await accounts.add(other);
  const theirs = await accounts.addHousehold(other.email, 'Cedar Row');
  await signIn(page, account, '/');
  expect((await page.goto(`/households/${theirs}/plan`))?.status()).toBe(404);
});
