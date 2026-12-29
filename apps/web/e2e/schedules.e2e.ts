import type { Page } from '@playwright/test';
import { expect, expectAccessible, forceFlags, signIn, test, openSetting } from './fixtures';

// Heads put a task on an advanced schedule of rules and dates, which the list says in words
// (ADR-0004 §3, clarifications).

/** The page that adds a task (ADR-0049 §1). */
const adding = (page: Page) => page.getByRole('main');

/** The task `name` in the list. */
const row = (page: Page, name: string) =>
  page
    .getByRole('table', { name: 'Tasks' })
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name, exact: true }) });

/** Whether a rule keeps to part of the year. */
const partlyOn = (page: Page) => page.getByRole('checkbox', { name: 'Only part of the year' });

/** A day `days` from now, as `YYYY-MM-DD`. */
const fromNow = (days: number) =>
  new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-10)', () => {
    test.use({ javaScriptEnabled });

    test('a head builds a schedule of rules and dates, which the list says in words', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/new`);
      const form = adding(page);
      const rules = form.getByRole('group', { name: 'Rules' });
      if (javaScriptEnabled) await expect(rules).toBeHidden();
      await form.getByLabel('What needs doing').fill('Take the recycling out');
      await form.getByLabel('How long it takes, in minutes').fill('10');
      await form.getByLabel('How often').selectOption({ label: 'Advanced schedule' });
      await expect(rules).toBeVisible();

      const first = rules.getByRole('group', { name: 'Rule 1' });
      await first
        .getByLabel('Repeats')
        .selectOption({ label: 'Every few months, on a weekday of the month' });
      await first.getByRole('checkbox', { name: '2nd' }).check();
      await first.getByRole('checkbox', { name: '4th' }).check();
      await first.getByLabel('Weekday').selectOption({ label: 'Tuesday' });
      if (javaScriptEnabled) {
        await expect(first.getByRole('group', { name: 'On', exact: true })).toBeHidden();
        await expect(
          form.getByText('In words: Every 2nd and 4th Tuesday of the month'),
        ).toBeVisible();
      }

      // A rule more, without saving, keeping what was typed; with scripts, the focus moves to it.
      await rules.getByRole('button', { name: 'Add a rule' }).click();
      const second = rules.getByRole('group', { name: 'Rule 2' });
      await expect(second).toBeVisible();
      if (javaScriptEnabled) await expect(second.getByLabel('Repeats')).toBeFocused();
      await expect(form.getByLabel('What needs doing')).toHaveValue('Take the recycling out');
      await expect(first.getByRole('checkbox', { name: '4th' })).toBeChecked();
      await second.getByRole('checkbox', { name: 'Wednesday' }).check();

      const leftOut = form.getByRole('group', { name: 'Dates to leave out' });
      await leftOut.getByRole('button', { name: 'Add a date to leave out' }).click();
      await leftOut.getByLabel('Date to leave out 1').fill(fromNow(30));
      if (javaScriptEnabled) await expectAccessible(page, 'advanced schedule');

      // Enter saves, rather than pressing one of the editor's buttons.
      await form.getByLabel('What needs doing').press('Enter');
      await expect(form.getByRole('status')).toHaveText('Take the recycling out is added.');
      await page.goto(`/households/${id}/tasks`);
      const listed = row(page, 'Take the recycling out');
      await expect(listed).toContainText(
        /Every 2nd and 4th Tuesday of the month and every Wednesday; not on \d/,
      );

      // Its page shows the schedule's fields, and a rule removed is gone once saved.
      await page.getByRole('link', { name: 'Take the recycling out' }).click();
      await expect(page.getByLabel('How often')).toHaveValue('advanced');
      // The advanced editor starts on set times, the day itself from 08:00 to 20:00 (ADR-0004 §4).
      if (javaScriptEnabled) {
        await openSetting(page, 'When it’s done');
        const times = page.getByRole('group', { name: 'Set times' });
        await expect(times.getByLabel('Starts on')).toHaveValue('0');
        await expect(times.getByLabel('From')).toHaveValue('08:00');
        await expect(times.getByLabel('Ends on')).toHaveValue('0');
        await expect(times.getByLabel('Until')).toHaveValue('20:00');
      }
      await page.getByRole('button', { name: 'Remove rule 2' }).click();
      await expect(page.getByRole('group', { name: 'Rule 2' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Save the task' }).click();
      await expect(page.getByRole('status')).toHaveText('The task is saved.');
      await page.goto(`/households/${id}/tasks`);
      await expect(listed).toContainText(/Every 2nd and 4th Tuesday of the month; not on \d/);
    });

    test('a head gives a task the same dates as another, and later dates of its own (ADR-0004 §1)', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/new`);
      const form = adding(page);
      // Nothing to share dates with yet.
      await expect(
        form.getByLabel('How often').getByRole('option', { name: 'Same dates as another task' }),
      ).toHaveCount(0);
      await form.getByLabel('What needs doing').fill('Put the bins out');
      await form.getByLabel('How long it takes, in minutes').fill('5');
      await page.getByRole('button', { name: 'Add task' }).click();
      await expect(form.getByRole('status')).toHaveText('Put the bins out is added.');

      await form.getByLabel('What needs doing').fill('Bring the bins in');
      await form.getByLabel('How long it takes, in minutes').fill('5');
      await form.getByLabel('How often').selectOption({ label: 'Same dates as another task' });
      await form.getByLabel('Same dates as').selectOption({ label: 'Put the bins out' });
      if (javaScriptEnabled) {
        await expect(form.getByLabel('First time')).toBeHidden();
        await expectAccessible(page, 'same dates as another task');
      }
      await page.getByRole('button', { name: 'Add task' }).click();
      await expect(form.getByRole('status')).toHaveText('Bring the bins in is added.');
      await page.goto(`/households/${id}/tasks`);
      await page.getByRole('link', { name: 'Put the bins out' }).click();
      await expect(
        page.getByText('Same dates as Bring the bins in. New dates change theirs too.'),
      ).toBeVisible();

      // New dates for it alone leave the other's as they are.
      await page.goto(`/households/${id}/tasks`);
      await page.getByRole('link', { name: 'Bring the bins in' }).click();
      await expect(
        page.getByText('Same dates as Put the bins out. New dates change theirs too.'),
      ).toBeVisible();
      await page.getByLabel('How often').selectOption({ label: 'Every two weeks' });
      await page
        .getByRole('checkbox', {
          name: 'Give it dates of its own instead, leaving theirs as they are',
        })
        .check();
      await page.getByRole('button', { name: 'Save the task' }).click();
      await expect(page.getByRole('status')).toHaveText('The task is saved.');
      await page.goto(`/households/${id}/tasks`);
      await expect(row(page, 'Put the bins out')).toContainText('Every week');
      await expect(row(page, 'Bring the bins in')).toContainText('Every two weeks');
      await page.getByRole('link', { name: 'Put the bins out' }).click();
      await expect(page.getByLabel('What needs doing')).toHaveValue('Put the bins out');
      await expect(
        page.getByText('Same dates as Bring the bins in. New dates change theirs too.'),
      ).toHaveCount(0);
    });
  });
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'seasons' : 'seasons without JavaScript (CODE-10)', () => {
    test.use({ javaScriptEnabled });

    test('a head keeps a rule to part of the year, which the list says in words (ADR-0004 §2)', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/new`);
      const form = adding(page);
      await form.getByLabel('What needs doing').fill('Take the recycling out');
      await form.getByLabel('How long it takes, in minutes').fill('10');
      await form.getByLabel('How often').selectOption({ label: 'Advanced schedule' });
      const rule = form.getByRole('group', { name: 'Rule 1' });
      await rule.getByRole('checkbox', { name: 'Tuesday' }).check();
      if (javaScriptEnabled) await expect(rule.getByLabel('From month')).toHaveCount(0);
      const partly = rule.getByRole('checkbox', { name: 'Only part of the year' });
      await partly.focus();
      await page.keyboard.press('Space');
      if (javaScriptEnabled) {
        // The words keep the rule at once, with the part of the year the fields start with.
        await expect(form.getByText(/In words: Every Tuesday (in|from) [A-Z]/)).toBeVisible();
      }
      await rule.getByLabel('From month').selectOption({ label: 'September' });
      await rule.getByLabel('Until month').selectOption({ label: 'June' });
      if (javaScriptEnabled) {
        await expect(
          form.getByText('In words: Every Tuesday from September to June'),
        ).toBeVisible();
        await expectAccessible(page, 'part of the year');
        await page.setViewportSize({ width: 320, height: 800 });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '200%';
        });
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
          .toBe(320);
      }
      await form.getByLabel('What needs doing').press('Enter');
      await expect(form.getByRole('status')).toHaveText('Take the recycling out is added.');
      await page.goto(`/households/${id}/tasks`);
      const listed = row(page, 'Take the recycling out');
      await expect(listed).toContainText('Every Tuesday from September to June');

      // Its page shows the part of the year, which goes once unticked.
      await page.getByRole('link', { name: 'Take the recycling out' }).click();
      await expect(partlyOn(page)).toBeChecked();
      await expect(page.getByLabel('From month')).toHaveValue('9');
      await expect(page.getByLabel('Until day')).toHaveValue('30');
      await partlyOn(page).uncheck();
      await page.getByRole('button', { name: 'Save the task' }).click();
      await expect(page.getByRole('status')).toHaveText('The task is saved.');
      await page.goto(`/households/${id}/tasks`);
      await expect(listed).toContainText(/Every Tuesday\s*·/);
    });
  });
}

test('a button longer than a screen of 320 px with text at 200% wraps its text (UI-16)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`/households/${id}/tasks/new`);
  const form = adding(page);
  await form.getByLabel('How often').selectOption({ label: 'Advanced schedule' });
  await form.getByRole('button', { name: 'Add a date to leave out' }).click();
  const remove = form.getByRole('button', { name: 'Remove date to leave out 1' });
  await expect(remove).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
    // The button moves to its new size over a moment.
    for (const animation of document.getAnimations()) animation.finish();
  });
  // Within the page's margins, 32 px on each side.
  const box = await remove.boundingBox();
  expect(box?.x).toBeGreaterThanOrEqual(32);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(288);
  // Nor does a word longer than the button, as some are in Dutch, stick out of it.
  const sizes = await remove.evaluate((button) => {
    button.textContent = 'Aansprakelijkheidsverzekering';
    return { text: button.scrollWidth, button: button.clientWidth };
  });
  expect(sizes.text).toBeLessThanOrEqual(sizes.button);
});

test('names the rules when none is complete, and leads to them', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks/new`);
  const form = adding(page);
  await form.getByLabel('What needs doing').fill('Take the recycling out');
  await form.getByLabel('How long it takes, in minutes').fill('10');
  await form.getByLabel('How often').selectOption({ label: 'Advanced schedule' });
  // A rule every week, on no day.
  await page.getByRole('button', { name: 'Add task' }).click();
  const summary = page.getByRole('region', { name: 'Adding the task didn’t work' });
  await expect(summary).toBeFocused();
  await summary.getByRole('link', { name: /Give up to 5 rules/ }).click();
  await expect(form.getByRole('group', { name: 'Rule 1' }).getByLabel('Repeats')).toBeFocused();
  await expectAccessible(page, 'advanced schedule refused');
});

test('the schedule’s fields fit a screen of 320 px with text at 200% (UI-16)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`/households/${id}/tasks/new`);
  const form = adding(page);
  await form.getByLabel('How often').selectOption({ label: 'Advanced schedule' });
  // The date field with the least room: in a rule's box, in the page's margins.
  const first = form.getByRole('group', { name: 'Rule 1' }).getByLabel('First date');
  await expect(first).toBeVisible();
  const oneLine = (await first.boundingBox())?.height ?? 0;
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth), {
      message: 'The page doesn’t scroll sideways',
    })
    .toBe(320);
  // Its day wraps onto a second line rather than being cut off, which the width alone wouldn't show.
  // That relies on today's layout, where the day doesn't fit on one line: with more room for it, one
  // line is right too.
  await expect.poll(async () => (await first.boundingBox())?.height).toBeGreaterThan(2 * oneLine);
  await expectAccessible(page, 'text at 200%');
});

test('the task to share dates with starts on the first, also once one was added (ADR-0004 §1)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks/new`);
  const form = adding(page);
  const often = form.getByLabel('How often');
  const chosen = form.getByLabel('Same dates as').locator('option:checked');
  const add = async (name: string) => {
    await form.getByLabel('What needs doing').fill(name);
    await form.getByLabel('How long it takes, in minutes').fill('5');
    await page.getByRole('button', { name: 'Add task' }).click();
    await expect(form.getByRole('status')).toHaveText(`${name} is added.`);
  };
  await add('Put the bins out');
  await often.selectOption({ label: 'Same dates as another task' });
  await expect(chosen).toHaveText('Put the bins out');
  await add('Bring the bins in');
  await often.selectOption({ label: 'Same dates as another task' });
  await expect(chosen).toHaveText('Bring the bins in');

  // And on a page that was just loaded.
  await page.reload();
  await often.selectOption({ label: 'Same dates as another task' });
  await expect(chosen).toHaveText('Bring the bins in');
});
