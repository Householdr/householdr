import { addOn, expect, expectAccessible, forceFlags, signIn, stepUp, test } from './fixtures';

// A task of a later week done now (ADR-0002 §4, clarification): from the plan, on a page of its own,
// and taken back from this week's plan.

const flags = { 'sign-in': true, onboarding: true };

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('someone marks a task done ahead of its week, and undoes it', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      const accessible = async (state: string) => {
        if (javaScriptEnabled) await expectAccessible(page, state);
      };
      await forceFlags(context, baseURL, flags);
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await accounts.publishThisWeek(id);
      // Added after this week's plan was made, so its next time is next week.
      await accounts.addTask(id, { name: 'Windows', duration: 60, frequency: 'weekly' });
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/plan`);
      const week = page.getByRole('region', { name: /^This week: / });
      await expect(week.getByRole('region', { name: 'Also done' })).toHaveCount(0);
      await addOn(page, 'Do a task ahead');
      await expect(page).toHaveURL(`/households/${id}/plan/ahead`);
      const which = page.getByRole('combobox', { name: 'Which task?' });
      // The dishes are still to do this week, which goes first.
      await expect(which.getByRole('option')).toHaveText([/^\s*Windows: /]);
      const firstChoice = await which.inputValue();
      // The day below it follows the choice, so without scripts it isn't there.
      const day = page.getByText(/^\w+day, \d+ \w+ \d{4}$/);
      await expect(day).toBeVisible({ visible: javaScriptEnabled });
      await accessible('do ahead');

      // Nobody ticked: the summary leads to the boxes.
      await page.getByRole('checkbox', { name: 'Robin (you)' }).uncheck();
      await page.getByRole('button', { name: 'Mark as done' }).click();
      await expect(page.getByRole('link', { name: 'Tick who did it.' })).toBeVisible();
      await accessible('do ahead, nobody ticked');
      await page.getByRole('checkbox', { name: 'Kim' }).check();
      await page.getByRole('button', { name: 'Mark as done' }).click();
      await expect(page.getByRole('status')).toHaveText(/^It’s marked done\./);
      await expect(page.getByRole('checkbox', { name: 'Kim' })).not.toBeChecked();
      await expect(page.getByRole('checkbox', { name: 'Robin (you)' })).toBeChecked();
      // Its next time is a week later now, which nobody chose yet.
      await expect(which).toHaveValue('');
      await expect(which.getByRole('option')).toHaveText([/^\s*Choose\s*$/, /^\s*Windows: /]);
      await accessible('do ahead, nothing chosen');

      await stepUp(page, 'Plan');
      const also = week.getByRole('region', { name: 'Also done' });
      await expect(also.getByRole('listitem')).toHaveText(/Windows\s+Done today by Kim\./);
      await accessible('the plan, with something done ahead');
      await also.getByRole('button', { name: /^Undo: Windows, / }).click();
      await expect(page.getByText('It’s undone.')).toBeVisible();
      await expect(also).toHaveCount(0);
      if (javaScriptEnabled) {
        await expect(page.getByRole('heading', { name: /^This week: / })).toBeFocused();
      }

      // Once one is marked, the next starts with the reader ticked again.
      await addOn(page, 'Do a task ahead');
      await page.getByRole('button', { name: 'Mark as done' }).click();
      await expect(page.getByRole('status')).toHaveText(/^It’s marked done\./);
      await expect(page.getByRole('checkbox', { name: 'Robin (you)' })).toBeChecked();
      await expect(which).toHaveValue('');
      // And another, without loading the page again, once it is chosen.
      const second = (await which.getByRole('option').last().getAttribute('value')) ?? '';
      expect(second).not.toBe(firstChoice);
      await page.getByRole('button', { name: 'Mark as done' }).click();
      await expect(which).toBeFocused();
      await expect(which.and(page.locator(':invalid'))).toHaveCount(1);
      await which.selectOption(second);
      await page.getByRole('button', { name: 'Mark as done' }).click();
      await expect(which).toHaveValue('');
      await expect(which.locator(`option[value="${second}"]`)).toHaveCount(0);
      await stepUp(page, 'Plan');
      await expect(also.getByRole('listitem')).toHaveCount(2);
    });
  });
}

test('a task that someone else does meanwhile is not replaced by another', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  for (const name of ['Attic', 'Windows']) {
    await accounts.addTask(id, { name, duration: 60, frequency: 'weekly' });
  }
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan/ahead`);
  const which = page.getByRole('combobox', { name: 'Which task?' });
  // The first is chosen as the page opens, and the reader leaves it at that.
  await expect(which.locator('option:checked')).toHaveText(/^\s*Attic: /);
  const attic = await which.inputValue();

  const other = await context.newPage();
  await other.goto(`/households/${id}/plan/ahead`);
  await other.getByRole('button', { name: 'Mark as done' }).click();
  await expect(other.getByRole('status')).toHaveText(/^It’s marked done\./);

  await expect(which.locator(`option[value="${attic}"]`)).toHaveCount(0);
  await expect(which).toHaveValue('');
  await expect(which.getByRole('option', { name: /^Windows: / })).toHaveCount(1);
});

test('on a phone, the day of the chosen task shows after a long name too', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.publishThisWeek(id);
  const long = 'Clean the windows on the ground floor, inside and outside';
  await accounts.addTask(id, { name: long, duration: 60, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Pay the bills', duration: 20, frequency: 'monthly' });
  await signIn(page, account, `/households/${id}`);
  await page.setViewportSize({ width: 390, height: 664 });
  await page.goto(`/households/${id}/plan/ahead`);
  const which = page.getByRole('combobox', { name: 'Which task?' });
  await expect(which.locator('option:checked')).toHaveText(new RegExp(`^\\s*${long}: `));
  const label = (await which.locator('option:checked').textContent()) ?? '';
  const day = page.getByText(label.trim().slice(`${long}: `.length), { exact: true });
  await expect(day).toBeVisible();
  await expectAccessible(page, 'the day of a task with a long name');

  // Another choice shows its own day, and moves nothing.
  const button = page.getByRole('button', { name: 'Mark as done' });
  const before = await button.boundingBox();
  await which.selectOption({ index: 1 });
  await expect(page.getByText(/^By \w+day, \d+ \w+ \d{4}$/)).toBeVisible();
  await expect(day).toBeHidden();
  expect(await button.boundingBox()).toEqual(before);
});

test('a task without a day of its own shows the last day it can be done (ADR-0004 §4)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.publishThisWeek(id);
  // It can be done from today on, but no week has it yet.
  await accounts.addTask(id, { name: 'Pay the bills', duration: 20, frequency: 'monthly' });
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan/ahead`);
  const which = page.getByRole('combobox', { name: 'Which task?' });
  await expect(which.getByRole('option')).toHaveText([
    /^\s*Pay the bills: by Sunday, \d+ \w+ \d{4}\s*$/,
  ]);
  await expect(
    page.getByText(/once a month or less often shows the last day to do it/),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Mark as done' }).click();
  await expect(page.getByRole('status')).toHaveText(/^It’s marked done\./);
});
