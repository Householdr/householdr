import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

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
      await page.getByRole('link', { name: 'Do a task ahead' }).click();
      await expect(page).toHaveURL(`/households/${id}/plan/ahead`);
      const which = page.getByRole('combobox', { name: 'Which task?' });
      // The dishes are still to do this week, which goes first.
      await expect(which.getByRole('option')).toHaveText([/^\s*Windows: /]);
      const firstChoice = await which.inputValue();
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
      // Its next time is a week later now, which is chosen: the list never shows nothing.
      await expect(which).toHaveValue(/@\d{4}-\d{2}-\d{2}$/);
      await expect(which).not.toHaveValue(firstChoice);

      await page.getByRole('link', { name: 'Back to the plan' }).click();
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
      await page.getByRole('link', { name: 'Do a task ahead' }).click();
      await page.getByRole('button', { name: 'Mark as done' }).click();
      await expect(page.getByRole('status')).toHaveText(/^It’s marked done\./);
      await expect(page.getByRole('checkbox', { name: 'Robin (you)' })).toBeChecked();
      await expect(which).not.toHaveValue(firstChoice);
      // And another, without loading the page again. Its next time takes its place once it is done.
      const second = await which.inputValue();
      await page.getByRole('button', { name: 'Mark as done' }).click();
      await expect(which).not.toHaveValue(second);
      await page.getByRole('link', { name: 'Back to the plan' }).click();
      await expect(also.getByRole('listitem')).toHaveCount(2);
    });
  });
}
