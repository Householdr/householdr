import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// A head sets the day weeks start on (ADR-0006 §1), when plans are drafted and published (§2) and how fast balances even out
// (ADR-0002 §3), and the activity log shows that they did (ADR-0018 §5, clarification).

const flags = { 'sign-in': true, onboarding: true, 'plan-settings': true };

const draftChoice = 'When heads can see the draft';
const publishChoice = 'When everyone sees the plan';
const rateChoice = 'How fast balances even out';

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head chooses when plans are made and how fast balances even out', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/settings`);
      await page.getByRole('link', { name: 'Planning the week' }).click();
      await expect(page).toHaveTitle('Planning the week · Householdr');
      const chosen = (label: string) => page.getByLabel(label).locator('option:checked');
      await expect(chosen(draftChoice)).toHaveText('2 days before the week starts');
      await expect(chosen(publishChoice)).toHaveText('The day before the week starts, at 12:00');
      await expect(chosen(rateChoice)).toHaveText('Normal: over about a month');
      if (javaScriptEnabled) await expectAccessible(page);

      await page.getByLabel(draftChoice).selectOption('3 days before the week starts');
      await page.getByLabel(publishChoice).selectOption('The day before the week starts, at 18:00');
      await page.getByLabel(rateChoice).selectOption('Fast: within two or three weeks');
      await page.getByRole('button', { name: 'Save the settings' }).click();
      await expect(page.getByRole('status')).toHaveText('The settings are saved.');
      await page.reload();
      await expect(chosen(draftChoice)).toHaveText('3 days before the week starts');
      await expect(chosen(publishChoice)).toHaveText('The day before the week starts, at 18:00');
      await expect(chosen(rateChoice)).toHaveText('Fast: within two or three weeks');

      await page.goto(`/households/${id}/activity`);
      const log = page.getByRole('list', { name: 'Activity' });
      await expect(log).toContainText('You changed when the household’s plans are made.');
      await expect(log).toContainText('You changed how fast the household evens balances out.');
    });

    test('a head changes the day weeks start on, and reads which week changes (ADR-0006 §1)', async ({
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
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/start`);
      await page.getByRole('radio', { name: 'Start on Monday' }).check();
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await expect(page.getByText(/Your household has started/).first()).toBeVisible();

      await page.goto(`/households/${id}/settings/plan`);
      const day = page.getByLabel('Weeks start on');
      await expect(day.locator('option:checked')).toHaveText('Monday');
      await expect(day).toHaveAccessibleDescription(
        /^Another day makes one of the coming weeks 4 to 10 days long/,
      );
      const save = page.getByRole('button', { name: 'Save the settings' });
      await day.selectOption('Thursday');
      await save.click();
      await expect(page.getByRole('status')).toHaveText('The settings are saved.');
      await expect(day.locator('option:checked')).toHaveText('Thursday');
      await expect(day).toHaveAccessibleDescription(/^The week of .+ has 10 days, /);
      if (javaScriptEnabled) await expectAccessible(page, 'a change of start day');
      // Its plan isn't published yet, so another day replaces this one.
      await day.selectOption('Friday');
      await save.click();
      await expect(day).toHaveAccessibleDescription(/^The week of .+ has 4 days, /);

      await page.goto(`/households/${id}/activity`);
      await expect(page.getByRole('list', { name: 'Activity' })).toContainText(
        'You changed the day the household’s weeks start on.',
      );
    });
  });
}

test.describe('without JavaScript, so a page doesn’t follow the other', () => {
  test.use({ javaScriptEnabled: false });

  test('someone else’s change comes with a message, and nothing is lost (ADR-0019 §5)', async ({
    page,
    context,
    baseURL,
    accounts,
    account,
  }) => {
    await forceFlags(context, baseURL, flags);
    await accounts.addSecondFactor(account.email);
    const id = await accounts.addHousehold(account.email, 'Ash Lane');
    await accounts.addProfile(id, 'Kim');
    await signIn(page, account, `/households/${id}`);
    await page.goto(`/households/${id}/settings/plan`);
    const other = await context.newPage();
    await other.goto(`/households/${id}/settings/plan`);
    await other.getByLabel(publishChoice).selectOption('The day before the week starts, at 18:00');
    await other.getByRole('button', { name: 'Save the settings' }).click();
    await expect(other.getByRole('status')).toHaveText('The settings are saved.');

    await page.getByLabel(draftChoice).selectOption('4 days before the week starts');
    await page.getByRole('button', { name: 'Save the settings' }).click();
    await expect(page.getByRole('region', { name: 'Saving didn’t work' })).toBeFocused();
    await expect(page.getByRole('region', { name: 'The settings now' })).toContainText('18:00');
    await expect(page.getByLabel(draftChoice).locator('option:checked')).toHaveText(
      '4 days before the week starts',
    );
    await page.getByRole('button', { name: 'Save the settings' }).click();
    await expect(page.getByRole('status')).toHaveText('The settings are saved.');
  });
});

test('someone alone only chooses when they see next week’s plan (ADR-0036 §2, §3)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/settings/plan`);
  await expect(page.getByRole('combobox')).toHaveCount(2);
  await expect(page.getByLabel('Weeks start on')).toBeVisible();
  await page
    .getByLabel('When you can see next week’s plan')
    .selectOption('4 days before the week starts');
  await expect(page.getByRole('main')).not.toContainText(/draft|publish|balance|everyone/);
  await page.getByRole('button', { name: 'Save the settings' }).click();
  await expect(page.getByRole('status')).toHaveText('The settings are saved.');
});

test('without the flag, the settings don’t lead there (CODE-20)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'plan-settings': false });
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/settings`);
  await expect(page.getByRole('link', { name: 'Planning the week' })).toHaveCount(0);
  expect((await page.goto(`/households/${id}/settings/plan`))?.status()).toBe(404);
});
