import type { Page } from '@playwright/test';
import { weekdayName } from '../src/lib/intl';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// When members are usually here (ADR-0005 §2, clarification): they set it themselves, heads for
// profiles without an account, and everyone else sees only the whole days away (ADR-0018 §3–§4).

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** The next `day` of the week after today in the test household, which is in Brussels. */
const nextOn = (day: number) => {
  const today = Temporal.Now.plainDateISO('Europe/Brussels');
  return today.add({ days: (day - today.dayOfWeek + 7) % 7 || 7 });
};

const kinds = {
  days: 'On the same days every week',
  week: 'Every week, from one day to another',
  fortnight: 'Every other week, from one day to another',
};
const open = (page: Page, name: string) => page.getByRole('link', { name }).click();
const now = (page: Page) => page.getByRole('region', { name: 'Now' });
const preview = (page: Page) => page.locator('#preview');

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-10)', () => {
    test.use({ javaScriptEnabled });

    test('a member sets when they are usually here, after seeing what it means, and removes it', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/availability`);
      await open(page, 'When you’re usually here');
      await expect(page).toHaveTitle('When you’re usually here · Householdr');
      await expect(now(page)).toContainText('Here all the time.');
      if (javaScriptEnabled) await expectAccessible(page);

      // Only the fields of the shape chosen show.
      await expect(page.getByLabel('A date it starts on')).toBeHidden();
      await expect(page.getByRole('group', { name: 'On', exact: true })).toBeHidden();
      await page.getByRole('radio', { name: kinds.fortnight }).check();
      const friday = nextOn(5);
      await page.getByLabel('A date it starts on').fill(friday.toString());
      await page.getByLabel('Until', { exact: true }).selectOption('Friday');
      await page.getByRole('button', { name: 'Show what this means' }).click();
      const words = 'Every other week, from Friday 18:00 to Friday 18:00.';
      await expect(preview(page)).toContainText(words);
      const button = page.getByRole('button', { name: 'Show what this means' });
      // The page loads again without scripts, and starts at the preview.
      await expect(javaScriptEnabled ? button : preview(page).locator('> div')).toBeFocused();
      const times = preview(page).getByRole('list', { name: 'The next times:' });
      // Those from today on, which may include one that began before.
      await expect(times.getByRole('listitem')).toHaveCount(5);
      const day = friday.toLocaleString('en-BE', { day: 'numeric', month: 'long' });
      await expect(times).toContainText(day);
      // Shown, not set; and what was chosen stays.
      await expect(now(page)).toContainText('Here all the time.');
      await expect(page.getByLabel('A date it starts on')).toHaveValue(friday.toString());
      if (javaScriptEnabled) {
        await expectAccessible(page, 'preview');
        // Once the form says something else, the preview goes.
        await page.getByLabel('Until time').fill('17:00');
        await expect(preview(page)).toBeHidden();
        await page.getByLabel('Until time').fill('18:00');
      }

      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByText('Saved. It counts from today.')).toBeVisible();
      await expect(now(page)).toContainText(words);
      if (javaScriptEnabled) await expectAccessible(page, 'set');
      await open(page, 'Who’s away');
      const you = page.getByRole('region', { name: 'Robin (you)' });
      await expect(you).toContainText('Usually away in the next four weeks:');
      if (javaScriptEnabled) await expectAccessible(page, 'usually away');

      await open(page, 'When you’re usually here');
      await page.getByRole('button', { name: 'Here all the time from now on' }).click();
      await expect(page.getByText('Saved. From today, that’s all the time again.')).toBeVisible();
      await expect(now(page)).toContainText('Here all the time.');
    });

    test('a child with an account reads that heads can see and change it', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const sam = { email: `${testInfo.testId}-sam@example.org`, password: account.password };
      await accounts.add(sam);
      await accounts.addMember(sam.email, id, 'Sam', 'child');
      await signIn(page, sam, `/households/${id}`);
      await page.goto(`/households/${id}/availability`);
      await open(page, 'When you’re usually here');
      await expect(page.getByText('Heads can see and change this.')).toBeVisible();
      await expect(page.getByText('never this pattern or its times')).toHaveCount(0);
    });

    test('isn’t held up by a field of another shape, which doesn’t show', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/availability`);
      await open(page, 'When you’re usually here');
      await page.getByRole('radio', { name: kinds.fortnight }).check();
      await page.getByLabel('A date it starts on').fill(nextOn(5).add({ years: 1 }).toString());
      // By way of a third shape, whose times don't stay.
      await page.getByRole('radio', { name: kinds.days }).check();
      await page.getByRole('radio', { name: kinds.week }).check();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(now(page)).toContainText('Every week, from Friday 18:00 to Sunday 18:00.');
    });

    test('says what won’t do, and keeps it', async ({ page, accounts, account }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/availability`);
      await open(page, 'When you’re usually here');
      await page.getByRole('radio', { name: kinds.days }).check();
      await page.getByLabel('From time').fill('08:00');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      const summary = page.getByRole('region', { name: 'That didn’t work' });
      await expect(summary).toBeFocused();
      const link = summary.getByRole('link', { name: 'Choose at least one day.' });
      await expect(link).toHaveAttribute('href', '#days');
      const on = page.getByRole('group', { name: 'On', exact: true });
      await expect(on).toHaveAccessibleDescription('Choose at least one day.');
      await expect(page.getByLabel('From time')).toHaveValue('08:00');
      if (javaScriptEnabled) await expectAccessible(page, 'refused');

      // Every day from midnight to midnight is no pattern.
      for (const day of [1, 2, 3, 4, 5, 6, 7]) {
        await on.getByRole('checkbox', { name: weekdayName(day, 'en') }).check();
      }
      await page.getByLabel('Until time').fill('08:00');
      await page.getByRole('button', { name: 'Show what this means' }).click();
      await expect(summary).toBeFocused();
      await summary.getByRole('link', { name: 'Enter a time that leaves some time away.' }).click();
      await expect(page.getByLabel('Until time')).toBeFocused();
      await expect(page.getByLabel('Until time')).toHaveAttribute('aria-invalid', 'true');
    });

    test('a head sets it for a profile without an account; another adult sees only the days away', async ({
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
      await signIn(page, account, `/households/${id}`);
      const form = page.getByRole('region', { name: 'Add an adult' });
      await form.getByLabel('Name').fill('Sam');
      await form.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(page.getByRole('status')).toContainText('Sam is added.');
      await page.goto(`/households/${id}/availability`);
      // Never for another adult with an account.
      await expect(page.getByRole('link', { name: 'When Alex is usually here' })).toHaveCount(0);
      await open(page, 'When Sam is usually here');
      // Only at weekends, as the form starts.
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(now(page)).toContainText('Every week, from Friday 18:00 to Sunday 18:00.');

      const theirs = await deviceOf(browser, 'alex', flags, { javaScriptEnabled });
      try {
        const other = await theirs.newPage();
        await signIn(other, alex, `/households/${id}`);
        await other.goto(`/households/${id}/availability`);
        const sam = other.getByRole('region', { name: 'Sam' });
        await expect(sam).toContainText('Usually away in the next four weeks:');
        await expect(sam).not.toContainText('18:00');
        await expect(sam.getByRole('link')).toHaveCount(0);
      } finally {
        await theirs.close();
      }
    });
  });
}

test('fits 320 pixels and text at 200%, and works with the keyboard (UI-7, UI-9)', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim');
  await page.setViewportSize({ width: 320, height: 640 });
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/availability`);
  await open(page, 'When you’re usually here');
  await page.getByRole('radio', { name: kinds.week }).focus();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('radio', { name: kinds.days })).toBeChecked();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('checkbox', { name: 'Monday' })).toBeFocused();
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: 'Show what this means' }).press('Enter');
  // The same days every week start as whole days.
  await expect(preview(page)).toContainText('Every week on Monday, all day.');
  await expect(page.getByRole('button', { name: 'Show what this means' })).toBeFocused();
  // Enter in a field shows it too, and the focus stays there.
  await page.getByLabel('Until time').fill('17:00');
  await page.getByLabel('Until time').press('Enter');
  await expect(preview(page)).toContainText('Every week on Monday, from 00:00 to 17:00.');
  await expect(page.getByLabel('Until time')).toBeFocused();
  await expect(page.getByRole('checkbox', { name: 'Monday' })).toBeChecked();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
