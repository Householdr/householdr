import type { TestInfo } from '@playwright/test';
import type { TestAccount } from '@householdr/auth/testing';
import { calendarDays } from '../src/lib/intl';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// Every member's balance and what each settled week changed it by, which every member sees
// (ADR-0002 §6), once a week is over and settled (§1, §7). The test helper plans last week, has the
// members it names do their tasks, and settles it.

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/**
 * Ash Lane, whose head Robin is the test's account, with Alex, an adult with an account. Last
 * week's plan had dishes every day and the bins once, 20 minutes each, half for each of them:
 * Robin did all of theirs and Alex none, so it settled Robin at 0 and Alex at −80 points, or with
 * `owedByDone` at +40 and −40.
 */
const household = async (
  accounts: Parameters<Parameters<typeof test>[2]>[0]['accounts'],
  account: TestAccount,
  testInfo: TestInfo,
  owedByDone = false,
) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  const week = await accounts.settleLastWeek(id, {
    tasks: [
      { name: 'Dishes', duration: 20, frequency: 'daily' },
      { name: 'Bins', duration: 20, frequency: 'weekly' },
    ],
    doneBy: [account.email],
    owedByDone,
  });
  return { id, alex, week };
};

/**
 * The days of the week starting on `start`, as the page writes them: in English with the test
 * accounts' Belgian conventions (ADR-0008 §6).
 */
const daysOf = (start: string) =>
  calendarDays(start, Temporal.PlainDate.from(start).add({ days: 6 }).toString(), 'en-BE');

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('every member sees every balance and its history once a week is settled', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex, week } = await household(accounts, account, testInfo);
      await signIn(page, account, `/households/${id}`);
      await page.getByRole('link', { name: 'Balances', exact: true }).click();
      await expect(page).toHaveURL(`/households/${id}/balances`);
      await expect(page.getByRole('heading', { level: 1, name: 'Balances' })).toBeVisible();
      const main = page.getByRole('main');
      await expect(main).toContainText('Positive means ahead of their fair portion');
      await expect(main).toContainText(
        'This household evens them out at a normal pace: over about a month.',
      );

      const robin = page.getByRole('region', { name: 'Robin (you)' });
      await expect(robin.getByRole('paragraph').first()).toHaveText('0 points');
      const theirs = page.getByRole('region', { name: 'Alex', exact: true });
      await expect(theirs.getByRole('paragraph').first()).toHaveText('-80 points');
      // What the week changed it by, and nothing else: no share, no task, no points owed.
      const history = theirs.getByRole('table', { name: 'What changed it' });
      await expect(history.getByRole('columnheader')).toHaveText(['When', 'Change']);
      await expect(history.getByRole('row')).toHaveCount(2);
      await expect(history.getByRole('row').nth(1).getByRole('cell')).toHaveText([
        daysOf(week),
        '-80 points',
      ]);
      await expect(robin.getByRole('row').nth(1).getByRole('cell')).toHaveText([
        daysOf(week),
        '0 points',
      ]);
      if (javaScriptEnabled) await expectAccessible(page, 'balances, as a head sees them');

      // Alex sees the same, with "you" for themselves (ADR-0012 §3).
      const device = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      try {
        const other = await device.newPage();
        await signIn(other, alex, `/households/${id}`);
        await other.goto(`/households/${id}/balances`);
        const own = other.getByRole('region', { name: 'Alex (you)' });
        await expect(own.getByRole('paragraph').first()).toHaveText('-80 points');
        await expect(
          other.getByRole('region', { name: 'Robin', exact: true }).getByRole('paragraph').first(),
        ).toHaveText('0 points');
        if (javaScriptEnabled)
          await expectAccessible(other, 'balances, as another member sees them');
      } finally {
        await device.close();
      }
    });
  });
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head corrects a balance, which everyone sees with who, what and why', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex } = await household(accounts, account, testInfo);
      const accessible = async (on: typeof page, state: string) => {
        if (javaScriptEnabled) await expectAccessible(on, state);
      };
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/balances`);
      await accessible(page, 'balances, with links to correct them');
      await page.getByRole('link', { name: 'Correct Alex’s balance' }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'Correct Alex’s balance' }),
      ).toBeVisible();
      const main = page.getByRole('main');
      await expect(main).toContainText('The balance is -80 points now.');
      await accessible(page, 'the correction to fill in');

      // The server refuses too many points, also when the browser doesn't check.
      await page.getByRole('radio', { name: 'Add points' }).check();
      await page.getByRole('radio', { name: 'Work that wasn’t logged' }).check();
      const points = page.getByRole('spinbutton', { name: 'How many points' });
      await points.fill('5000');
      const next = page.getByRole('button', { name: 'See what it changes' });
      if (javaScriptEnabled) {
        await page
          .getByRole('main')
          .locator('form')
          .evaluate((form: HTMLFormElement) => {
            form.noValidate = true;
          });
        await next.click();
        const summary = page.getByRole('region', { name: 'The balance isn’t corrected yet' });
        await expect(summary).toBeFocused();
        await summary.getByRole('link', { name: 'Enter a whole number from 1 to 500.' }).click();
        await expect(points).toBeFocused();
        await expect(points).toHaveValue('5000');
        await expect(page.getByRole('radio', { name: 'Add points' })).toBeChecked();
        await accessible(page, 'a correction refused');
      }

      await points.fill('40');
      await next.click();
      const check = page.getByRole('region', { name: 'Is this right?' });
      await expect(check).toBeFocused();
      await expect(check.getByRole('definition')).toHaveText([
        '-80 points',
        '+40 points',
        '-40 points',
        'Work that wasn’t logged',
      ]);
      await accessible(page, 'the correction to confirm');

      // Back to the form, as it was filled in.
      await page.getByRole('button', { name: 'Change something' }).click();
      await expect(points).toHaveValue('40');
      await points.fill('60');
      await next.click();
      await page.getByRole('button', { name: 'Correct the balance' }).click();
      await expect(page).toHaveURL(`/households/${id}/balances?corrected`);
      await expect(page.getByRole('status')).toHaveText('The balance is corrected.');
      const theirs = page.getByRole('region', { name: 'Alex', exact: true });
      await expect(theirs.getByRole('paragraph').first()).toHaveText('-20 points');
      const cells = theirs.getByRole('row').nth(1).getByRole('cell');
      await expect(cells.first()).toContainText('Corrected by you');
      await expect(cells.first()).toContainText('Work that wasn’t logged');
      await expect(cells.last()).toHaveText('+60 points');
      await accessible(page, 'balances, with a correction');

      // Alex sees it too, also in the activity log, and can't correct anything.
      const device = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      try {
        const other = await device.newPage();
        await signIn(other, alex, `/households/${id}`);
        await other.goto(`/households/${id}/balances`);
        const own = other.getByRole('region', { name: 'Alex (you)' });
        await expect(own.getByRole('row').nth(1)).toContainText('Corrected by Robin');
        await expect(other.getByRole('link', { name: /^Correct/ })).toHaveCount(0);
        const correcting = await other.goto(page.url().replace(/\?.*/, `/${id}`));
        expect(correcting?.status()).toBe(403);
        await other.goto(`/households/${id}/activity`);
        await expect(other.getByRole('main')).toContainText('Robin corrected your balance.');
      } finally {
        await device.close();
      }
    });
  });
}

test('correcting a balance fits 320 px, also with text at 200% (UI-16)', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await household(accounts, account, testInfo);
  await page.setViewportSize({ width: 320, height: 800 });
  const expectFit = async (state: string) => {
    for (const size of ['200%', '100%']) {
      const { scrollWidth, clientWidth } = await page.evaluate((fontSize) => {
        const root = document.documentElement;
        root.style.fontSize = fontSize;
        return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
      }, size);
      expect(scrollWidth, `${state}, text at ${size}`).toBe(clientWidth);
    }
  };
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/balances`);
  await page.getByRole('link', { name: 'Correct Alex’s balance' }).click();
  // With the keyboard alone (UI-7).
  await page.getByRole('radio', { name: 'Take points off' }).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  await page.keyboard.type('500');
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowUp');
  await expect(
    page.getByRole('radio', { name: 'Putting an earlier correction right' }),
  ).toBeChecked();
  await expectFit('form');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Is this right?' })).toBeFocused();
  await expectFit('check');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`/households/${id}/balances?corrected`);
  await expect(page.getByRole('status')).toHaveText('The balance is corrected.');
  await expectFit('history');
});

test('a member who left keeps their frozen balance, after the members’, as they chose', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id, alex, week } = await household(accounts, account, testInfo);
  // Alex leaves, choosing to appear under their name (ADR-0018 §2, clarification).
  await signIn(page, alex, `/households/${id}`);
  await page.goto(`/households/${id}/leave`);
  await page.getByRole('radio', { name: 'Under your name, Alex' }).check();
  await page.getByRole('button', { name: 'Leave the household' }).click();
  await expect(page).toHaveURL('/?left');

  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/balances`);
  const former = page.getByRole('region', { name: 'Former members' });
  await expect(former).toContainText('The balances of those who left stay as they were');
  const theirs = former.getByRole('region', { name: 'Alex', exact: true });
  await expect(theirs.getByRole('heading', { level: 3 })).toHaveText('Alex');
  await expect(theirs.getByRole('paragraph').first()).toHaveText('-80 points');
  await expect(theirs.getByRole('row').nth(1).getByRole('cell')).toHaveText([
    daysOf(week),
    '-80 points',
  ]);
  // Not among the members any more.
  await expect(page.getByRole('heading', { level: 2, name: 'Alex' })).toHaveCount(0);
  await expectAccessible(page, 'with a former member');
});

test('says that together the balances come to zero, once owed by what was done (ADR-0040 §2)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}, testInfo) => {
  const { id } = await household(accounts, account, testInfo, true);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/balances`);
  const sentence = page.getByText('Together, the balances come to zero.');
  await expect(page.getByRole('heading', { level: 1, name: 'Balances' })).toBeVisible();
  await expect(sentence).toHaveCount(0);

  await forceFlags(context, baseURL, { ...flags, 'owed-by-done': true });
  await page.reload();
  await expect(sentence).toBeVisible();
  const balanceOf = (name: string) =>
    page.getByRole('region', { name, exact: true }).getByRole('paragraph').first();
  await expect(balanceOf('Robin (you)')).toHaveText('+40 points');
  await expect(balanceOf('Alex')).toHaveText('-40 points');
  await expectAccessible(page, 'balances that come to zero');
  // At 320 px, also with text at 200%, all of it stays on the screen (UI-16).
  await page.setViewportSize({ width: 320, height: 800 });
  for (const size of ['200%', '100%']) {
    await page.evaluate((fontSize) => {
      document.documentElement.style.fontSize = fontSize;
    }, size);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  }
});

test('a household with no week settled yet shows 0 for everyone, and says why', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/balances`);
  const robin = page.getByRole('region', { name: 'Robin (you)' });
  await expect(robin.getByRole('paragraph').first()).toHaveText('0 points');
  await expect(robin).toContainText('Nothing yet: a week counts once it’s over.');
  await expect(robin.getByRole('table')).toHaveCount(0);
  await expectAccessible(page, 'no week settled yet');
});

test('a household’s balances are not found for anyone outside it', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const other = { email: `${testInfo.testId}-other@example.org`, password: account.password };
  await accounts.add(other);
  const theirs = await accounts.addHousehold(other.email, 'Cedar Row');
  await signIn(page, account, '/');
  expect((await page.goto(`/households/${theirs}/balances`))?.status()).toBe(404);
});
