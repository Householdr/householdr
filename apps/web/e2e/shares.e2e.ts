import type { Page } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  signIn,
  test,
  openSetting,
} from './fixtures';

// Heads set members' shares (ADR-0001 §4), which only they and the member see (ADR-0018 §4), from
// the version they saw (ADR-0019 §5); once the household has started, the activity log shows whose
// changed (ADR-0018 §5).

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** Adds Sam's profile on the household page, then opens the shares. */
const withSam = async (page: Page, id: string) => {
  const form = page.getByRole('region', { name: 'Add an adult' });
  await form.getByLabel('Name').fill('Sam');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Sam');
  await page.getByRole('link', { name: 'Shares' }).click();
  await expect(page).toHaveURL(`/households/${id}/shares`);
  await expect(page).toHaveTitle('Shares · Householdr');
};

const items = (page: Page) =>
  page.getByRole('list', { name: 'Shares', exact: true }).locator(':scope > li');

/** The days from `first` to `last` days from today in Brussels, as the form takes and the page says them. */
const daysAhead = (first: number, last: number) => {
  const today = Temporal.Now.plainDateISO('Europe/Brussels');
  const from = today.add({ days: first });
  const to = today.add({ days: last });
  const utc = (day: Temporal.PlainDate) => day.toZonedDateTime('UTC').epochMilliseconds;
  // An English page for an en-BE account, as the test accounts are (ADR-0008 §6, clarification).
  const format = new Intl.DateTimeFormat('en-BE', { dateStyle: 'long', timeZone: 'UTC' });
  return {
    firstDay: from.toString(),
    lastDay: to.toString(),
    said: format.formatRange(utc(from), utc(to)),
  };
};

/**
 * `text` as a pattern that takes any spaces where it has some: the page's Intl and the test's can
 * space a range of days differently, such as with a thin space around the dash.
 */
const loosely = (text: string, { whole = false } = {}) => {
  const pattern = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
  return new RegExp(whole ? `^${pattern}$` : pattern);
};

/** Sam's form for a temporary share, which every member has one of. */
const samsTemporary = (page: Page) =>
  page.locator('details', { hasText: 'Add a temporary share for Sam' });

/** Adds a temporary share for Sam through its form, opening it if it's closed. */
const addTemporary = async (
  page: Page,
  { firstDay, lastDay }: { firstDay: string; lastDay: string },
  percent: string,
) => {
  const form = samsTemporary(page);
  if (!(await form.getByLabel('First day').isVisible())) {
    await form.getByText('Add a temporary share for Sam').click();
  }
  await form.getByLabel('First day').fill(firstDay);
  await form.getByLabel('Last day').fill(lastDay);
  await form.getByLabel('Share on those days (%)').fill(percent);
  await form.getByRole('button', { name: 'Add Sam’s temporary share' }).click();
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head sets a share, and puts it back to the default', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await withSam(page, id);
      await expect(items(page)).toHaveText([
        /Robin \(you\).*Head.*100% this week, the default/,
        /Sam.*Adult.*100% this week, the default/,
      ]);
      if (javaScriptEnabled) await expectAccessible(page);

      await page.getByLabel('Share for Sam (%)').fill('50');
      await page.getByRole('button', { name: 'Save Sam’s share' }).click();
      await expect(page.getByRole('status')).toHaveText('Sam’s share is saved.');
      await expect(items(page).nth(1)).toContainText('50% this week, set by a head');
      await expect(page.getByLabel('Share for Sam (%)')).toHaveValue('50');

      await page.getByRole('button', { name: 'Use the default for Sam' }).click();
      await expect(page.getByRole('status')).toHaveText('Sam’s share is saved.');
      await expect(items(page).nth(1)).toContainText('100% this week, the default');
      await expect(page.getByLabel('Share for Sam (%)')).toHaveValue('');
      await expect(page.getByRole('button', { name: 'Use the default for Sam' })).toHaveCount(0);
    });

    test('a share that isn’t a whole percent up to 100 is kept, with why', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await withSam(page, id);
      // What the browser would refuse, for the server to answer (PRIN-5).
      const field = page.getByLabel('Share for Sam (%)');
      await page
        .locator('form')
        .filter({ has: field })
        .evaluate((form) => {
          if (form instanceof HTMLFormElement) form.noValidate = true;
        });
      await page.getByLabel('Share for Sam (%)').fill('150');
      await page.getByRole('button', { name: 'Save Sam’s share' }).click();
      const summary = page.getByRole('region', { name: 'Saving didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveText(['Enter a whole number from 0 to 100.']);
      await expect(page.getByLabel('Share for Sam (%)')).toHaveValue('150');
      await expect(page.getByLabel('Share for Sam (%)')).toHaveAttribute('aria-invalid', 'true');
      if (javaScriptEnabled) await expectAccessible(page, 'invalid');
      await summary.getByRole('link').click();
      await expect(page.getByLabel('Share for Sam (%)')).toBeFocused();
    });

    test('a share changed since keeps what was entered, with the share now', async ({
      page,
      context,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await withSam(page, id);
      // The same head in another tab saves first.
      const other = await context.newPage();
      await other.goto(`/households/${id}/shares`);
      await other.getByLabel('Share for Sam (%)').fill('50');
      await other.getByRole('button', { name: 'Save Sam’s share' }).click();
      await expect(other.getByRole('status')).toHaveText('Sam’s share is saved.');

      await page.getByLabel('Share for Sam (%)').fill('70');
      await page.getByRole('button', { name: 'Save Sam’s share' }).click();
      const summary = page.getByRole('region', { name: 'Saving didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary).toContainText('Their share is 50% this week.');
      await expect(items(page).nth(1)).toContainText('50% this week, set by a head');
      await expect(page.getByLabel('Share for Sam (%)')).toHaveValue('70');
      if (javaScriptEnabled) await expectAccessible(page, 'conflict');
      // Saved again, theirs is kept.
      await page.getByRole('button', { name: 'Save Sam’s share' }).click();
      await expect(page.getByRole('status')).toHaveText('Sam’s share is saved.');
      await expect(items(page).nth(1)).toContainText('70% this week, set by a head');
    });

    test('a head plans a temporary share, and removes it', async ({ page, accounts, account }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await withSam(page, id);
      const nextWeek = daysAhead(7, 13);
      await addTemporary(page, nextWeek, '50');
      await expect(page.getByRole('status')).toHaveText('Sam’s temporary share is added.');
      const planned = page.getByRole('list', { name: 'Temporary shares for Sam' });
      await expect(planned.getByRole('listitem')).toHaveText([loosely(`50% for ${nextWeek.said}`)]);
      if (javaScriptEnabled) await expectAccessible(page, 'temporary');

      await page
        .getByRole('button', { name: loosely(`Remove Sam’s 50% for ${nextWeek.said}`) })
        .click();
      await expect(page.getByRole('status')).toHaveText('Sam’s temporary share is removed.');
      await expect(planned).toHaveCount(0);
    });

    test('a temporary share that isn’t valid, or overlaps another, is kept, with why', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await withSam(page, id);
      const backwards = { firstDay: daysAhead(9, 9).firstDay, lastDay: daysAhead(7, 7).lastDay };
      const form = samsTemporary(page);
      await form.getByText('Add a temporary share for Sam').click();
      await form.locator('form').evaluate((element) => {
        if (element instanceof HTMLFormElement) element.noValidate = true;
      });
      await addTemporary(page, backwards, '50');
      const summary = page.getByRole('region', { name: 'Saving didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveText([/^Choose a day from the first day to /]);
      await expect(form.getByLabel('First day')).toHaveValue(backwards.firstDay);
      await expect(form.getByLabel('Last day')).toHaveValue(backwards.lastDay);
      await expect(form.getByLabel('Last day')).toHaveAttribute('aria-invalid', 'true');
      if (javaScriptEnabled) {
        await expectAccessible(page, 'temporary-invalid');
        // Closed by the reader, its problem's link opens it, and so does the same answer again.
        const opener = form.locator('summary');
        await opener.click();
        await expect(form.getByLabel('Last day')).toBeHidden();
        await summary.getByRole('link').click();
        await expect(form.getByLabel('Last day')).toBeFocused();
        await opener.click();
        await form.locator('form').evaluate((element) => {
          if (element instanceof HTMLFormElement) element.requestSubmit();
        });
        await expect(summary).toBeFocused();
        await expect(form.getByLabel('Last day')).toBeVisible();
      }

      const nextWeek = daysAhead(7, 13);
      await addTemporary(page, nextWeek, '50');
      await expect(page.getByRole('status')).toHaveText('Sam’s temporary share is added.');
      await addTemporary(page, daysAhead(13, 15), '20');
      await expect(summary).toBeFocused();
      await expect(summary).toContainText(
        loosely(`Sam already has a temporary share of 50% for ${nextWeek.said}`),
      );
      await expect(summary.getByRole('link')).toHaveText([
        loosely(`Choose days outside ${nextWeek.said}.`, { whole: true }),
      ]);
      await expect(form.getByLabel('Share on those days (%)')).toHaveValue('20');
    });
  });
}

test('after the start, the activity log says whose share a head changed, never to what', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Sam');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await signIn(page, account, `/households/${id}`);
  const ready = page.getByRole('region', { name: 'Ready to start?' });
  await ready.getByRole('link', { name: 'Start the household' }).click();
  await page.getByRole('radio', { name: /^Start on / }).check();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page).toHaveURL(`/households/${id}?started`);

  await page.getByRole('link', { name: 'Shares' }).click();
  await page.getByLabel('Share for Sam (%)').fill('50');
  await page.getByRole('button', { name: 'Save Sam’s share' }).click();
  await expect(page.getByRole('status')).toHaveText('Sam’s share is saved.');

  await page.goto(`/households/${id}`);
  await page.getByRole('link', { name: 'Activity' }).click();
  const entries = page.getByRole('list', { name: 'Activity' }).getByRole('listitem');
  await expect(entries).toHaveText([
    /^\s*You changed Sam’s share\./,
    /^\s*You started the household\./,
  ]);
  // Only heads and Sam see the share itself (ADR-0018 §4).
  await expect(entries.first()).not.toContainText(/%|\b50\b/);
  await expectAccessible(page, 'share changed');
});

test('without head powers, a member sees only their own share', async ({
  page,
  accounts,
  account,
}) => {
  // A head without a second factor has no head powers yet (ADR-0010 §3).
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Sam');
  await signIn(page, account, `/households/${id}`);
  await page.getByRole('link', { name: 'Shares' }).click();
  await expect(items(page)).toHaveText([/Robin \(you\).*100% this week, the default/]);
  // They are a head all the same, in what the page says.
  await expect(
    page.getByText(/^Only the heads, each member themselves and a child’s parents /),
  ).toBeVisible();
  await expect(page.getByText(/^Only you and the household’s heads /)).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(page.getByRole('spinbutton')).toHaveCount(0);
  await expectAccessible(page);
});

test('a guardian also sees their own child’s share, which they can’t change', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.addChild(id, 'Kim', '2016-03-01', alex.email);
  await accounts.addProfile(id, 'Sam');
  await signIn(page, alex, `/households/${id}`);
  await page.getByRole('link', { name: 'Shares' }).click();
  // Not Robin's, a head's, nor Sam's (ADR-0012 §3, ADR-0018 §4).
  await expect(items(page)).toHaveText([/^Alex \(you\)/, /^Kim.*this week, by age/]);
  await expect(page.getByRole('spinbutton')).toHaveCount(0);
  await expectAccessible(page);
});

test('a label on two lines keeps them apart (UI-16)', async ({ page, accounts, account }) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const other = { email: `m-${account.email}`, password: account.password };
  await accounts.add(other);
  await accounts.addMember(other.email, id, 'Maximiliaan-Alexander Vandenbroucke');
  await page.setViewportSize({ width: 320, height: 800 });
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/shares`);
  const label = page.locator('label').filter({ hasText: 'Maximiliaan-Alexander' }).first();
  const { size, height, lines } = await label.evaluate((element) => {
    const style = getComputedStyle(element);
    const line = parseFloat(style.lineHeight);
    return {
      size: parseFloat(style.fontSize),
      height: line,
      lines: element.getBoundingClientRect().height / line,
    };
  });
  expect(lines).toBeGreaterThan(1.5);
  expect(height / size).toBeGreaterThan(1.3);
});

test('a member sees which tasks are always or never theirs, and nobody else’s (ADR-0039 §1)', async ({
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
  for (const name of ['Dishes', 'Windows', 'Bins']) {
    await accounts.addTask(id, { name, duration: 20, frequency: 'weekly' });
  }
  await signIn(page, account, `/households/${id}`);
  const set = async (task: string, limits: Record<string, string>) => {
    await page.goto(`/households/${id}/tasks`);
    await page.getByRole('link', { name: task, exact: true }).click();
    await openSetting(page, 'Who does it');
    const who = page.getByRole('group', { name: 'Who does it' });
    for (const [member, label] of Object.entries(limits)) {
      await who.getByLabel(member, { exact: true }).selectOption({ label });
    }
    await page.getByRole('button', { name: 'Save the task' }).click();
    await expect(page.getByRole('status')).toHaveText('The task is saved.');
  };
  await set('Dishes', { Alex: 'Never theirs', Robin: 'Always theirs' });
  await set('Windows', { Alex: 'Never theirs' });
  await set('Bins', { Alex: 'Always theirs' });

  const theirs = await deviceOf(browser, 'alex', flags);
  try {
    const other = await theirs.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/shares`);
    await expect(items(other)).toHaveCount(1);
    await expect(
      other.getByRole('list', { name: 'Set by a head for Alex' }).getByRole('listitem'),
    ).toHaveText([/^\s*Always theirs: Bins\s*$/, /^\s*Never theirs: Dishes and Windows\s*$/]);
    await expect(other.getByRole('main')).not.toContainText('Robin');
    // Read only.
    await expect(other.getByRole('main').getByRole('button')).toHaveCount(0);
    await expectAccessible(other, 'own limits');
  } finally {
    await theirs.close();
  }
  // A head's own, here; everyone's is on the tasks' pages.
  await page.goto(`/households/${id}/shares`);
  await expect(page.getByRole('list', { name: 'Set by a head for Robin' })).toContainText(
    'Always theirs: Dishes',
  );
  await expect(page.getByText('Set by a head for Alex')).toHaveCount(0);
});
