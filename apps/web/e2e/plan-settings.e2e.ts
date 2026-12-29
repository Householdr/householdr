import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// A head sets when plans are drafted and published (ADR-0006 §2) and how fast balances even out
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
  await expect(page.getByRole('combobox')).toHaveCount(1);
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
