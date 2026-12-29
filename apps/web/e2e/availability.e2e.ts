import type { Page } from '@playwright/test';
import { calendarDay, calendarDays } from '../src/lib/intl';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// Who is away when: members plan their days away, heads plan them for profiles without an
// account, and everyone else sees only the dates (ADR-0005 §2, ADR-0018 §3–§4).

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** The day `days` from today in the test household, which is in Brussels, as `YYYY-MM-DD`. */
const fromToday = (days: number) =>
  Temporal.Now.plainDateISO('Europe/Brussels').add({ days }).toString();

/**
 * The days as the page writes them for the test accounts: in English, with Belgium's conventions
 * (ADR-0008 §6, clarification).
 */
const shown = (first: string, last: string) =>
  new RegExp(
    `First day\\s*${calendarDay(first, 'en-BE')}\\s*Last day\\s*${calendarDay(last, 'en-BE')}`,
  );

/** Opens the page of who is away from the household's page. */
async function openAvailability(page: Page, household: string) {
  await page.getByRole('link', { name: 'Who’s away' }).click();
  await expect(page).toHaveURL(`/households/${household}/availability`);
  await expect(page).toHaveTitle('Who’s away · Householdr');
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member plans days away, sees them, and removes them', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await signIn(page, account, `/households/${id}`);
      await openAvailability(page, id);
      const you = page.getByRole('region', { name: 'Robin (you)' });
      await expect(you).toContainText('No days away planned.');
      if (javaScriptEnabled) await expectAccessible(page);

      const [first, last] = [fromToday(7), fromToday(9)];
      await you.getByLabel('First day').fill(first);
      await you.getByLabel('Last day').fill(last);
      await you.getByRole('button', { name: 'Add' }).click();
      await expect(you.getByRole('status')).toHaveText('The days away are added.');
      const days = you.getByRole('list', { name: 'Robin (you)' }).getByRole('listitem');
      await expect(days).toHaveText([shown(first, last)]);
      // Each day is machine-readable too (UI-1).
      await expect(days.locator('time').first()).toHaveAttribute('datetime', first);
      await expect(days.locator('time').last()).toHaveAttribute('datetime', last);
      await expect(you.getByLabel('First day')).toHaveValue('');
      await expect(you.getByLabel('Last day')).toHaveValue('');
      if (javaScriptEnabled) await expectAccessible(page, 'days added');

      await days.getByRole('button', { name: 'Remove' }).click();
      await expect(you.getByRole('status')).toHaveText('The days away are removed.');
      await expect(you).toContainText('No days away planned.');
      // The button left with the days, so the focus goes to whose days they were (UI-7).
      if (javaScriptEnabled) await expect(you.getByRole('heading')).toBeFocused();
    });

    test('a head marks the whole household away, and removes it', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await signIn(page, account, `/households/${id}`);
      await openAvailability(page, id);
      const household = page.getByRole('region', { name: 'The whole household' });
      await expect(household).toContainText('No time away together planned.');
      const [first, last] = [fromToday(30), fromToday(37)];
      await household.getByLabel('First day').fill(first);
      await household.getByLabel('Last day').fill(last);
      await household.getByRole('button', { name: 'Add' }).click();
      await expect(household.getByRole('status')).toHaveText('The days away are added.');
      const days = household
        .getByRole('list', { name: 'The whole household' })
        .getByRole('listitem');
      await expect(days).toHaveText([shown(first, last)]);
      // Robin's own days are another matter.
      await expect(page.getByRole('region', { name: 'Robin (you)' })).toContainText(
        'No days away planned.',
      );
      if (javaScriptEnabled) await expectAccessible(page, 'household away');

      await days.getByRole('button', { name: 'Remove' }).click();
      await expect(household.getByRole('status')).toHaveText('The days away are removed.');
      await expect(household).toContainText('No time away together planned.');
      if (javaScriptEnabled) await expect(household.getByRole('heading')).toBeFocused();
    });

    test('says what stays in the plan already made, with a link to it (ADR-0005 §2)', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      // More of them than Kim can have alone, whatever day it is.
      for (const name of ['Dishes', 'Vacuum', 'Laundry', 'Ironing']) {
        await accounts.addTask(id, { name, duration: 30, frequency: 'weekly' });
      }
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await openAvailability(page, id);
      const you = page.getByRole('region', { name: 'Robin (you)' });
      await you.getByLabel('First day').fill(fromToday(0));
      await you.getByLabel('Last day').fill(fromToday(7));
      await you.getByRole('button', { name: 'Add' }).click();
      const status = you.getByRole('status');
      await expect(status).toContainText('The plan that is already made stays as it is.');
      await expect(status).toContainText(/These tasks fall while you’re away and stay yours: \w+/);
      if (javaScriptEnabled) await expectAccessible(page, 'days away in the plan');
      await status.getByRole('link', { name: 'Go to the plan' }).click();
      await expect(page).toHaveURL(`/households/${id}/plan`);
    });

    test('tells heads that days away changed after a draft was made', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      const week = await accounts.draftNextWeek(id);
      const last = Temporal.PlainDate.from(week).add({ days: 6 }).toString();
      await signIn(page, account, `/households/${id}`);
      await openAvailability(page, id);
      const changed = page.getByText(
        `Days away changed after the draft for ${calendarDays(week, last, 'en-BE')} was made. You can draft it again.`,
      );
      await expect(changed).toHaveCount(0);
      const kim = page.getByRole('region', { name: 'Kim' });
      await kim.getByLabel('First day').fill(week);
      await kim.getByLabel('Last day').fill(last);
      await kim.getByRole('button', { name: 'Add' }).click();
      // Next to the days first, and on the page from then on.
      await expect(kim.getByRole('status')).toContainText('Days away changed after the draft');
      await expect(changed).toHaveCount(1);
      await page.goto(`/households/${id}/availability`);
      await expect(changed).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'a draft made before');
      await page.getByRole('link', { name: 'Go to the plan' }).click();
      // Said there as well, beside the button that does it.
      const redraft = page.getByRole('button', { name: 'Draft it again' });
      await expect(redraft).toHaveAccessibleDescription(/^Days away changed after the draft for /);
      await expect(changed).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'a draft made before, in the plan');
      await redraft.click();
      await expect(page.getByText('The draft is made again')).toBeVisible();
      await expect(changed).toHaveCount(0);
      await page.goto(`/households/${id}/availability`);
      await expect(changed).toHaveCount(0);
    });

    test('says when the days won’t do, and keeps them', async ({ page, accounts, account }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await signIn(page, account, `/households/${id}`);
      await openAvailability(page, id);
      const you = page.getByRole('region', { name: 'Robin (you)' });
      // A last day before the first gets past the browser's checks, not the server's (CODE-12).
      const [first, last] = [fromToday(9), fromToday(7)];
      await you.getByLabel('First day').fill(first);
      await you.getByLabel('Last day').fill(last);
      await you.getByRole('button', { name: 'Add' }).click();
      const summary = page.getByRole('region', { name: 'Adding the days away didn’t work' });
      await expect(summary).toBeFocused();
      const problem = 'Choose a last day on or after the first day, up to a year from now.';
      const link = summary.getByRole('link', { name: problem });
      await expect(link).toHaveAttribute('href', /^#last-day-/);
      const lastDay = you.getByLabel('Last day');
      await expect(lastDay).toHaveAttribute('aria-invalid', 'true');
      await expect(lastDay).toHaveAccessibleDescription(problem);
      await expect(you.getByLabel('First day')).not.toHaveAttribute('aria-invalid');
      await expect(you.getByLabel('First day')).toHaveValue(first);
      await expect(lastDay).toHaveValue(last);
      await expect(you).toContainText('No days away planned.');
      if (javaScriptEnabled) await expectAccessible(page, 'days refused');
    });

    test('a head plans for an adult without an account; another adult sees only the dates', async ({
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

      // The head adds Sam, who has no account, and plans Sam's days away (ADR-0018 §4).
      await signIn(page, account, `/households/${id}`);
      const form = page.getByRole('region', { name: 'Add an adult' });
      await form.getByLabel('Name').fill('Sam');
      await form.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(page.getByRole('status')).toContainText('Sam is added.');
      await openAvailability(page, id);
      const regions = page.getByRole('region');
      await expect(regions.getByRole('heading', { level: 2 })).toHaveText([
        'The whole household',
        'Robin (you)',
        'Alex',
        'Sam',
      ]);
      // Never for another adult with an account.
      const plan = page.getByRole('group', { name: 'Plan days away' });
      await expect(page.getByRole('region', { name: 'Alex' }).getByRole('group')).toHaveCount(0);
      await expect(plan).toHaveCount(2);
      const sam = page.getByRole('region', { name: 'Sam' });
      const [first, last] = [fromToday(3), fromToday(5)];
      await sam.getByLabel('First day').fill(first);
      await sam.getByLabel('Last day').fill(last);
      await sam.getByRole('button', { name: 'Add' }).click();
      await expect(sam.getByRole('status')).toHaveText('The days away are added.');
      const dates = sam.getByRole('list', { name: 'Sam' }).getByRole('listitem');
      await expect(dates).toHaveText([shown(first, last)]);
      // And the whole household is away for a weekend (ADR-0005 §5).
      const household = page.getByRole('region', { name: 'The whole household' });
      const [together, back] = [fromToday(20), fromToday(22)];
      await household.getByLabel('First day').fill(together);
      await household.getByLabel('Last day').fill(back);
      await household.getByRole('button', { name: 'Add' }).click();
      await expect(household.getByRole('status')).toHaveText('The days away are added.');

      // Alex, on a device of their own, sees that Sam is away, and when: nothing more.
      const theirs = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      try {
        const other = await theirs.newPage();
        await signIn(other, alex, `/households/${id}`);
        await openAvailability(other, id);
        const samForAlex = other.getByRole('region', { name: 'Sam' });
        await expect(samForAlex.getByRole('listitem')).toHaveText([shown(first, last)]);
        await expect(samForAlex.getByRole('button')).toHaveCount(0);
        await expect(samForAlex.getByRole('group')).toHaveCount(0);
        // The household's time away too, which only heads plan.
        const householdForAlex = other.getByRole('region', { name: 'The whole household' });
        await expect(householdForAlex.getByRole('listitem')).toHaveText([shown(together, back)]);
        await expect(householdForAlex.getByRole('button')).toHaveCount(0);
        await expect(householdForAlex.getByRole('group')).toHaveCount(0);
        await expect(other.getByRole('region', { name: 'Robin' }).getByRole('group')).toHaveCount(
          0,
        );
        await expect(
          other.getByRole('region', { name: 'Alex (you)' }).getByRole('group', {
            name: 'Plan days away',
          }),
        ).toBeVisible();
        if (javaScriptEnabled) await expectAccessible(other, 'another adult’s view');
      } finally {
        await theirs.close();
      }
    });
  });
}
