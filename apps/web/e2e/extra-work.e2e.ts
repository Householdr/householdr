import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// Work that no plan had (ADR-0002 §4, clarification): logged from the plan, on a page of its own, and
// taken back from this week's plan.

const flags = { 'sign-in': true, onboarding: true };

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('someone logs extra work twice, and undoes one', async ({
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
      await accounts.addTask(id, { name: 'Windows', duration: 60, frequency: 'weekly' });
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/plan`);
      await page.getByRole('link', { name: 'Log extra work' }).click();
      await expect(page).toHaveURL(`/households/${id}/plan/extra`);
      await expect(page.getByRole('combobox', { name: 'Which task?' })).toHaveAccessibleDescription(
        /^Is the task in this week’s plan/,
      );
      await accessible('extra work');
      const log = page.getByRole('button', { name: 'Mark as done' });
      await log.click();
      await expect(page.getByRole('status')).toHaveText(/^It’s logged\./);
      // The next one starts with the reader ticked again.
      await expect(page.getByRole('checkbox', { name: 'Robin (you)' })).toBeChecked();
      await expect(page.getByRole('combobox', { name: 'Which task?' })).toHaveValue('');
      // A form opened anew is other work.
      await page.goto(`/households/${id}/plan/extra`);
      await page.getByRole('checkbox', { name: 'Robin (you)' }).uncheck();
      await page.getByRole('checkbox', { name: 'Kim' }).check();
      await log.click();
      await expect(page.getByRole('status')).toHaveText(/^It’s logged\./);

      await page.getByRole('link', { name: 'Back to the plan' }).click();
      const week = page.getByRole('region', { name: /^This week: / });
      const also = week.getByRole('region', { name: 'Also done' });
      // The latest first.
      await expect(also.getByRole('listitem')).toHaveText([
        /Windows\s+Done today by Kim\./,
        /Windows\s+Done today by you\./,
      ]);
      await accessible('the plan, with extra work');
      await also
        .getByRole('button', { name: /^Undo: Windows, / })
        .first()
        .click();
      await expect(page.getByText('It’s undone.')).toBeVisible();
      await expect(also.getByRole('listitem')).toHaveCount(1);
      if (javaScriptEnabled) {
        await expect(also.getByRole('heading', { name: 'Also done' })).toBeFocused();
      }
    });
  });
}
