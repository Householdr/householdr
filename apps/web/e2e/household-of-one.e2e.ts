import type { Page } from '@playwright/test';
import {
  expect,
  expectAccessible,
  forceFlags,
  openMember,
  openSetting,
  signIn,
  test,
} from './fixtures';

// A household of one (ADR-0036): its pages leave out what is only about dividing, until someone
// joins.

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** Removes Kim, whose profile has nothing to keep, so that the head lives alone. */
const removeKim = async (page: Page, household: string) => {
  await page.goto(`/households/${household}`);
  await openMember(page, 'Kim');
  await page.getByRole('link', { name: 'Remove Kim' }).click();
  await page.getByRole('button', { name: 'Remove Kim' }).click();
  await expect(page).toHaveURL(new RegExp(`/households/${household}(\\?|$)`));
};

/** Checks that nothing scrolls sideways at 320 px, also with text at 200% (UI-16). */
const expectFits = async (page: Page) => {
  const before = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 800 });
  for (const size of ['200%', '100%']) {
    const [scroll, client] = await page.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      return [root.scrollWidth, root.clientWidth];
    }, size);
    expect(scroll, `text at ${size}`).toBe(client);
  }
  if (before) await page.setViewportSize(before);
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('someone alone starts now and has their plan at once, with nothing to publish (§3)', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/start`);
      await expect(page.getByRole('radio', { name: 'Start now' })).toHaveAccessibleDescription(
        /^This week is planned right away, from today to .+\. Tasks due before today are left out\.$/,
      );
      await expect(page.getByRole('main')).not.toContainText(/draft|fairly|publish/);
      await expectFits(page);
      if (javaScriptEnabled) await expectAccessible(page, 'start, alone');
      await page.getByRole('button', { name: 'Start', exact: true }).click();

      await expect(page).toHaveURL(`/households/${id}/plan`);
      const week = page.getByRole('region', { name: /^This week: / });
      const dishes = week.getByRole('listitem').first();
      await expect(dishes).toContainText('Dishes');
      // Neither points, nor why, nor giving it to anyone (§2).
      await expect(page.getByRole('main')).not.toContainText(/draft|Who does what|Points|Why/);
      await expect(page.getByRole('button', { name: 'Publish now' })).toHaveCount(0);
      await expect(dishes.getByRole('group')).toHaveCount(0);
      await expect(dishes.getByText(/someone else/i)).toHaveCount(0);

      await dishes.getByRole('checkbox').click();
      await expect(dishes.getByRole('checkbox')).toBeChecked();
      await expect(dishes.getByText(/^Done today at \d/)).not.toContainText('by');
      await expectFits(page);
      if (javaScriptEnabled) await expectAccessible(page, 'this week, alone');
    });

    test('next week can be planned again, and is a draft to publish once someone joins (§3, §5)', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
      const monday = await accounts.draftNextWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/plan`);
      const week = page.getByRole('region', { name: /^Next week: / });
      await expect(week.getByRole('listitem')).toHaveCount(1);
      await expect(page.getByRole('main')).not.toContainText(/draft|publish/i);

      // Away on its first day: said beside the button that plans it again (ADR-0005 §2).
      const again = week.getByRole('button', { name: 'Plan it again' });
      const changed = /^Your days away changed after the plan for .+ You can plan it again\.$/;
      await expect(week.getByText(changed)).toHaveCount(0);
      await page.goto(`/households/${id}/availability`);
      const away = page
        .locator('form')
        .filter({ has: page.getByRole('group', { name: 'Plan days away' }) });
      await away.getByLabel('First day').fill(monday);
      await away.getByLabel('Last day').fill(monday);
      await away.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(page.getByText('The days away are added.')).toBeVisible();
      await page.goto(`/households/${id}/plan`);
      await expect(again).toHaveAccessibleDescription(changed);
      await expectFits(page);

      await accounts.addTask(id, { name: 'Bathroom', duration: 40, frequency: 'weekly' });
      await again.click();
      await expect(week.getByRole('status')).toHaveText('The week is planned again.');
      await expect(week.getByText(changed)).toHaveCount(0);
      await expect(week.getByRole('listitem')).toHaveCount(2);
      await expectFits(page);
      if (javaScriptEnabled) await expectAccessible(page, 'next week, alone');

      await accounts.addProfile(id, 'Kim');
      await page.reload();
      await expect(week.getByText(/^This is a draft\./)).toBeVisible();
      await expect(week.getByRole('button', { name: 'Publish now' })).toBeVisible();
    });
  });
}

test('the pages of someone alone leave out what is about dividing, until someone joins (§2, §5)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Windows', duration: 30, frequency: 'monthly' });
  await accounts.draftNextWeek(id);
  await signIn(page, account, `/households/${id}`);
  const dividing = ['Balances', 'Shares', 'What’s hard for you'];
  for (const name of dividing) await expect(page.getByRole('link', { name })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'What’s hard for you' })).toHaveCount(0);
  await expect(page.getByRole('main').locator('summary').filter({ hasText: 'Add' })).toBeVisible();
  await expectFits(page);
  await expectAccessible(page, 'the household, alone');
  // An address kept from before leads to the household.
  await page.goto(`/households/${id}/balances`);
  await expect(page).toHaveURL(`/households/${id}`);

  await accounts.addProfile(id, 'Kim');
  await page.reload();
  for (const name of dividing) {
    await expect(page.getByRole('link', { name }).first()).toBeVisible();
  }
  await expect(page.getByRole('heading', { name: 'What’s hard for you' })).toBeVisible();
});

test('a task saved by someone alone keeps how hard it is and who it is for (§2)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  const openTask = async (name: string) => {
    await page.goto(`/households/${id}/tasks`);
    await page.getByRole('link', { name, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  };
  const save = async () => {
    await page.getByRole('button', { name: 'Save the task' }).click();
    await expect(page.getByRole('status')).toHaveText('The task is saved.');
  };
  const who = page.getByRole('group', { name: 'Who does it' });
  const hard = page.getByLabel('How hard it is for your household', { exact: true });

  // As set before they lived alone.
  await accounts.addProfile(id, 'Kim');
  await signIn(page, account, `/households/${id}`);
  await openTask('Vacuum');
  await openSetting(page, 'How hard it is for your household');
  await hard.fill('1.5');
  await openSetting(page, 'Who does it');
  await who.getByLabel('Robin').selectOption('Never theirs');
  await save();

  await removeKim(page, id);
  await openTask('Vacuum');
  await expect(who).toHaveCount(0);
  await expect(hard).toHaveCount(0);
  await expectFits(page);
  await expectAccessible(page, 'a task, alone');
  await page.getByLabel('What needs doing', { exact: true }).fill('Vacuum the stairs');
  await save();

  await accounts.addProfile(id, 'Kim');
  await openTask('Vacuum the stairs');
  // As the account's conventions write it.
  await expect(hard).toHaveValue('1,5');
  await openSetting(page, 'Who does it');
  await expect(who.getByLabel('Robin')).toHaveValue('excluded');
});

test('someone alone sets up without choosing who does what (§2)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await signIn(page, account, `/households/${id}`);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.goto(`/households/${id}/tasks`);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page).toHaveURL(`/households/${id}/start`);
  await expect(page.getByText('Step 7 of 7')).toBeVisible();
  await page.getByRole('link', { name: 'Back to the previous step' }).click();
  await expect(page).toHaveURL(`/households/${id}/tasks`);
});

/** Plans days away in the form named `form`, that many days from now. */
const planAway = async (page: Page, form: string, from: number, to: number) => {
  const today = Temporal.Now.plainDateISO('Europe/Brussels');
  const fields = page.locator('form').filter({ has: page.getByRole('group', { name: form }) });
  await fields.getByLabel('First day').fill(today.add({ days: from }).toString());
  await fields.getByLabel('Last day').fill(today.add({ days: to }).toString());
  await fields.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('The days away are added.')).toBeVisible();
};

test('someone alone plans time away in one list, with the household’s from before (§2)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  // As planned for everyone before they lived alone.
  await accounts.addProfile(id, 'Kim');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/availability`);
  await planAway(page, 'Plan time away together', 20, 25);

  await removeKim(page, id);
  await page.getByRole('link', { name: 'Time away' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Time away');
  await planAway(page, 'Plan days away', 10, 12);
  const days = page.getByRole('list', { name: 'Planned' }).getByRole('listitem');
  await expect(days).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'I can’t' })).toHaveCount(0);
  await expect(page.getByRole('main')).not.toContainText(/Everyone|together|usually here/);
  await expectFits(page);
  await expectAccessible(page, 'time away, alone');

  // By first day: their own, then the household's from before.
  for (const left of [1, 0]) {
    await days.last().getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByText('The days away are removed.')).toBeVisible();
    await expect(days).toHaveCount(left);
  }
  await expect(page.getByText('No days away planned.')).toBeVisible();

  // What they plan alone is their own, once someone joins (§2, clarification).
  await planAway(page, 'Plan days away', 10, 12);
  await accounts.addProfile(id, 'Kim');
  await page.reload();
  await expect(page.getByRole('list', { name: /\(you\)$/ }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('list', { name: 'The whole household' })).toHaveCount(0);
});

test('someone alone reads nothing of others when setting up or leaving (§2)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await expect(page.getByText('If you live alone, just continue.')).toBeVisible();
  const stepDown = page.getByRole('link', { name: 'Step down as head' });
  const leave = page.getByRole('link', { name: 'Leave the household' });
  await expect(leave).toBeVisible();
  await expect(stepDown).toHaveCount(0);

  await leave.click();
  await expect(
    page.getByText('You’re the only member of this household, so leaving closes it'),
  ).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(/other members|only adult/);
  await expectFits(page);
  await expectAccessible(page, 'leaving, alone');

  // With someone else, it is said as in any household (§5).
  await accounts.addProfile(id, 'Kim');
  await page.reload();
  await expect(page.getByText('You’re the only adult with an account')).toBeVisible();
  await page.getByRole('link', { name: 'Back to the household' }).click();
  await expect(stepDown).toBeVisible();
  await expect(page.getByText('If you live alone')).toHaveCount(0);
});

test('someone alone plans time away without two factors too (§2, TEST-4)', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/availability`);
  await planAway(page, 'Plan days away', 10, 12);
  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('No days away planned.')).toBeVisible();
  await page.getByRole('link', { name: 'Back to the household' }).click();
  await expect(page).toHaveURL(`/households/${id}`);
});

test('someone alone reads nothing of others when deleting the household or sorting areas (§2)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/delete`);
  await expect(page.getByRole('button', { name: 'Delete the household' })).toBeVisible();
  await expect(page.getByText('Your own account stays.')).toBeVisible();
  await expect(page.getByText('For 14 days after that, you can restore it')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(
    /every member|its heads|other heads|Other members/,
  );
  await expectAccessible(page, 'deleting the household, alone');
  await page.goto(`/households/${id}/tasks/areas`);
  await expect(page.getByText('Areas group the tasks')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('who does what');
});

test('someone alone tells the buttons to delete former members’ profiles apart (UI-7)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  for (const name of ['Kim', 'Sam']) await accounts.addProfile(id, name);
  // Started, so their records stay for the household's history.
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  for (const name of ['Kim', 'Sam']) {
    await openMember(page, name);
    await page.getByRole('link', { name: `Remove ${name}` }).click();
    await page.getByRole('button', { name: `Remove ${name}` }).click();
    await expect(page).toHaveURL(`/households/${id}?removed`);
  }
  const former = page.getByRole('region', { name: 'Former members' });
  for (const place of ['1 of 2', '2 of 2']) {
    const name = `Delete this former member’s profile (${place})`;
    await expect(former.getByRole('link', { name, exact: true })).toBeVisible();
  }
  // Nothing says who they were (ADR-0018 §2).
  await expect(former).not.toContainText(/Kim|Sam/);
  await expectAccessible(page, 'two former members');
});
