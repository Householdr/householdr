import type { testAccounts, TestAccount } from '@householdr/auth/testing';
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

// Heads change and remove a household's tasks (ADR-0001 §2, ADR-0004 §3–§4), from what they saw
// (ADR-0019 §5).

const rollOver = { name: 'It moves on to the next week' };
const lapse = { name: 'It’s dropped: the moment has passed' };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
});

/** Adds a weekly task of 30 minutes called `name` on its page, as a head. */
async function addTask(page: Page, name: string) {
  await page.getByLabel('What needs doing').fill(name);
  await page.getByLabel('How long it takes, in minutes').fill('30');
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByRole('status')).toHaveText(`${name} is added.`);
}

/** A household with a head who has two factors, signed in on its tasks with `names` added. */
async function headWithTasks(
  page: Page,
  accounts: Awaited<ReturnType<typeof testAccounts>>,
  account: TestAccount,
  ...names: string[]
) {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks/new`);
  for (const name of names) await addTask(page, name);
  await page.goto(`/households/${id}/tasks`);
  return id;
}

/** The tasks in the list: its rows with a task in them. */
const listed = (page: Page) =>
  page
    .getByRole('table', { name: 'Tasks' })
    .getByRole('row')
    .filter({ has: page.getByRole('link') });

/** Opens the page of task `name` from the list, and gives its address. */
async function openTask(page: Page, name: string) {
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  return page.url();
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head changes a task, which the list then shows', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await headWithTasks(page, accounts, account, 'Vacuum the living room');
      const edit = await openTask(page, 'Vacuum the living room');
      expect(edit).toMatch(new RegExp(`/households/${id}/tasks/[0-9a-f-]{36}$`));
      await expect(page).toHaveTitle('Vacuum the living room · Ash Lane · Householdr');
      await expect(page.getByLabel('What needs doing')).toHaveValue('Vacuum the living room');
      await expect(page.getByLabel('How long it takes, in minutes')).toHaveValue('30');
      await expect(page.getByLabel('How often')).toHaveValue('weekly');
      // The rest is folded, each setting with what it is set to now (ADR-0049 §4).
      await expect(page.getByText(/^Any time that week, first on \d+ \w+$/)).toBeVisible();
      await expect(page.getByText('Everyone', { exact: true })).toBeVisible();
      await expect(page.getByLabel('First time')).toBeHidden();
      await openSetting(page, 'When it’s done');
      await expect(page.getByLabel('First time')).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
      await openSetting(page, 'If it isn’t done in time');
      await expect(page.getByRole('radio', rollOver)).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page);

      await page.getByLabel('What needs doing').fill('Hoover the living room');
      await page.getByLabel('How long it takes, in minutes').fill('45');
      await page.getByLabel('How often').selectOption({ label: 'Every month' });
      await page.getByRole('radio', lapse).check();
      await page.getByRole('button', { name: 'Save the task' }).click();

      await expect(page.getByRole('status')).toHaveText('The task is saved.');
      if (javaScriptEnabled) await expect(page.getByRole('status')).toBeFocused();
      await expect(page).toHaveTitle('Hoover the living room · Ash Lane · Householdr');
      await expect(page.getByLabel('What needs doing')).toHaveValue('Hoover the living room');
      await expect(page.getByLabel('How long it takes, in minutes')).toHaveValue('45');
      await expect(page.getByLabel('How often')).toHaveValue('monthly');
      await openSetting(page, 'If it isn’t done in time');
      await expect(page.getByRole('radio', lapse)).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'saved');

      await page
        .getByRole('navigation', { name: 'Breadcrumb' })
        .getByRole('link', { name: 'Tasks' })
        .click();
      await expect(page).toHaveURL(`/households/${id}/tasks`);
      await expect(listed(page)).toHaveText([
        /^\s*Hoover the living room\s*Every month\s*·\s*45 minutes\s*$/,
      ]);
    });

    test('says when a field won’t do, and keeps what was typed', async ({
      page,
      accounts,
      account,
    }) => {
      await headWithTasks(page, accounts, account, 'Vacuum');
      await openTask(page, 'Vacuum');
      // Spaces get past the browser's check, not the server's (CODE-12).
      await page.getByLabel('What needs doing').fill('   ');
      await page.getByLabel('How long it takes, in minutes').fill('45');
      await page.getByRole('button', { name: 'Save the task' }).click();

      const summary = page.getByRole('region', { name: 'Saving the task didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveText([
        'Enter what needs doing, up to 100 characters.',
      ]);
      const name = page.getByLabel('What needs doing');
      await expect(name).toHaveAttribute('aria-invalid', 'true');
      await expect(name).toHaveValue('   ');
      await expect(page.getByLabel('How long it takes, in minutes')).toHaveValue('45');
      if (javaScriptEnabled) await expectAccessible(page, 'name refused');
      await summary.getByRole('link').click();
      await expect(name).toBeFocused();
    });

    test('a folded setting that won’t do is open, and says why (ADR-0049 §8)', async ({
      page,
      accounts,
      account,
    }) => {
      await headWithTasks(page, accounts, account, 'Vacuum');
      await openTask(page, 'Vacuum');
      const age = page.getByLabel('Minimum age, in years');
      const hard = page.getByLabel('How hard it is for your household');
      const save = page.getByRole('button', { name: 'Save the task' });
      await openSetting(page, 'Who does it');
      // Never read as no age at all.
      await age.fill('twelve');
      await openSetting(page, 'How hard it is for your household');
      await hard.fill('1,1');
      await save.click();

      const summary = page.getByRole('region', { name: 'Saving the task didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveCount(1);
      await expect(age).toBeVisible();
      await expect(age).toHaveValue('twelve');
      await expect(age).toHaveAttribute('aria-invalid', 'true');
      await expect(hard).toHaveValue('1,1');
      if (javaScriptEnabled) await expectAccessible(page, 'a folded setting refused');
      await summary.getByRole('link').click();
      await expect(age).toBeFocused();

      // Closed before trying again, it opens again.
      await page.locator('summary').filter({ hasText: 'Who does it' }).click();
      await expect(age).toBeHidden();
      await save.click();
      await expect(summary).toBeFocused();
      await expect(age).toBeVisible();
      await age.fill('12');
      await save.click();
      await expect(page.getByRole('status')).toHaveText('The task is saved.');
      await expect(page.getByText('Everyone, from 12 years old')).toBeVisible();
      await expect(page.locator('summary').filter({ hasText: 'How hard' })).toContainText(
        'Harder than average (1,1)',
      );
    });

    test('a save from a task changed since keeps what was typed, beside the task now', async ({
      page,
      context,
      accounts,
      account,
    }) => {
      await headWithTasks(page, accounts, account, 'Vacuum');
      const edit = await openTask(page, 'Vacuum');
      // The same head in another tab saves first (TEST-10).
      const other = await context.newPage();
      await other.goto(edit);
      await other.getByLabel('What needs doing').fill('Hoover');
      await other.getByRole('button', { name: 'Save the task' }).click();
      await expect(other.getByRole('status')).toHaveText('The task is saved.');

      await page.getByLabel('How long it takes, in minutes').fill('45');
      await page.getByRole('button', { name: 'Save the task' }).click();
      const summary = page.getByRole('region', { name: 'Saving the task didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary).toContainText(
        'This task changed a moment ago, so your changes weren’t saved.',
      );
      const now = page.getByRole('region', { name: 'The task now' });
      await expect(now.getByRole('definition')).toHaveText([
        'Hoover',
        'Every week',
        '30 minutes',
        // How hard it is for the household (ADR-0003 §3c).
        '1',
        /^\d+ \w+$/,
        'It moves on to the next week',
      ]);
      // What this head typed is still there, to save again.
      await expect(page.getByLabel('What needs doing')).toHaveValue('Vacuum');
      await expect(page.getByLabel('How long it takes, in minutes')).toHaveValue('45');
      if (javaScriptEnabled) await expectAccessible(page, 'conflict');

      await page.getByRole('button', { name: 'Save the task' }).click();
      await expect(page.getByRole('status')).toHaveText('The task is saved.');
      await expect(page.getByLabel('What needs doing')).toHaveValue('Vacuum');
      await expect(page.getByLabel('How long it takes, in minutes')).toHaveValue('45');
    });

    test('a head removes a task once they confirm it', async ({ page, accounts, account }) => {
      const id = await headWithTasks(page, accounts, account, 'Vacuum', 'Water the plants');
      const edit = await openTask(page, 'Vacuum');
      await page.getByRole('link', { name: 'Remove this task' }).click();
      await expect(page).toHaveURL(`${edit}/remove`);
      await expect(page).toHaveTitle('Remove Vacuum · Ash Lane · Householdr');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Remove “Vacuum”?');
      if (javaScriptEnabled) await expectAccessible(page, 'confirming');

      // Keeping it changes nothing.
      await page.getByRole('link', { name: 'Keep it' }).click();
      await expect(page).toHaveURL(edit);
      await page.getByRole('link', { name: 'Remove this task' }).click();
      await page.getByRole('button', { name: 'Remove the task' }).click();

      await expect(page).toHaveURL(`/households/${id}/tasks?task=removed`);
      await expect(page.getByRole('status')).toHaveText('The task is removed.');
      await expect(listed(page)).toHaveText([/^\s*Water the plants\s/]);
      if (javaScriptEnabled) await expectAccessible(page, 'removed');
      expect((await page.goto(edit))?.status()).toBe(404);
    });

    test('a removal of a task changed since asks again, with the task now', async ({
      page,
      context,
      accounts,
      account,
    }) => {
      await headWithTasks(page, accounts, account, 'Vacuum');
      const edit = await openTask(page, 'Vacuum');
      await page.getByRole('link', { name: 'Remove this task' }).click();
      await expect(page).toHaveURL(`${edit}/remove`);
      const other = await context.newPage();
      await other.goto(edit);
      await other.getByLabel('What needs doing').fill('Hoover');
      await other.getByRole('button', { name: 'Save the task' }).click();
      await expect(other.getByRole('status')).toHaveText('The task is saved.');

      await page.getByRole('button', { name: 'Remove the task' }).click();
      const summary = page.getByRole('region', { name: 'Removing the task didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary).toContainText('This task changed a moment ago, so it wasn’t removed.');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Remove “Hoover”?');
      await expect(page.getByRole('region', { name: 'The task now' })).toContainText('Hoover');
      if (javaScriptEnabled) await expectAccessible(page, 'conflict');

      await page.getByRole('button', { name: 'Remove the task' }).click();
      await expect(page.getByRole('status')).toHaveText('The task is removed.');
      await expect(page.getByText('There are no tasks yet.')).toBeVisible();
    });

    test('a head sets who does a task, which only its page shows (ADR-0001 §3)', async ({
      page,
      accounts,
      account,
    }) => {
      await headWithTasks(page, accounts, account, 'Clean the oven');
      await openTask(page, 'Clean the oven');
      await openSetting(page, 'Who does it');
      const who = page.getByRole('group', { name: 'Who does it' });
      await who.getByLabel('Minimum age, in years').fill('12');
      await expect(who.getByLabel('Robin')).toHaveValue('');
      await who.getByLabel('Robin').selectOption({ label: 'Always theirs' });
      if (javaScriptEnabled) await expectAccessible(page, 'who does it');
      await page.getByRole('button', { name: 'Save the task' }).click();
      await expect(page.getByRole('status')).toHaveText('The task is saved.');
      await page.reload();
      await expect(page.getByText('Always Robin, from 12 years old')).toBeVisible();
      await openSetting(page, 'Who does it');
      await expect(who.getByLabel('Minimum age, in years')).toHaveValue('12');
      await expect(who.getByLabel('Robin')).toHaveValue('bound');
    });

    test('a head links a task to the next, which its page shows (ADR-0001 §7)', async ({
      page,
      accounts,
      account,
    }) => {
      await headWithTasks(page, accounts, account, 'Put the bins out', 'Bring the bins in');
      await openTask(page, 'Put the bins out');
      await openSetting(page, 'Who does it');
      await page
        .getByLabel('Whoever does it also does the next')
        .selectOption({ label: 'Bring the bins in' });
      await page.getByRole('button', { name: 'Save the task' }).click();
      await expect(page.getByRole('status')).toHaveText('The task is saved.');
      await page.reload();
      await expect(page.getByText('Everyone, then also Bring the bins in')).toBeVisible();
      await expect(
        page.getByLabel('Whoever does it also does the next').locator('option:checked'),
      ).toHaveText('Bring the bins in');
    });
  });
}

test('the folded settings say what they are set to as someone changes them (ADR-0049 §4)', async ({
  page,
  accounts,
  account,
}) => {
  await headWithTasks(page, accounts, account, 'Vacuum');
  await openTask(page, 'Vacuum');
  const row = (name: string) => page.locator('summary').filter({ hasText: name });
  await openSetting(page, 'If it isn’t done in time');
  await page.getByRole('radio', lapse).check();
  await expect(row('If it isn’t done in time')).toContainText(lapse.name);
  // Counted from the last time it always moves on, so there is nothing to choose; back, the choice is
  // still there.
  await page.getByLabel('How often').selectOption('Counted from when it was last done');
  await expect(row('If it isn’t done in time')).toHaveCount(0);
  await expect(row('When it’s done')).toContainText(/First on \d/);
  await page.getByLabel('How often').selectOption('Every week');
  await expect(row('If it isn’t done in time')).toContainText(lapse.name);
  await openSetting(page, 'When it’s done');
  await page.getByRole('radio', { name: 'At set times' }).check();
  await expect(row('When it’s done')).toContainText(
    /From the day itself at 08:00 to the day itself at 20:00, first on \d/,
  );
  await openSetting(page, 'Who does it');
  await page.getByLabel('Kim').selectOption('Never theirs');
  await expect(row('Who does it')).toContainText('Everyone, never Kim');
  await expectAccessible(page, 'every setting open');
});

test('a task’s page is only for heads with two factors (ADR-0010 §3)', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  const task = `/households/${id}/tasks/${crypto.randomUUID()}`;
  expect((await page.goto(task))?.status()).toBe(403);
  expect((await page.goto(`${task}/remove`))?.status()).toBe(403);
});

test('the activity log says for whom a head changed who a task goes to, never which task (ADR-0018 §5)', async ({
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
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await signIn(page, account, `/households/${id}`);
  /** Sets, on the task's page, what `member` may do. */
  const set = async (member: string, label: string) => {
    await page.goto(`/households/${id}/tasks`);
    await openTask(page, 'Dishes');
    await openSetting(page, 'Who does it');
    const who = page.getByRole('group', { name: 'Who does it' });
    await expect(who).toHaveAccessibleDescription(
      /^Only the heads, each member themselves and a child’s parents /,
    );
    await expect(who).toHaveAccessibleDescription(/ Nobody has to say why\.$/);
    await who.getByLabel(member, { exact: true }).selectOption({ label });
    await page.getByRole('button', { name: 'Save the task' }).click();
    await expect(page.getByRole('status')).toHaveText('The task is saved.');
  };
  await set('Alex', 'Never theirs');
  await page.goto(`/households/${id}/start`);
  await page.getByRole('radio', { name: /^Start on / }).check();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page).toHaveURL(`/households/${id}?started`);
  await set('Alex', 'Always theirs');
  await set('Robin', 'Never theirs');

  const log = (of: Page) => of.getByRole('list', { name: 'Activity' }).getByRole('listitem');
  await page.goto(`/households/${id}/activity`);
  await expect(log(page)).toHaveText([
    /^\s*You changed which tasks you can get\./,
    /^\s*You changed which tasks Alex can get\./,
    /^\s*You started the household\.\s*Before the start, rules about who does which tasks were set for Alex\./,
  ]);
  const theirs = await deviceOf(browser, 'alex', { 'sign-in': true, onboarding: true });
  try {
    const other = await theirs.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/activity`);
    await expect(log(other)).toHaveText([
      /^\s*Robin changed which tasks they can get\./,
      /^\s*Robin changed which tasks you can get\./,
      /^\s*Robin started the household\.\s*Before the start, rules about who does which tasks were set for you\./,
    ]);
    await expect(other.getByRole('main')).not.toContainText(/Dishes|Always|Never/);
    await expectAccessible(other, 'limits changed');
  } finally {
    await theirs.close();
  }
});
