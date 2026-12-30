import type { Page } from '@playwright/test';
import { nearDays } from '../src/lib/intl';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// How much time a household's work takes, from its finished weeks, and nothing about who did it
// (ADR-0052 §1, §2).

const flags = { 'sign-in': true, onboarding: true, insights: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

const chores = [
  { name: 'Dishes', duration: 20, frequency: 'daily' },
  { name: 'Bins', duration: 15, frequency: 'weekly' },
];

/** Checks that nothing scrolls sideways at 320 px, also with text at 200% (UI-16). */
const expectFits = async (page: Page) => {
  await page.setViewportSize({ width: 320, height: 800 });
  for (const size of ['200%', '100%']) {
    const [scroll, client] = await page.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      return [root.scrollWidth, root.clientWidth];
    }, size);
    expect(scroll, `text at ${size}`).toBe(client);
  }
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a household sees where its time goes once a week is over', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
      await accounts.add(alex);
      await accounts.addMember(alex.email, id, 'Alex');
      await signIn(page, account, `/households/${id}`);
      // There is no way to it until the household has started.
      const row = page.getByRole('link', { name: 'Insights', exact: true });
      await expect(page.getByRole('link', { name: 'Activity', exact: true })).toBeVisible();
      await expect(row).toHaveCount(0);
      await page.goto(`/households/${id}/insights`);
      const main = page.getByRole('main');
      await expect(main).toContainText('Nothing yet: a week shows here once it’s over.');
      if (javaScriptEnabled) await expectAccessible(page, 'insights, before a week is over');

      // Robin does theirs and Alex doesn't: the page tells how much, not who (ADR-0052 §2).
      const start = await accounts.settleLastWeek(id, { tasks: chores, doneBy: [account.email] });
      await page.goto(`/households/${id}`);
      await row.click();
      await expect(page).toHaveURL(`/households/${id}/insights`);
      const last = Temporal.PlainDate.from(start).add({ days: 6 }).toString();
      const rows = (name: string) => page.getByRole('list', { name }).getByRole('listitem');
      // In English with the test accounts' Belgian conventions (ADR-0008 §6). Each bar's value is in
      // words, and a screen reader hears nothing else for it (UI-15).
      const average = main.getByRole('region', { name: 'An average week' });
      const times = /Planned\s*2 hours 35 minutes\s*Done\s*(\d+ hours?)?\s*(\d+ minutes?)?/;
      await expect(average).toContainText(times);
      await expect(average).toContainText('Over the last finished week.');
      // Only where something waits for a head (ADR-0006 §4).
      await expect(average).not.toContainText('approval');
      const most = main.getByRole('region', { name: 'Tasks that take the most time' });
      await expect(most).toContainText('Planned over the last finished week.');
      // The weeks are closed until someone opens them.
      await expect(rows('Week by week')).toHaveCount(0);
      await average.getByRole('heading', { name: 'Week by week' }).click();
      await expect(rows('Week by week')).toHaveText([
        new RegExp(`^\\s*${nearDays({ first: start, last }, 'en-BE')}\\s*${times.source}\\s*$`),
      ]);
      // None of the tasks has an area.
      await expect(rows('Per area')).toHaveCount(0);
      await expect(rows('Tasks that take the most time')).toHaveText([
        /^\s*Dishes\s*2 hours 20 minutes\s*$/,
        /^\s*Bins\s*15 minutes\s*$/,
      ]);
      await expect(main).not.toContainText(/Robin|Alex/);
      await expect(
        page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link'),
      ).toHaveText(['Household']);
      if (javaScriptEnabled) {
        await expectAccessible(page, 'insights');
        await expectFits(page);
      }
    });
  });
}

test('someone alone sees it in words about themselves (ADR-0036 §2)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.settleLastWeek(id, { tasks: chores, doneBy: [] });
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/insights`);
  const main = page.getByRole('main');
  await expect(main).toContainText(
    'How much time the planned tasks take, and how much of it gets done.',
  );
  await expect(main).toContainText('2 hours 35 minutes');
  await expect(main).toContainText(/Done\s*0 minutes/);
  await expect(main).not.toContainText('your household’s');
});
