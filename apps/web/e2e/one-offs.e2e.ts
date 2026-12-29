import type { Page } from '@playwright/test';
import { calendarDays } from '../src/lib/intl';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// One-off tasks: every member with an account adds them on the tasks page, and changes or removes
// those they added until they are done (ADR-0004 §4, ADR-0006 §3, clarifications).

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, {
    'sign-in': true,
    onboarding: true,
  });
});

/** The form that adds a one-off task. */
const adding = (page: Page) => page.getByRole('region', { name: 'Add a one-off task' });

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member adds a one-off task, changes it, then removes it', async ({
      page,
      accounts,
      account,
    }) => {
      // Without a second factor, Robin has no head's powers, but adds one-offs as any member does.
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks`);
      const form = adding(page);
      await expect(form.getByText('Everyone in the household can add one.')).toBeVisible();
      // It starts today, in the household's time zone, with no deadline, rolling over.
      await expect(form.getByLabel('When')).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
      await expect(form.getByLabel('Can wait until (optional)')).toHaveValue('');
      const rollOver = form.getByRole('radio', { name: 'It moves on to the next week' });
      await expect(rollOver).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page);

      await form.getByLabel('What needs doing').fill('Fix the shelf');
      await form.getByLabel('How long it takes, in minutes').fill('30');
      await page.getByRole('button', { name: 'Add one-off task' }).click();

      await expect(form.getByRole('status')).toHaveText(/^Fix the shelf is added for \d.*\d{4}\.$/);
      const list = page.getByRole('list', { name: 'One-off tasks' });
      await expect(list.getByRole('listitem')).toHaveText([
        /^\s*Fix the shelf\s*When\s*In the week of .*\d{4}\s*How long\s*30 minutes\s*If not done\s*It moves on to the next week\s*Edit\s*$/,
      ]);
      await expect(form.getByLabel('What needs doing')).toHaveValue('');
      if (javaScriptEnabled) await expectAccessible(page, 'one-off added');

      // Its own page, to change it: here, to let it wait up to a day.
      await list.getByRole('link', { name: 'Edit Fix the shelf' }).click();
      const edit = `/households/${id}/tasks/one-off/`;
      await expect(page).toHaveURL(new RegExp(`${edit}[0-9a-f-]{36}$`));
      await expect(page).toHaveTitle('Edit Fix the shelf · Ash Lane · Householdr');
      await expect(page.getByLabel('What needs doing')).toHaveValue('Fix the shelf');
      const deadline = await page.getByLabel('When').inputValue();
      await page.getByLabel('Can wait until (optional)').fill(deadline);
      await page.getByLabel('What needs doing').fill('Fix the shelves');
      await page.getByRole('button', { name: 'Save the task' }).click();
      await expect(page.getByRole('status')).toHaveText(
        /^\s*The task is saved for \d.*\d{4}\.\s*$/,
      );
      await expect(page.getByLabel('Can wait until (optional)')).toHaveValue(deadline);
      if (javaScriptEnabled) await expectAccessible(page, 'one-off saved');

      await page.getByRole('link', { name: 'Remove this task' }).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Remove “Fix the shelves”?');
      await expect(
        page.getByText('the activity log says you removed it', { exact: false }),
      ).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'confirming');
      await page.getByRole('button', { name: 'Remove the task' }).click();
      await expect(page).toHaveURL(`/households/${id}/tasks?task=removed`);
      await expect(page.getByRole('status')).toHaveText('The task is removed.');
      await expect(page.getByRole('list', { name: 'One-off tasks' })).toHaveCount(0);
    });

    test('says when a deadline won’t do, and keeps what was typed', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks`);
      const form = adding(page);
      await form.getByLabel('What needs doing').fill('Post the parcel');
      await form.getByLabel('How long it takes, in minutes').fill('15');
      // A deadline before its day gets past the browser's check, not the server's (CODE-12).
      const today = Temporal.PlainDate.from(await form.getByLabel('When').inputValue());
      await form.getByLabel('When').fill(today.add({ days: 5 }).toString());
      await form.getByLabel('Can wait until (optional)').fill(today.add({ days: 2 }).toString());
      await page.getByRole('button', { name: 'Add one-off task' }).click();

      const summary = page.getByRole('region', { name: 'Adding the one-off task didn’t work' });
      await expect(summary).toBeFocused();
      const deadline = form.getByLabel('Can wait until (optional)');
      await expect(deadline).toHaveAttribute('aria-invalid', 'true');
      await expect(form.getByLabel('What needs doing')).toHaveValue('Post the parcel');
      if (javaScriptEnabled) await expectAccessible(page, 'refused');
      await summary.getByRole('link').click();
      await expect(deadline).toBeFocused();
    });
  });
}

test('a one-off task that was never planned says that it needs a new day (ADR-0007 §3)', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks`);
  await adding(page).getByLabel('What needs doing').fill('Fix the shelf');
  await adding(page).getByLabel('How long it takes, in minutes').fill('30');
  const today = await adding(page).getByLabel('When').inputValue();
  await page.getByRole('button', { name: 'Add one-off task' }).click();
  await expect(adding(page).getByRole('status')).toHaveText(
    /^Fix the shelf is added for \d.*\d{4}\.$/,
  );
  await accounts.letOneOffPass(id, 'Fix the shelf');

  await page.goto(`/households/${id}/tasks`);
  const list = page.getByRole('list', { name: 'One-off tasks' });
  await expect(list.getByRole('listitem')).toHaveText([
    /^\s*Fix the shelf\s*When\s*Not planned\. It needs a new day\.\s*How long\s*30 minutes\s*Edit\s*$/,
  ]);
  await expectAccessible(page, 'one-off not planned');

  await list.getByRole('link', { name: 'Edit Fix the shelf' }).click();
  // The tasks page has a “When” of its own.
  await expect(page).toHaveTitle('Edit Fix the shelf · Ash Lane · Householdr');
  await page.getByLabel('When').fill(today);
  await page.getByRole('button', { name: 'Save the task' }).click();
  await expect(page.getByRole('status')).toHaveText(/^\s*The task is saved for \d.*\d{4}\.\s*$/);
  await page.goto(`/households/${id}/tasks`);
  await expect(list.getByRole('listitem')).toContainText(['In the week of']);
});

test('the plan leads to adding a one-off task for this week (ADR-0006 §3)', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  // Without a plan it is all there is to add, so the button leads straight there (ADR-0049 §1).
  await page
    .getByRole('main')
    .getByRole('link', { name: 'Add a one-off task for this week' })
    .click();
  await expect(page).toHaveURL(`/households/${id}/tasks#add-one-off`);
  await expect(adding(page).getByLabel('When')).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
});

test('says who has a one-off task just added to this week’s plan (ADR-0006 §3)', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  const today = Temporal.Now.plainDateISO('Europe/Brussels').toString();
  // Robin is away, so it is Kim's.
  await accounts.absent(id, account.email, today, today);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks`);
  const form = adding(page);
  await form.getByLabel('What needs doing').fill('Fix the shelf');
  await form.getByLabel('How long it takes, in minutes').fill('30');
  await form.getByLabel('Can wait until (optional)').fill(today);
  await page.getByRole('button', { name: 'Add one-off task' }).click();
  await expect(form.getByRole('status')).toHaveText(
    `Fix the shelf is added for ${calendarDays(today, today, 'en-BE')}. Kim has it.`,
  );
  await expectAccessible(page, 'one-off added to the plan');
});

test('says that a one-off task closed because its time is over, and has no form left (ADR-0006 §3)', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks`);
  await adding(page).getByLabel('What needs doing').fill('Fix the shelf');
  await adding(page).getByLabel('How long it takes, in minutes').fill('30');
  await page.getByRole('button', { name: 'Add one-off task' }).click();
  await expect(adding(page).getByRole('status')).toHaveText(/^Fix the shelf is added/);
  await accounts.carryOverOneOff(id, 'Fix the shelf');

  await page.goto(`/households/${id}/tasks`);
  await page.getByRole('link', { name: 'Edit Fix the shelf' }).click();
  await expect(page).toHaveTitle('Edit Fix the shelf · Ash Lane · Householdr');
  // The same form in another tab, open since before the task closed.
  const other = await page.context().newPage();
  await other.goto(page.url());
  const save = page.getByRole('button', { name: 'Save the task' });
  await page.getByRole('radio', { name: 'It’s dropped: the moment has passed' }).check();
  await save.click();
  await expect(page.getByRole('status')).toHaveText(
    'The task is saved, but its time is over, so it isn’t planned any more. Add it again if it still has to be done.',
  );
  await expect(save).toHaveCount(0);
  await expectAccessible(page, 'one-off closed');

  await other.getByLabel('When').fill(Temporal.Now.plainDateISO('Europe/Brussels').toString());
  await other.getByRole('button', { name: 'Save the task' }).click();
  await expect(other.getByRole('status')).toHaveText(
    'The time for this task is over, so it isn’t planned any more. Add it again if it still has to be done.',
  );
  await expect(other.getByRole('button', { name: 'Save the task' })).toHaveCount(0);
});
