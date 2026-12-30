import type { Page } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  signIn,
  test,
  openSetting,
} from './fixtures';

// A household's tasks: every member sees them, and heads add custom tasks on a simple frequency
// (ADR-0001 §1, ADR-0004 §3, ADR-0007 §2).

const rollOver = { name: 'It moves on to the next week' };
const lapse = { name: 'It’s dropped: the moment has passed' };

/** The page that adds a task (ADR-0049 §1). */
const adding = (page: Page) => page.getByRole('main');

/** The tasks in the list: its rows with a task in them. */
const rows = (page: Page) =>
  page
    .getByRole('table', { name: 'Tasks', exact: true })
    .getByRole('row')
    .filter({ has: page.getByRole('link') });

const flags = { 'sign-in': true, onboarding: true };
test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head adds a task, which the list shows in words', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.getByRole('link', { name: 'Tasks', exact: true }).click();
      await expect(page).toHaveURL(`/households/${id}/tasks`);
      await expect(page).toHaveTitle('Tasks · Ash Lane · Householdr');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tasks');
      await expect(page.getByText('There are no tasks yet.')).toBeVisible();
      // Its page, behind Add.
      await page.getByText('Add', { exact: true }).click();
      if (javaScriptEnabled) await expectAccessible(page, 'what to add');
      await page.getByRole('link', { name: 'A task of your own' }).click();
      await expect(page).toHaveURL(`/households/${id}/tasks/new`);
      await expect(page).toHaveTitle('Add a task · Ash Lane · Householdr');
      // It starts today, in the household's time zone, unless the head picks another day.
      await expect(adding(page).getByLabel('First time')).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
      await expect(adding(page).getByLabel('How often')).toHaveValue('weekly');
      // The choice starts on rolling over (ADR-0002 §2, clarification).
      const onMiss = adding(page).getByRole('group', { name: 'If it isn’t done in time' });
      await expect(onMiss.getByRole('radio', rollOver)).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page);

      await adding(page).getByLabel('What needs doing').fill('Put the bins out');
      await adding(page).getByLabel('How long it takes, in minutes').fill('5');
      await adding(page).getByLabel('How often').selectOption({ label: 'Every two weeks' });
      await onMiss.getByRole('radio', lapse).check();
      await page.getByRole('button', { name: 'Add task' }).click();

      await expect(page.getByRole('status')).toHaveText('Put the bins out is added.');
      await expect(adding(page).getByLabel('What needs doing')).toHaveValue('');
      await expect(adding(page).getByLabel('How often')).toHaveValue('weekly');
      await expect(onMiss.getByRole('radio', rollOver)).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'task added');

      await page
        .getByRole('navigation', { name: 'Breadcrumb' })
        .getByRole('link', { name: 'Tasks' })
        .click();
      await expect(page).toHaveURL(`/households/${id}/tasks`);
      await expect(rows(page)).toHaveText([
        /^\s*Put the bins out\s*Every two weeks\s*·\s*5 minutes\s*$/,
      ]);
      if (javaScriptEnabled) await expectAccessible(page, 'the list');
      // The whole row leads to its page, not the name alone.
      await rows(page).click();
      await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
      await openSetting(page, 'If it isn’t done in time');
      await expect(page.getByRole('radio', lapse)).toBeChecked();
    });

    test('says when a name won’t do, and keeps what was typed', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/new`);
      // Spaces get past the browser's check, not the server's (CODE-12).
      await adding(page).getByLabel('What needs doing').fill('   ');
      await adding(page).getByLabel('How long it takes, in minutes').fill('45');
      await adding(page).getByLabel('How often').selectOption({ label: 'Every month' });
      await adding(page).getByRole('radio', lapse).check();
      await page.getByRole('button', { name: 'Add task' }).click();

      const summary = page.getByRole('region', { name: 'Adding the task didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveText([
        'Enter what needs doing, up to 100 characters.',
      ]);
      const name = adding(page).getByLabel('What needs doing');
      await expect(name).toHaveAttribute('aria-invalid', 'true');
      await expect(name).toHaveAccessibleDescription(
        'For example, “Vacuum the living room”. Leave out health and other private information. Enter what needs doing, up to 100 characters.',
      );
      await expect(name).toHaveValue('   ');
      await expect(adding(page).getByLabel('How long it takes, in minutes')).toHaveValue('45');
      await expect(adding(page).getByLabel('How often')).toHaveValue('monthly');
      await expect(adding(page).getByRole('radio', lapse)).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'name refused');

      // The problem leads to its field.
      await summary.getByRole('link').click();
      await expect(name).toBeFocused();
    });

    test('a list of 15 tasks can be searched, and a shorter one can’t (ADR-0049 §4)', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const names = Array.from({ length: 12 }, (_, i) => `Chore ${String(i + 1)}`);
      await accounts.addTasks(account.email, id, ...names, 'Clean the oven', 'Dust');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks`);
      const field = page.getByRole('searchbox', { name: 'Search the tasks' });
      const found = page.getByRole('status');
      await expect(rows(page)).toHaveCount(14);
      await expect(field).toHaveCount(0);

      // One-off tasks count too.
      await page.goto(`/households/${id}/tasks/one-off/new`);
      await adding(page).getByLabel('What needs doing').fill('Fix the oven door');
      await adding(page).getByLabel('How long it takes, in minutes').fill('30');
      await adding(page).getByRole('button', { name: 'Add' }).click();
      await expect(found).toHaveText(/Fix the oven door/);
      await page.goto(`/households/${id}/tasks`);
      await expect(found).toHaveText('15 tasks.');
      await expect(field).toHaveAttribute('maxlength', '100');

      // Whatever the capitals and accents, in both lists.
      await field.fill('ÓVEN');
      if (javaScriptEnabled) {
        // While typing already.
        await expect(found).toHaveText('2 of the 15 tasks match “ÓVEN”.');
        await expect(page).toHaveURL(`/households/${id}/tasks`);
      }
      await field.press('Enter');
      await expect(page).toHaveURL(/\/tasks\?search=[^#]+#found$/);
      await expect(found).toHaveText('2 of the 15 tasks match “ÓVEN”.');
      await expect(found).toBeFocused();
      await expect(field).toHaveValue('ÓVEN');
      await expect(rows(page)).toHaveText([/Clean the oven/]);
      await expect(page.getByRole('link', { name: 'Fix the oven door' })).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'searched');

      // It is still there on the way back from a task.
      await page.getByRole('link', { name: 'Clean the oven' }).click();
      await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
      await page.goBack();
      await expect(field).toHaveValue('ÓVEN');
      await expect(rows(page)).toHaveCount(1);

      await field.fill('trombone');
      await field.press('Enter');
      await expect(found).toHaveText('No task in this list matches “trombone”.');
      await expect(page.getByRole('table')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(page, 'nothing found');
    });

    test('who can’t change a task opens it in the list for the rest of its details (ADR-0049 §4)', async ({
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
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/new`);
      await adding(page).getByLabel('What needs doing').fill('Put the bins out');
      await adding(page).getByLabel('How long it takes, in minutes').fill('5');
      await adding(page).getByRole('radio', lapse).check();
      await adding(page).getByRole('radio', { name: 'At set times' }).check();
      await page.getByRole('button', { name: 'Add task' }).click();
      await expect(page.getByRole('status')).toHaveText('Put the bins out is added.');
      await adding(page).getByLabel('What needs doing').fill('Bring the bins in');
      await adding(page).getByLabel('How long it takes, in minutes').fill('5');
      await adding(page).getByLabel('How often').selectOption('Same dates as another task');
      await adding(page)
        .getByLabel('Same dates as', { exact: true })
        .selectOption('Put the bins out');
      await page.getByRole('button', { name: 'Add task' }).click();
      await expect(page.getByRole('status')).toHaveText('Bring the bins in is added.');
      await page.goto(`/households/${id}/tasks`);
      await page.getByRole('link', { name: 'Put the bins out' }).click();
      await openSetting(page, 'Who does it');
      await page
        .getByLabel('Whoever does it also does the next')
        .selectOption({ label: 'Bring the bins in' });
      await page.getByRole('button', { name: 'Save the task' }).click();
      await expect(page.getByRole('status')).toHaveText('The task is saved.');

      const theirs = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      try {
        const other = await theirs.newPage();
        await signIn(other, alex, `/households/${id}`);
        await other.goto(`/households/${id}/tasks`);
        await expect(other.getByRole('table')).toHaveCount(0);
        const bins = other
          .getByRole('list', { name: 'Tasks' })
          .getByRole('listitem')
          .filter({ hasText: /^\s*Put the bins out/ });
        await expect(bins.getByRole('link')).toHaveCount(0);
        await expect(bins.getByText('If not done')).toBeHidden();
        await bins.locator('summary').click();
        await expect(bins).toContainText(/If not done\s*It’s dropped: the moment has passed/);
        await expect(bins).toContainText(
          /Set times\s*From the day itself at 08:00 to the day itself at 20:00/,
        );
        await expect(bins).toContainText(/Same dates as\s*Bring the bins in/);
        await expect(bins).toContainText(/Same person also does\s*Bring the bins in/);
        await expect(bins.getByText('If not done')).toBeVisible();
        // Its row says that already.
        await expect(bins.getByRole('term').filter({ hasText: 'How' })).toHaveCount(0);
        if (javaScriptEnabled) await expectAccessible(other, 'a task opened in the list');
      } finally {
        await theirs.close();
      }
    });
  });
}

test('a head adds a task counted from when it was last done, which shows how due it is (ADR-0004 §8)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks/new`);
  const onMiss = adding(page).getByRole('group', { name: 'If it isn’t done in time' });
  const every = adding(page).getByRole('group', { name: 'Due again after' });
  // On a frequency, only what happens if it isn't done applies; counted, only the interval.
  await expect(onMiss).toBeVisible();
  await expect(every).toBeHidden();
  await adding(page).getByLabel('What needs doing').fill('Clean the oven');
  await adding(page).getByLabel('How long it takes, in minutes').fill('40');
  await adding(page)
    .getByLabel('How often')
    .selectOption({ label: 'Counted from when it was last done' });
  await expect(onMiss).toBeHidden();
  await expect(every).toBeVisible();
  await expect(adding(page).getByLabel('First time')).toHaveAccessibleDescription(
    'The first time it’s due. After that, it’s counted from when it was last done.',
  );
  await every.getByLabel('How many').fill('6');
  await every.getByLabel('Days, weeks or months').selectOption({ label: 'weeks' });
  await expectAccessible(page, 'counted from when it was last done');
  await page.getByRole('button', { name: 'Add task' }).click();

  await expect(page.getByRole('status')).toHaveText('Clean the oven is added.');
  // The form starts over on a frequency.
  await expect(adding(page).getByLabel('How often')).toHaveValue('weekly');
  await expect(onMiss).toBeVisible();
  await expect(every).toBeHidden();
  await expectAccessible(page, 'counted task added');

  // Never done and due from today, in words (ADR-0049 §4).
  await page.goto(`/households/${id}/tasks`);
  await expect(rows(page)).toHaveText([
    /^\s*Clean the oven\s*About every 6 weeks\s*·\s*40 minutes\s*Due today\s*$/,
  ]);
  await expectAccessible(page, 'how due');
});

test('a head adds a task at set times, which its page shows (ADR-0004 §4)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks/new`);
  const form = adding(page);
  const times = form.getByRole('group', { name: 'Set times' });
  // Any time that week, until set times are chosen.
  await expect(form.getByRole('radio', { name: 'Any time that week' })).toBeChecked();
  // Each time of a daily one is for its own day (ADR-0038 §1).
  await form.getByLabel('How often').selectOption('daily');
  await expect(form.getByRole('radio', { name: 'Any time that day' })).toBeChecked();
  await form.getByLabel('How often').selectOption('weekly');
  await expect(times).toBeHidden();
  await form.getByLabel('What needs doing').fill('Put the bins out');
  await form.getByLabel('How long it takes, in minutes').fill('5');
  await form.getByRole('radio', { name: 'At set times' }).check();
  await expect(times).toBeVisible();
  await expect(times.getByLabel('Starts on')).toHaveValue('0');
  await times.getByLabel('Starts on').selectOption({ label: 'the day before' });
  await times.getByLabel('From').fill('18:00');
  await times.getByLabel('Ends on').selectOption({ label: 'the day itself' });
  await times.getByLabel('Until').fill('07:00');
  await expectAccessible(page, 'set times');
  await page.getByRole('button', { name: 'Add task' }).click();

  await expect(form.getByRole('status')).toHaveText('Put the bins out is added.');
  // The form starts over, on any time that week.
  await expect(form.getByRole('radio', { name: 'Any time that week' })).toBeChecked();
  await expect(times).toBeHidden();
  await page.goto(`/households/${id}/tasks`);
  await page.getByRole('link', { name: 'Put the bins out' }).click();
  await openSetting(page, 'When it’s done');
  await expect(times.getByLabel('Starts on')).toHaveValue('-1');
  await expect(times.getByLabel('From')).toHaveValue('18:00');
  await expect(times.getByLabel('Until')).toHaveValue('07:00');
});

test('on a phone, what became of a form is in view, also the next time (UI-12)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto(`/households/${id}/tasks/new`);
  const said = page.getByRole('status');
  const add = page.getByRole('button', { name: 'Add task' });
  for (const name of ['Dust', 'Vacuum']) {
    await adding(page).getByLabel('What needs doing').fill(name);
    await adding(page).getByLabel('How long it takes, in minutes').fill('20');
    await add.scrollIntoViewIfNeeded();
    await expect(said).not.toBeInViewport();
    await add.click();
    await expect(said).toHaveText(`${name} is added.`);
    await expect(said).toBeFocused();
    await expect(said).toBeInViewport({ ratio: 1 });
  }

  // A page that was just loaded says it without taking the focus.
  await page.goto(`/households/${id}/tasks?task=removed`);
  await expect(said).toHaveText('The task is removed.');
  await expect(said).not.toBeFocused();
});

test('names every field the server refuses, in the form’s order', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks/new`);
  // The browser's own checks come first (UI-2); the server's are what a browser without them sees.
  await adding(page)
    .locator('form')
    .evaluate((form: HTMLFormElement) => {
      form.noValidate = true;
    });
  await adding(page).getByLabel('What needs doing').fill('Water the plants');
  await adding(page).getByLabel('How long it takes, in minutes').fill('0');
  await adding(page).getByLabel('First time').fill('2000-01-01');
  // Neither choice, as only a page without the browser's checks could send.
  await adding(page)
    .getByRole('radio', rollOver)
    .evaluate((radio: HTMLInputElement) => {
      radio.checked = false;
    });
  await page.getByRole('button', { name: 'Add task' }).click();

  const summary = page.getByRole('region', { name: 'Adding the task didn’t work' });
  await expect(summary).toBeFocused();
  await expect(summary.getByRole('link')).toHaveText([
    'Enter the minutes it takes, a whole number from 1 to 1440.',
    'Choose a day from today up to a year from now.',
    'Choose what happens if it isn’t done in time.',
  ]);
  await expect(
    adding(page).getByRole('group', { name: 'If it isn’t done in time' }),
  ).toHaveAccessibleDescription('Choose what happens if it isn’t done in time.');
  await expect(
    adding(page).getByLabel('How long it takes, in minutes'),
  ).toHaveAccessibleDescription('Enter the minutes it takes, a whole number from 1 to 1440.');
  await expect(adding(page).getByLabel('First time')).toHaveValue('2000-01-01');
  await expect(adding(page).getByLabel('What needs doing')).not.toHaveAttribute('aria-invalid');
  await expect(adding(page).getByLabel('What needs doing')).toHaveValue('Water the plants');
  await expectAccessible(page, 'fields refused');

  // The last problem leads to the first choice.
  await summary.getByRole('link').last().click();
  await expect(adding(page).getByRole('radio', rollOver)).toBeFocused();
});

test('adding tasks waits for a second factor (ADR-0010 §3)', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks`);
  await expect(page.getByText('There are no tasks yet.')).toBeVisible();
  // With only one-off tasks to add, the button leads straight there.
  await expect(page.getByText('Add', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Add a one-off task' })).toHaveAttribute(
    'href',
    `/households/${id}/tasks/one-off/new`,
  );
  await expectAccessible(page);
  expect((await page.goto(`/households/${id}/tasks/new`))?.status()).toBe(403);
  await accounts.addSecondFactor(account.email);
  await page.goto(`/households/${id}/tasks`);
  await page.getByText('Add', { exact: true }).click();
  await expect(page.getByRole('link', { name: 'A task of your own' })).toBeVisible();
});

test('a household’s tasks are not found for anyone outside it', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const other = { email: `${testInfo.testId}-other@example.org`, password: account.password };
  await accounts.add(other);
  const theirs = await accounts.addHousehold(other.email, 'Cedar Row');
  await signIn(page, account, '/');
  expect((await page.goto(`/households/${theirs}/tasks`))?.status()).toBe(404);
});
