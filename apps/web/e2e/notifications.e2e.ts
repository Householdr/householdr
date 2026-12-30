import { calendarDays } from '../src/lib/intl';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { toggleChoices } from './plan';

// A member's own notifications from a household, newest first, each a link to the plan it is
// about, which nobody else sees (ADR-0014 §7, clarification): heads hear that a draft is ready,
// members with tasks that a plan is published, a member that their plan changed, never why, and
// that a swap is offered to them or theirs answered, heads that a member is no longer in the
// household, an adult the last head named head that they are, and whoever has a task at set times
// that it can be done (§2).

const flags = {
  'sign-in': true,
  onboarding: true,
};

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/**
 * The days of the week starting on `start`, as the page writes them: in English with the test
 * accounts' Belgian conventions (ADR-0008 §6).
 */
const daysOf = (start: Temporal.PlainDate) =>
  calendarDays(start.toString(), start.add({ days: 6 }).toString(), 'en-BE');

test('a head hears that a draft is ready, a member that their plan is published, each only their own', async ({
  page,
  browser,
  accounts,
  account,
}, testInfo) => {
  // Ash Lane, whose head Robin, the test's account, has a share of 0, so Alex has every task.
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.setShare(id, account.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  const nextWeek = Temporal.PlainDate.from(await accounts.draftNextWeek(id));
  const thisWeek = nextWeek.subtract({ weeks: 1 });

  await signIn(page, account, `/households/${id}`);
  await page.getByRole('link', { name: 'Notifications', exact: true }).click();
  await expect(page).toHaveURL(`/households/${id}/notifications`);
  await expect(page).toHaveTitle('Notifications · Ash Lane · Householdr');
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
  // Robin has no task this week, so only the drafts, which the scheduler made (ADR-0014 §2):
  // this week's, then next week's, newest first.
  const list = page.getByRole('list', { name: 'Notifications' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  const [next, current] = [list.getByRole('listitem').first(), list.getByRole('listitem').last()];
  await expect(next).toContainText('Today');
  await expect(
    current.getByRole('link', {
      name: `The draft plan for ${daysOf(thisWeek)} is ready for you to check.`,
    }),
  ).toBeVisible();
  const link = next.getByRole('link', {
    name: `The draft plan for ${daysOf(nextWeek)} is ready for you to check.`,
  });
  await expectAccessible(page, 'a head’s notifications');
  await link.click();
  await expect(page).toHaveURL(`/households/${id}/plan`);

  // Alex sees their own published plan, and nothing of the draft, which only heads see.
  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.getByRole('link', { name: 'Notifications', exact: true }).click();
    const theirs = other.getByRole('list', { name: 'Notifications' }).getByRole('listitem');
    await expect(theirs).toHaveCount(1);
    await expect(
      theirs.getByRole('link', { name: `Your plan for ${daysOf(thisWeek)} is published.` }),
    ).toBeVisible();
    await expectAccessible(other, 'a member’s notifications');
  } finally {
    await device.close();
  }
});

test('a member is reminded of a task at set times (ADR-0014 §4)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  // Its times end today, so the day has to have some left.
  await accounts.moveToDaytime(id);
  // Today, and not tomorrow, whose reminder could come this evening already.
  const window = { from: '00:00', to: '23:59' };
  await accounts.addTask(id, { name: 'Bins', duration: 10, frequency: 'weekly', window });
  await accounts.publishThisWeek(id);
  await accounts.remind();

  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/notifications`);
  const reminder = page.getByRole('link', { name: /^Time to do: Bins \(by \w+ 23:59\)\.$/ });
  await expect(reminder).toHaveCount(1);
  await expectAccessible(page, 'a reminder');
  await reminder.click();
  await expect(page).toHaveURL(`/households/${id}/plan`);
});

test('a guardian is reminded of a task of their child without an account (ADR-0014 §2)', async ({
  page,
  accounts,
  account,
}) => {
  // Ash Lane, whose head Robin, the test's account, has a share of 0, so Sam has every task.
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  // Its times end today, so the day has to have some left.
  await accounts.moveToDaytime(id);
  await accounts.addChild(id, 'Sam', '2014-03-01', account.email);
  await accounts.setShare(id, account.email, 0);
  const window = { from: '00:00', to: '23:59' };
  await accounts.addTask(id, { name: 'Bins', duration: 10, frequency: 'weekly', window });
  await accounts.publishThisWeek(id);
  await accounts.remind();

  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/notifications`);
  const reminder = page.getByRole('link', { name: /^Sam has to do: Bins \(by \w+ 23:59\)\.$/ });
  await expect(reminder).toHaveCount(1);
  await expectAccessible(page, 'a reminder of a child’s task');
});

test('a member hears of a swap offered to them, and its proposer of the answer', async ({
  page,
  browser,
  accounts,
  account,
}, testInfo) => {
  // Ash Lane, whose head Robin, the test's account, has a share of 0, so Alex has every task.
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.setShare(id, account.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);

  const device = await deviceOf(browser, 'alex', flags);
  try {
    // Alex offers Robin one of their dishes, for nothing in return.
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/plan`);
    const swap = other.getByRole('listitem').filter({ hasText: 'Swap or hand off' }).first();
    await toggleChoices(swap);
    await swap.getByText('Swap or hand off').click();
    await swap.getByLabel('Offer it for').selectOption({ label: 'Nothing in return, to Robin' });
    await swap.getByRole('button', { name: /^Offer: Dishes/ }).click();
    await expect(other.getByText('Dishes is offered. It moves once they accept.')).toBeVisible();

    // Robin hears of it, and accepts it on the plan it leads to.
    await signIn(page, account, `/households/${id}`);
    await page.goto(`/households/${id}/notifications`);
    const offered = page
      .getByRole('list', { name: 'Notifications' })
      .getByRole('link', { name: 'Alex offers you Dishes, for nothing in return.' });
    await expect(offered).toBeVisible();
    await expectAccessible(page, 'a swap offered');
    // Down to its lower edge, it is the link that is pressed, not the day under it (UI-8).
    const pressed = await offered.evaluate((link) => {
      const { left, bottom } = link.getBoundingClientRect();
      return document.elementFromPoint(left + 5, bottom - 2) === link;
    });
    expect(pressed).toBe(true);
    await offered.click();
    await expect(page).toHaveURL(`/households/${id}/plan`);
    await page.getByRole('button', { name: 'Accept' }).click();
    await expect(page.getByText('The swap is done.')).toBeVisible();

    // Alex hears that it was accepted.
    await other.goto(`/households/${id}/notifications`);
    await expect(
      other
        .getByRole('list', { name: 'Notifications' })
        .getByRole('link', { name: 'Robin accepted your offer of Dishes.' }),
    ).toBeVisible();
    await expectAccessible(other, 'a swap answered');
  } finally {
    await device.close();
  }
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test('a guardian hears of a swap offered to their child, and answers it (ADR-0047)', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      // Ash Lane, with Robin, its head and the test's account, who has every task, Alex, an adult,
      // and Sam, a child without an account, whose guardian Alex is.
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
      await accounts.add(alex);
      await accounts.addSecondFactor(alex.email);
      await accounts.addMember(alex.email, id, 'Alex');
      await accounts.setShare(id, alex.email, 0);
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await accounts.publishThisWeek(id);
      await accounts.addChild(id, 'Sam', '2016-03-01', alex.email);

      // Robin offers Sam one of their dishes.
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/plan`);
      const swap = page.getByRole('listitem').filter({ hasText: 'Swap or hand off' }).first();
      await toggleChoices(swap);
      await swap.getByText('Swap or hand off').click();
      await swap.getByLabel('Offer it for').selectOption({ label: 'Nothing in return, to Sam' });
      await swap.getByRole('button', { name: /^Offer: Dishes/ }).click();
      await expect(page.getByText('Dishes is offered. It moves once they accept.')).toBeVisible();

      // Alex, who isn't a head, hears of it, and accepts it on the plan it leads to.
      const device = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      try {
        const other = await device.newPage();
        await other.setViewportSize({ width: 320, height: 800 });
        await signIn(other, alex, `/households/${id}`);
        await other.goto(`/households/${id}/notifications`);
        const offered = other
          .getByRole('list', { name: 'Notifications' })
          .getByRole('link', { name: 'Robin offers Sam: Dishes, for nothing in return.' });
        await expect(offered).toBeVisible();
        if (javaScriptEnabled) await expectAccessible(other, 'a swap offered to a child');
        await offered.click();
        await expect(other).toHaveURL(`/households/${id}/plan`);
        const waiting = other.getByRole('region', { name: 'Swaps waiting for an answer' });
        await expect(waiting).toContainText(/Robin offers Sam: Dishes/);
        await expect(waiting.getByRole('button', { name: 'Withdraw the offer' })).toHaveCount(0);
        if (javaScriptEnabled) await expectAccessible(other, 'a child’s swap to answer');
        await waiting.getByRole('button', { name: 'Accept' }).click();
        await expect(other.getByText('The swap is done.')).toBeVisible();
      } finally {
        await device.close();
      }

      // The household sees who answered (ADR-0018 §5).
      await page.goto(`/households/${id}/activity`);
      await expect(page.getByText('Alex answered a swap for Sam.')).toBeVisible();
    });
  });
}

test('a member hears that their plan changed when someone can’t, never why', async ({
  page,
  browser,
  accounts,
  account,
}, testInfo) => {
  // Ash Lane, where Robin, the test's account, has every task of this week's plan.
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.setShare(id, alex.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  await accounts.setShare(id, alex.email, 100);

  // Robin can't for the rest of the week, so Alex gets their tasks.
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/availability`);
  const you = page.getByRole('region', { name: 'Robin (you)' });
  const field = you.getByLabel('Until the end of');
  const last = await field.locator('option').last().getAttribute('value');
  await field.selectOption(last ?? '');
  await you.getByRole('button', { name: 'I can’t' }).click();
  await expect(you.getByRole('status')).toHaveText('Noted. Others see until which day, never why.');

  // Alex sees at once how many of their tasks changed, and opens the plan from it.
  // As many as Robin had left, which depends on the day the test runs.
  const said = 'in your plan changed.';
  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/notifications`);
    const changed = other
      .getByRole('list', { name: 'Notifications' })
      .getByRole('link', { name: said });
    await expect(changed).toBeVisible();
    await expectAccessible(other, 'a changed plan');
    await changed.click();
    await expect(other).toHaveURL(`/households/${id}/plan`);
  } finally {
    await device.close();
  }
  // Robin, whose own action it was, isn't told (ADR-0014 §2).
  await page.goto(`/households/${id}/notifications`);
  await expect(page.getByRole('link', { name: said })).toHaveCount(0);
});

test('with nothing yet, the page says so', async ({ page, accounts, account }) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/notifications`);
  await expect(page.getByRole('main')).toContainText('Nothing yet.');
  await expect(page.getByRole('list', { name: 'Notifications' })).toHaveCount(0);
  await expectAccessible(page, 'no notifications');
});

test('a head sees that a member is no longer in the household, never how', async ({
  page,
  browser,
  accounts,
  account,
}, testInfo) => {
  // Ash Lane, whose head is Robin, the test's account, with Alex, who has tasks this week.
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);

  // Alex leaves, to be shown in the household's history under their name.
  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/leave`);
    await other.getByRole('radio', { name: 'Under your name, Alex' }).check();
    await other.getByRole('button', { name: 'Leave the household' }).click();
    await expect(other).toHaveURL('/?left');
  } finally {
    await device.close();
  }

  // Robin sees it in their list, which leads to the household's members.
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/notifications`);
  const ended = page
    .getByRole('list', { name: 'Notifications' })
    .getByRole('link', { name: 'Alex is no longer in the household.' });
  await expect(ended).toBeVisible();
  await expectAccessible(page, 'a member no longer in the household');
  await ended.click();
  await expect(page).toHaveURL(`/households/${id}`);
  await expect(page.getByRole('heading', { name: 'Members', exact: true })).toBeVisible();
});

test('an adult the last head names head hears of it, on the page that asks them', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  // Ash Lane, whose last head is Robin, the test's account, with Alex, an adult with an account.
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');

  // Robin leaves, naming Alex head.
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/leave`);
  await page
    .getByRole('group', { name: 'Who becomes head?' })
    .getByRole('radio', { name: 'Alex', exact: true })
    .check();
  await page.getByRole('button', { name: 'Leave the household' }).click();
  await expect(page).toHaveURL('/?left');

  // Alex hears of it, and it leads to the household's page, which asks them.
  await signIn(page, alex, `/households/${id}`);
  await page.goto(`/households/${id}/notifications`);
  const named = page.getByRole('list', { name: 'Notifications' }).getByRole('link', {
    name: 'You’re head now: the household’s last head named you when they left.',
  });
  await expect(named).toBeVisible();
  await expectAccessible(page, 'named head');
  await named.click();
  await expect(page).toHaveURL(`/households/${id}`);
  await expect(page.getByRole('region', { name: 'You’re head now' })).toBeVisible();
});

test('a household’s notifications are not found for anyone outside it', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const other = { email: `${testInfo.testId}-other@example.org`, password: account.password };
  await accounts.add(other);
  const theirs = await accounts.addHousehold(other.email, 'Cedar Row');
  await signIn(page, account, '/');
  expect((await page.goto(`/households/${theirs}/notifications`))?.status()).toBe(404);
});
