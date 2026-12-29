import type { Page } from '@playwright/test';
import { weekdayOn } from '../src/lib/intl';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// Steps 3 and 4 of setting up, and adding tasks later: a head says what the home has, which ticks
// the chores that suit it, or lists only those later (ADR-0007 §2); then ticks chores from the
// template catalogue, grouped by the area each joins, and adds them; one counted from when it was
// last done asks when that was (ADR-0004 §8, ADR-0007 §2, §6). A template the household has a copy
// of isn't offered, nor added, again (ADR-0007 §2, clarification). Then step 5: the days of the
// tasks that follow an outside calendar, such as the waste collection's (§2, §6).

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** The catalogue's field of when `task` was last done, named with its task. */
const lastDone = (page: Page, task: string) =>
  page.getByRole('textbox', { name: `When was it last done? ${task}`, exact: true });

/** The checkbox of a question about the home, apart from the tasks' checkboxes. */
const home = (page: Page, name: string) =>
  page
    .getByRole('group', { name: 'What does your home have?' })
    .getByRole('checkbox', { name, exact: true });

/** The checkbox of a task in the catalogue's table, apart from the questions' checkboxes. */
const task = (page: Page, name: string) =>
  page.getByRole('row').getByRole('checkbox', { name, exact: true });

const search = (page: Page) => page.getByRole('searchbox', { name: 'Search the tasks' });

/** Unticks every task, so that a test ticks its own few. */
const untickAll = async (page: Page) => {
  const ticked = page.getByRole('row').getByRole('checkbox', { checked: true });
  for (let left = await ticked.count(); left > 0; left--) await ticked.first().uncheck();
};

/** Today in Brussels, where `addHousehold` makes households. */
const today = () => Temporal.Now.plainDateISO('Europe/Brussels');

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head in setup chooses tasks from the catalogue, then finds them in the task list', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      const step = page.getByRole('region', { name: 'Choose the tasks' });
      await step.getByRole('link', { name: 'Choose tasks from the catalogue' }).click();
      await expect(page).toHaveURL(`/households/${id}/tasks/catalogue`);
      await expect(page).toHaveTitle('Choose tasks · Ash Lane · Householdr');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'Choose tasks from the catalogue',
      );

      // By area, in the catalogue's order, after the questions about the home.
      await expect(page.getByRole('main').getByRole('group')).toHaveText([
        /^\s*What does your home have\?/,
      ]);
      const table = page.getByRole('table', { name: 'Tasks to add' });
      await expect(table.getByRole('columnheader')).toHaveText([
        'Add',
        'Task',
        'How often',
        'How long',
      ]);
      const kitchen = table.getByRole('rowgroup', { name: 'Kitchen' });
      await expect(table.getByRole('rowgroup')).toHaveText([
        /^\s*Add/,
        /^\s*Kitchen/,
        /^\s*Bathroom/,
        /^\s*Living spaces/,
        /^\s*Bedrooms/,
        /^\s*Laundry/,
        /^\s*Waste and recycling/,
        /^\s*Outdoor/,
        /^\s*Pets/,
        /^\s*Errands and admin/,
      ]);
      // Nothing answered: no to everything, and the chores of every home ticked.
      for (const name of ['A garden', 'Pets', 'A car', 'Children', 'A dishwasher']) {
        await expect(home(page, name)).not.toBeChecked();
      }
      await expect(page.getByRole('checkbox', { name: 'Cook dinner' })).toBeChecked();
      await expect(page.getByRole('checkbox', { name: 'Mow the lawn' })).not.toBeChecked();
      const cook = kitchen.getByRole('row').nth(1);
      await expect(cook.getByRole('rowheader')).toHaveText(/^\s*Cook dinner\s*\S.+$/);
      await expect(cook.getByRole('cell').nth(1)).toHaveText(/Every day\s*$/);
      await expect(cook.getByRole('cell').nth(2)).toHaveText(/45 minutes\s*$/);
      // One hint for every such field, seen once and read out with each (ADR-0004 §8).
      const hint =
        'For a task that asks when it was last done, leave the day empty if you don’t know: its first times are then spread out.';
      await expect(page.getByText(hint)).toHaveCount(1);
      const oven = lastDone(page, 'Clean the oven');
      await expect(oven).toHaveAccessibleDescription(hint);
      await expect(lastDone(page, 'Dust')).toHaveAccessibleDescription(hint);
      await expect(oven).toHaveAttribute('max', today().toString());
      if (javaScriptEnabled) await expectAccessible(page, 'catalogue');

      await untickAll(page);
      await page.getByRole('checkbox', { name: 'Cook dinner' }).check();
      await page.getByRole('checkbox', { name: 'Clean the oven' }).check();
      await oven.fill(today().subtract({ months: 2 }).toString());
      // Nobody knows when the dusting was last done.
      await page.getByRole('checkbox', { name: 'Dust' }).check();
      await page.getByRole('button', { name: 'Add the tasks' }).click();

      await expect(page).toHaveURL(`/households/${id}/tasks?added=3`);
      await expect(page.getByRole('status')).toHaveText('3 tasks are added from the catalogue.');
      await expect(page.getByRole('rowgroup', { name: 'Kitchen' })).toContainText('Cook dinner');
      await expect(page.getByRole('rowgroup', { name: 'Kitchen' })).toContainText('Clean the oven');
      await expect(page.getByRole('rowgroup', { name: 'Living spaces' })).toContainText('Dust');

      // Back in the catalogue, from the task list, they aren't offered again.
      await page.getByText('Add', { exact: true }).click();
      await page.getByRole('link', { name: 'From the catalogue' }).click();
      await expect(page).toHaveURL(`/households/${id}/tasks/catalogue`);
      await expect(page.getByText('Tasks already added from the catalogue')).toBeVisible();
      await expect(page.getByRole('checkbox', { name: 'Set and clear the table' })).toBeVisible();
      for (const name of ['Cook dinner', 'Clean the oven', 'Dust']) {
        await expect(page.getByRole('checkbox', { name, exact: true })).toHaveCount(0);
      }
    });

    test('what the home has ticks the tasks that suit it, and later lists only those (ADR-0007 §2)', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/catalogue`);
      /** Sends the answers, which loads the page anew, and waits until its scripts run. */
      const showTasks = async () => {
        await page.getByRole('button', { name: 'Show the tasks' }).click();
        await page.waitForURL(/#choices$/);
        if (javaScriptEnabled) {
          await expect(page.locator('html')).toHaveAttribute('data-hydrated');
        }
      };
      await expect(task(page, 'Do the washing-up')).toBeChecked();

      await task(page, 'Cook dinner').uncheck();
      await home(page, 'A garden').check();
      await home(page, 'A dishwasher').check();
      await showTasks();
      // The answers are in the address only, which leads to the tasks.
      await expect(page).toHaveURL(
        `/households/${id}/tasks/catalogue?home=&home=garden&home=dishwasher#choices`,
      );
      await expect(page.getByRole('heading', { name: 'Tasks to add' })).toBeFocused();
      await expect(home(page, 'A garden')).toBeChecked();
      await expect(home(page, 'Pets')).not.toBeChecked();
      await expect(task(page, 'Mow the lawn')).toBeChecked();
      await expect(task(page, 'Empty the dishwasher')).toBeChecked();
      await expect(task(page, 'Do the washing-up')).not.toBeChecked();
      // Each answer preselects from scratch, with scripts as without.
      await expect(task(page, 'Cook dinner')).toBeChecked();
      // Not for this home, but still there to tick.
      await expect(task(page, 'Feed the pets')).not.toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'answered');

      // Refused, the form keeps the answers and what was ticked.
      await untickAll(page);
      await page.getByRole('button', { name: 'Add the tasks' }).click();
      await expect(
        page.getByRole('region', { name: 'Adding the tasks didn’t work' }),
      ).toBeFocused();
      await expect(home(page, 'A garden')).toBeChecked();
      await expect(task(page, 'Mow the lawn')).not.toBeChecked();
      await task(page, 'Mow the lawn').check();
      await page.getByRole('button', { name: 'Add the tasks' }).click();
      await expect(page.getByRole('status')).toHaveText('1 task is added from the catalogue.');

      // Asked again when adding tasks later: everything is listed until answered, none ticked.
      await page.getByText('Add', { exact: true }).click();
      await page.getByRole('link', { name: 'From the catalogue' }).click();
      await expect(home(page, 'A garden')).not.toBeChecked();
      await expect(task(page, 'Cook dinner')).not.toBeChecked();
      await expect(task(page, 'Weed the garden')).not.toBeChecked();
      await expect(task(page, 'Feed the pets')).not.toBeChecked();
      // Refused before any answer, it still lists everything.
      await page.getByRole('button', { name: 'Add the tasks' }).click();
      await expect(
        page.getByRole('region', { name: 'Adding the tasks didn’t work' }),
      ).toBeFocused();
      await expect(task(page, 'Feed the pets')).not.toBeChecked();
      await home(page, 'A garden').check();
      await showTasks();
      await expect(task(page, 'Weed the garden')).not.toBeChecked();
      await expect(task(page, 'Feed the pets')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'adding later');
    });

    test('a head finds tasks by name, description or area, and nothing ticked is lost', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/catalogue?home=`);
      const found = page.getByRole('status');
      /** Types it, and without scripts sends it too. */
      const find = async (words: string) => {
        await search(page).fill(words);
        if (!javaScriptEnabled) await page.getByRole('button', { name: 'Search' }).click();
      };
      await expect(found).toHaveText(/^\d+ tasks to choose from\.$/);
      await untickAll(page);
      await task(page, 'Cook dinner').check();
      await task(page, 'Dust').check();
      const day = today().subtract({ months: 1 }).toString();
      await lastDone(page, 'Dust').fill(day);

      // Whatever the capitals and accents.
      await find('ÓVEN');
      await expect(found).toHaveText(/^\d+ of the \d+ tasks match “ÓVEN”\.$|^1 of the \d+ tasks/);
      await expect(task(page, 'Clean the oven')).toBeVisible();
      await expect(task(page, 'Cook dinner')).toHaveCount(0);
      await expect(page.getByRole('rowgroup', { name: 'Bedrooms' })).toHaveCount(0);
      await expect(
        page.getByText('2 ticked tasks aren’t shown now. They’re added too.'),
      ).toBeVisible();
      await task(page, 'Clean the oven').check();
      if (javaScriptEnabled) {
        await expect(page.getByText('3 tasks are ticked.')).toBeVisible();
        await expectAccessible(page, 'searched');
      }

      // By area, too.
      await find('bathroom');
      await expect(task(page, 'Clean the toilets')).toBeVisible();
      await expect(task(page, 'Clean the oven')).toHaveCount(0);

      // Nothing: what is left is a task of their own.
      await find('trombone');
      await expect(found).toHaveText('No task in this list matches “trombone”.');
      await expect(page.getByText('Add the tasks you ticked first')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Make a task of your own' })).toHaveAttribute(
        'href',
        `/households/${id}/tasks/new`,
      );
      if (javaScriptEnabled) await expectAccessible(page, 'nothing found');
      // Enter searches; it never adds what is ticked.
      await search(page).press('Enter');
      await expect(found).toHaveText('No task in this list matches “trombone”.');
      if (javaScriptEnabled) await expect(found).toBeFocused();
      await expect(page).toHaveURL(/\/tasks\/catalogue\?/);

      // Nothing ticked or typed is gone.
      await find('');
      await expect(task(page, 'Cook dinner')).toBeChecked();
      await expect(lastDone(page, 'Dust')).toHaveValue(day);
      // Added from a search that hides them.
      await find('trombone');
      await page.getByRole('button', { name: 'Add the tasks' }).click();
      await expect(page).toHaveURL(`/households/${id}/tasks?added=3`);
      await expect(page.getByRole('status')).toHaveText('3 tasks are added from the catalogue.');
    });

    test('Enter in a day searches for nothing nobody asked for, and keeps the day', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/catalogue?home=`);
      const day = today().subtract({ months: 1 }).toString();
      await lastDone(page, 'Dust').fill(day);
      await lastDone(page, 'Dust').press('Enter');
      // Without scripts the page comes back; either way nothing is added.
      await expect(lastDone(page, 'Dust')).toHaveValue(day);
      await expect(page).toHaveURL(/\/tasks\/catalogue\?/);
      if (javaScriptEnabled) await expect(lastDone(page, 'Dust')).toBeFocused();
    });

    test('what won’t do is there to see, also when the search hid it (UI-10)', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/catalogue`);
      await task(page, 'Clean the oven').check();
      await lastDone(page, 'Clean the oven').fill(today().add({ days: 1 }).toString());
      await search(page).fill('toilets');
      await page.getByRole('button', { name: 'Search' }).click();
      await expect(lastDone(page, 'Clean the oven')).toHaveCount(0);
      await page.getByRole('button', { name: 'Add the tasks' }).click();
      if (!javaScriptEnabled) {
        const late = page.getByRole('region', { name: 'Adding the tasks didn’t work' });
        await expect(late.getByRole('link')).toHaveText(
          'Clean the oven: that day hasn’t come yet.',
        );
        await expect(lastDone(page, 'Clean the oven')).toBeVisible();
        return;
      }
      // The browser sends nothing, and leads to the day.
      await expect(lastDone(page, 'Clean the oven')).toBeFocused();
      await expect(search(page)).toHaveValue('');

      // Nor does it send a day typed halfway.
      await lastDone(page, 'Clean the oven').fill('');
      await lastDone(page, 'Clean the oven').press('1');
      await search(page).fill('toilets');
      await expect(lastDone(page, 'Clean the oven')).toHaveCount(0);
      await page.getByRole('button', { name: 'Add the tasks' }).click();
      await expect(lastDone(page, 'Clean the oven')).toBeFocused();
      await expect(page).toHaveURL(`/households/${id}/tasks/catalogue`);
    });

    test('a head adds every task preselected, and none is left that suits the same answers', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/catalogue`);
      await page.getByRole('button', { name: 'Add the tasks' }).click();
      await expect(page.getByRole('status')).toHaveText(
        /^\d+ tasks are added from the catalogue\.$/,
      );
      const none = page.getByText('No other task in the catalogue suits these answers.');
      // Not said before there are answers: what the home might have is still listed.
      await page.goto(`/households/${id}/tasks/catalogue`);
      await expect(page.getByRole('checkbox', { name: 'Mow the lawn' })).toBeVisible();
      await expect(none).toHaveCount(0);
      await page.getByRole('button', { name: 'Show the tasks' }).click();
      await expect(none).toBeVisible();
      await expect(page.getByRole('button', { name: 'Add the tasks' })).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'none left for the home');
    });

    test('a head in setup sets the days of a task that follows an outside calendar (ADR-0007 §2)', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/catalogue`);
      await untickAll(page);
      await page.getByRole('checkbox', { name: 'Put out the general waste' }).check();
      await page.getByRole('checkbox', { name: 'Put out the recycling' }).check();
      await page.getByRole('button', { name: 'Add the tasks' }).click();

      // Step 5, with each task on its simple frequency until its days are set.
      await expect(page).toHaveURL(`/households/${id}/tasks/calendar?added=2`);
      await expect(page).toHaveTitle('Collection days · Ash Lane · Householdr');
      await expect(page.getByRole('status')).toHaveText('2 tasks are added from the catalogue.');
      const bins = page.getByRole('list', { name: 'Set the collection days' });
      const recycling = bins.getByRole('listitem').filter({ hasText: 'Put out the recycling' });
      await expect(bins.getByRole('listitem')).toHaveCount(2);
      // On the day of today, until its days are set, which is plain to see.
      const weekday = weekdayOn(today().toString(), 'en-BE');
      await expect(recycling).toContainText(
        new RegExp(`How often\\s*Every two weeks on ${weekday}`),
      );
      await expect(recycling).toContainText('First time');
      await expect(recycling.locator('time')).toHaveAttribute('datetime', today().toString());
      if (javaScriptEnabled) await expectAccessible(page, 'collection days');

      await page.getByRole('link', { name: 'Set the days Put out the recycling' }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'Put out the recycling: which days is it collected?',
      );
      // As it is now, with the first date it has, above the form.
      const now = page.getByRole('region', { name: 'The task now' });
      await expect(now).toContainText(/How often\s*Every two weeks/);
      await expect(now.locator('time')).toHaveAttribute('datetime', today().toString());
      await expect(
        page.getByText(
          'Set times, around each of these days: From the day before at 18:00 to the day itself at 07:00',
        ),
      ).toBeVisible();
      const first = page.getByRole('group', { name: 'Rule 1' });
      await expect(first.getByLabel('Every how many weeks or months')).toHaveValue('2');

      // Which weeks is the calendar's to say, so the first date isn't filled in (ADR-0004 §3).
      const firstDate = first.getByLabel('First date');
      await expect(firstDate).toHaveValue('');
      await expect(page.getByText('As the first date, give the next collection.')).toBeVisible();
      const next = today().add({ days: 5 }).toString();
      await firstDate.fill(next);

      // Without a day, it is refused, and what was filled in stays.
      await page.getByRole('button', { name: 'Save the days' }).click();
      const summary = page.getByRole('region', { name: 'Saving the days didn’t work' });
      await expect(summary).toBeFocused();
      await expect(first.getByLabel('Every how many weeks or months')).toHaveValue('2');
      await expect(firstDate).toHaveValue(next);
      if (javaScriptEnabled) await expectAccessible(page, 'no collection day');

      await first
        .getByLabel('Repeats')
        .selectOption({ label: 'Every few months, on a weekday of the month' });
      await first.getByLabel('Every how many weeks or months').fill('1');
      await first.getByRole('checkbox', { name: '2nd' }).check();
      await first.getByRole('checkbox', { name: '4th' }).check();
      await first.getByLabel('Weekday').selectOption({ label: 'Tuesday' });
      // A collection moved by a holiday.
      await page.getByRole('button', { name: 'Add an extra date' }).click();
      const extra = page.getByLabel('Extra date 1');
      if (javaScriptEnabled) await expect(extra).toBeFocused();
      await extra.fill(today().add({ days: 40 }).toString());
      await expect(first.getByRole('checkbox', { name: '4th' })).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'days chosen');
      await page.getByRole('button', { name: 'Save the days' }).click();

      await expect(page).toHaveURL(new RegExp(`/households/${id}/tasks/calendar\\?saved=`));
      await expect(page.getByRole('status')).toHaveText(
        'The days of “Put out the recycling” are saved.',
      );
      await expect(recycling).toContainText(
        /How often\s*Every 2nd and 4th Tuesday of the month; also on \d/,
      );
      await expect(recycling).toContainText('From the day before at 18:00');
      await expect(recycling).not.toContainText('First time');

      // The other can be skipped: it stays on its simple frequency (ADR-0007 §2).
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await expect(page).toHaveURL(`/households/${id}/shares`);
      await page.goto(`/households/${id}/tasks`);
      const waste = page.getByRole('rowgroup', { name: 'Waste and recycling' });
      await expect(waste).toContainText(
        new RegExp(`Put out the general waste\\s*Every week on ${weekday}`),
      );
      await expect(waste).toContainText('Every 2nd and 4th Tuesday of the month');
    });

    test('a head is told what won’t do, and nothing ticked or typed is lost (UI-10)', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/catalogue`);

      await untickAll(page);
      // A day typed next to a task not ticked stays too.
      const fridge = lastDone(page, 'Clean out the fridge');
      const typed = today().subtract({ weeks: 3 }).toString();
      await fridge.fill(typed);
      await page.getByRole('button', { name: 'Add the tasks' }).click();
      const summary = page.getByRole('region', { name: 'Adding the tasks didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveText('Tick at least one task.');
      // Next to the choices too, describing the first, which the summary links to.
      const cook = page.getByRole('checkbox', { name: 'Cook dinner' });
      await expect(page.getByText('Tick at least one task.', { exact: true })).toHaveCount(2);
      await expect(cook).toHaveAccessibleDescription(/^Tick at least one task\. /);
      await expect(fridge).toHaveValue(typed);
      if (javaScriptEnabled) await expectAccessible(page, 'nothing ticked');
      // It leads to the first task to tick.
      await expect(summary.getByRole('link')).toHaveAttribute('href', '#template-cook-dinner');

      // The browser offers no day after today, and won't send one.
      const oven = lastDone(page, 'Clean the oven');
      await page.getByRole('checkbox', { name: 'Clean the oven' }).check();
      const tomorrow = today().add({ days: 1 }).toString();
      await oven.fill(tomorrow);
      expect(await oven.evaluate((field: HTMLInputElement) => field.validity.rangeOverflow)).toBe(
        true,
      );

      // Sent all the same, the day is refused next to its field and in the summary, and kept.
      await oven.evaluate((field) => {
        field.removeAttribute('max');
      });
      await page.getByRole('button', { name: 'Add the tasks' }).click();
      const late = page.getByRole('region', { name: 'Adding the tasks didn’t work' });
      await expect(late).toBeFocused();
      await expect(late.getByRole('link')).toHaveText('Clean the oven: that day hasn’t come yet.');
      await expect(late.getByRole('link')).toHaveAttribute('href', '#lastDone-clean-oven');
      await expect(oven).toHaveAttribute('aria-invalid', 'true');
      await expect(oven).toHaveAccessibleDescription(/That day hasn’t come yet\.$/);
      await expect(oven).toHaveValue(tomorrow);
      await expect(page.getByRole('checkbox', { name: 'Clean the oven' })).toBeChecked();
      await expect(fridge).toHaveValue(typed);
      if (javaScriptEnabled) await expectAccessible(page, 'a day after today');
    });

    test('the same choice sent from two devices adds it once, and the second is told (TEST-10)', async ({
      page,
      browser,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      const laptop = await deviceOf(browser, 'laptop', flags, { javaScriptEnabled });
      const other = await laptop.newPage();
      await signIn(other, account, `/households/${id}`);

      for (const device of [page, other]) {
        await device.goto(`/households/${id}/tasks/catalogue?home=`);
        await untickAll(device);
        await device.getByRole('checkbox', { name: 'Clean the shower, bath and sink' }).check();
      }
      // For a garden this home doesn't have, as answered: ticked, it is still listed once the
      // answers only filter.
      await other.getByRole('checkbox', { name: 'Mow the lawn' }).check();
      await page.getByRole('button', { name: 'Add the tasks' }).click();
      await expect(page.getByRole('status')).toHaveText('1 task is added from the catalogue.');

      await other.getByRole('button', { name: 'Add the tasks' }).click();
      const summary = other.getByRole('region', { name: 'Adding the tasks didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary).toContainText(
        'Nothing was added: Clean the shower, bath and sink is among your tasks already. The other task you ticked is still ticked: you can add it now.',
      );
      // The list shows what the household can still add, with the rest still ticked.
      await expect(
        other.getByRole('checkbox', { name: 'Clean the shower, bath and sink' }),
      ).toHaveCount(0);
      await expect(other.getByRole('checkbox', { name: 'Mow the lawn' })).toBeChecked();
      await expect(other.getByRole('checkbox', { name: 'Weed the garden' })).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(other, 'already added');
      // The summary leads to the task list, where the shower is (CODE-13).
      await expect(summary.getByRole('link', { name: 'Back to the tasks' })).toHaveAttribute(
        'href',
        `/households/${id}/tasks`,
      );
      await other.getByRole('button', { name: 'Add the tasks' }).click();
      await expect(other.getByRole('status')).toHaveText('1 task is added from the catalogue.');

      await page.goto(`/households/${id}/tasks`);
      await expect(page.getByRole('rowgroup', { name: 'Bathroom' }).getByRole('link')).toHaveCount(
        1,
      );
      await expect(page.getByRole('rowgroup', { name: 'Outdoor' })).toContainText('Mow the lawn');
      await laptop.close();
    });
  });
}

test('the catalogue is a table on a phone too, with its rows below each other (UI-16)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/households/${id}/tasks/catalogue`);
  const row = page
    .getByRole('row')
    .filter({ has: page.getByRole('checkbox', { name: 'Cook dinner' }) });
  const often = row.getByRole('cell').nth(1);
  const long = row.getByRole('cell').nth(2);
  // Seen with each value, but not read out a second time: the column's heading is still there.
  await expect(often).toContainText('How often');
  await expect(page.getByRole('columnheader', { name: 'How often' })).toHaveCount(1);
  const [name, first, second] = await Promise.all(
    [row.getByRole('rowheader'), often, long].map((part) => part.boundingBox()),
  );
  expect(first?.y).toBeGreaterThanOrEqual((name?.y ?? 0) + (name?.height ?? 0));
  expect(second?.y).toBeGreaterThanOrEqual((first?.y ?? 0) + (first?.height ?? 0));
  await expectAccessible(page, 'catalogue at 320 px');
});

test('a head without two factors isn’t offered the catalogue, nor let in', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  // Without two factors, a head has no head powers (ADR-0010 §3).
  await signIn(page, account, `/households/${id}`);
  await expect(page.getByRole('region', { name: 'Choose the tasks' })).toHaveCount(0);
  await page.goto(`/households/${id}/tasks`);
  await expect(page.getByRole('link', { name: 'Add a one-off task' })).toBeVisible();
  await expect(page.locator('a[href$="/catalogue"]')).toHaveCount(0);
  const response = await page.goto(`/households/${id}/tasks/catalogue`);
  expect(response?.status()).toBe(403);
});
