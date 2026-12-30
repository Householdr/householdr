import { weekDay } from '../src/lib/intl';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { unfold } from './plan';

// "I can't today": a member says it with one tap, to the end of today or a later day of the
// week, and "I can after all"; everyone else sees only until which day (ADR-0005 §3, ADR-0018 §3).
// On the page of who is away.

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** Today in the test household, which is in Brussels, as `YYYY-MM-DD`. */
const today = () => Temporal.Now.plainDateISO('Europe/Brussels');

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member can’t today, then can after all', async ({ page, accounts, account }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim', {
        away: [String(today()), String(today().add({ days: 6 }))],
      });
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/availability`);
      const you = page.getByRole('region', { name: 'Robin (you)' });
      const form = you.getByRole('group', { name: 'Can’t today?' });
      // Today is chosen to begin with, so it is one tap (ADR-0005, Consequences).
      await expect(form.getByLabel('Until the end of')).toHaveValue(today().toString());
      if (javaScriptEnabled) await expectAccessible(page);

      await you.getByRole('button', { name: 'I can’t' }).click();
      await expect(you.getByRole('status')).toHaveText(
        'Noted. Others see until which day, never why.',
      );
      await expect(you).toContainText('Can’t today.');
      if (javaScriptEnabled) await expectAccessible(page, 'can’t today');

      await you.getByRole('button', { name: 'I can after all' }).click();
      await expect(you.getByRole('status')).toHaveText(
        'Noted: can after all. Can still be done today: Dishes.',
      );
      await expect(you).not.toContainText('Can’t today.');
      await expect(you.getByRole('button', { name: 'I can after all' })).toHaveCount(0);
      // The button left, so the focus goes to the day's field (UI-7).
      if (javaScriptEnabled) await expect(form.getByLabel('Until the end of')).toBeFocused();
    });

    test('a member can’t until a later day of the week', async ({ page, accounts, account }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/availability`);
      const you = page.getByRole('region', { name: 'Robin (you)' });
      const field = you.getByLabel('Until the end of');
      const days = await field
        .locator('option')
        .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
      // From today to the last day of the plan week, whose start the household chose.
      expect(days[0]).toBe(today().toString());
      const last = days.at(-1) ?? '';
      await field.selectOption(last);
      await you.getByRole('button', { name: 'I can’t' }).click();
      await expect(you.getByRole('status')).toHaveText(
        'Noted. Others see until which day, never why.',
      );
      await expect(you).toContainText(
        days.length === 1 ? 'Can’t today.' : `Can’t until the end of ${weekDay(last, 'en-BE')}.`,
      );
    });

    test('beside it, the last day of days away keeps its own field (UI-6)', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/availability`);
      const you = page.getByRole('region', { name: 'Robin (you)' });
      const [first, last] = [today().add({ days: 7 }), today().add({ days: 9 })].map(String);
      await you.getByLabel('First day').fill(first ?? '');
      await you.getByLabel('Last day').fill(last ?? '');
      // The other last day is still today, as nobody changed it.
      await expect(you.getByLabel('Until the end of')).toHaveValue(today().toString());
      await you.getByRole('button', { name: 'Add' }).click();
      await expect(you.getByRole('status')).toHaveText('The days away are added.');
    });
  });
}

test('another adult sees until which day, and can’t change it', async ({
  page,
  accounts,
  account,
  browser,
}, testInfo) => {
  // A head may say it for Kim, who has no account, once they have a second factor.
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.addProfile(id, 'Kim');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/availability`);
  // Whoever says it for someone without an account reads about them, not about themselves.
  const kim = page.getByRole('region', { name: 'Kim' });
  await expect(kim).toContainText('Kim won’t fall behind for that time.');
  await expect(kim).not.toContainText('You won’t');
  await page
    .getByRole('region', { name: 'Robin (you)' })
    .getByRole('button', { name: 'I can’t' })
    .click();
  await expect(page.getByRole('region', { name: 'Robin (you)' })).toContainText('Can’t today.');
  // Never for another adult (ADR-0018 §4).
  await expect(page.getByRole('region', { name: 'Alex' }).getByRole('button')).toHaveCount(0);

  const theirs = await deviceOf(browser, 'alex', flags);
  try {
    const other = await theirs.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/availability`);
    const robin = other.getByRole('region', { name: 'Robin' });
    await expect(robin).toContainText('Can’t today.');
    await expect(robin.getByRole('button')).toHaveCount(0);
    await expect(
      other
        .getByRole('region', { name: 'Alex (you)' })
        .getByRole('group', { name: 'Can’t today?' }),
    ).toBeVisible();
    await expectAccessible(other, 'another adult’s view');
  } finally {
    await theirs.close();
  }
});

test('what the member can no longer do this week goes to someone else (ADR-0005 §3)', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  // Robin has every task of this week's plan; Alex's share comes back once it is published.
  await accounts.setShare(id, alex.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  await accounts.setShare(id, alex.email, 100);

  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/availability`);
  const you = page.getByRole('region', { name: 'Robin (you)' });
  const field = you.getByLabel('Until the end of');
  const last = await field.locator('option').last().getAttribute('value');
  await field.selectOption(last ?? '');
  await you.getByRole('button', { name: 'I can’t' }).click();
  await expect(you.getByRole('status')).toHaveText('Noted. Others see until which day, never why.');

  await page.goto(`/households/${id}/plan`);
  const week = page.getByRole('region', { name: /^This week: / });
  await expect(week.getByRole('region', { name: 'Robin (you)' })).toContainText(
    'Nothing for you this week.',
  );
  await unfold(week.getByRole('region', { name: 'Alex' }));
  const theirs = week.getByRole('region', { name: 'Alex' }).getByRole('listitem');
  await expect(theirs).not.toHaveCount(0);
  await expect(
    theirs.filter({ hasText: 'It went to Alex when the person who had it couldn’t any more.' }),
  ).toHaveCount(await theirs.count());
  await expectAccessible(page, 're-allocated');
});

test.describe('tasks that come every day belong to their day (ADR-0038)', () => {
  /** Ash Lane: Robin, its head with two factors, and Alex, with the dishes every day. */
  const household = async (
    { accounts, account }: Pick<Parameters<Parameters<typeof test>[2]>[0], 'accounts' | 'account'>,
    alexEmail: string,
  ) => {
    await accounts.addSecondFactor(account.email);
    const id = await accounts.addHousehold(account.email, 'Ash Lane');
    const alex = { email: alexEmail, password: account.password };
    await accounts.add(alex);
    await accounts.addMember(alex.email, id, 'Alex');
    await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
    return { id, alex };
  };

  test('“I can’t today” gives today’s to someone else, and leaves the other days’', async ({
    page,
    accounts,
    account,
  }, testInfo) => {
    const { id, alex } = await household(
      { accounts, account },
      `${testInfo.testId}-alex@example.org`,
    );
    // Robin has all of this week's plan; Alex's share comes back once it is published.
    await accounts.setShare(id, alex.email, 0);
    await accounts.publishThisWeek(id);
    await accounts.setShare(id, alex.email, 100);
    await signIn(page, account, `/households/${id}`);
    await page.goto(`/households/${id}/availability`);
    const you = page.getByRole('region', { name: 'Robin (you)' });
    const daysLeft = await you.getByLabel('Until the end of').locator('option').count();
    await you.getByRole('button', { name: 'I can’t' }).click();
    await expect(you.getByRole('status')).toHaveText(
      'Noted. Others see until which day, never why.',
    );

    await page.goto(`/households/${id}/plan`);
    const week = page.getByRole('region', { name: /^This week: / });
    await unfold(week.getByRole('region', { name: 'Alex' }));
    const theirs = week.getByRole('region', { name: 'Alex' }).getByRole('listitem');
    await expect(theirs).toHaveCount(1);
    await expect(theirs.getByText('Today', { exact: true })).toBeVisible();
    await expect(theirs).toContainText(
      'It went to Alex when the person who had it couldn’t any more.',
    );
    // On a Sunday, today's was the last.
    const yours = week.getByRole('region', { name: 'Robin (you)' }).getByRole('listitem');
    await expect(yours).toHaveCount(daysLeft - 1);
  });

  test('Wednesday’s goes to someone who isn’t away on Wednesday', async ({
    page,
    accounts,
    account,
  }, testInfo) => {
    const { id } = await household({ accounts, account }, `${testInfo.testId}-alex@example.org`);
    const monday = Temporal.PlainDate.from(await accounts.draftNextWeek(id));
    const wednesday = monday.add({ days: 2 }).toString();
    await accounts.absent(id, account.email, wednesday, wednesday);
    await signIn(page, account, `/households/${id}`);
    await page.goto(`/households/${id}/plan`);
    const week = page.getByRole('region', { name: /^Next week: / });
    await week.getByRole('button', { name: 'Draft it again' }).click();
    await expect(week.getByRole('status')).toHaveText(
      'The draft is made again, with everyone in the household.',
    );
    await unfold(week.getByRole('region', { name: 'Alex' }));
    const only = week
      .getByRole('region', { name: 'Alex' })
      .getByRole('listitem')
      .filter({ hasText: 'Alex was the only one who could do it then.' });
    await expect(only).toHaveCount(1);
    await expect(only.getByText('Wednesday', { exact: true })).toBeVisible();
  });
});
