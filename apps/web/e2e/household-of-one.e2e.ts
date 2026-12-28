import type { Page } from '@playwright/test';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// A household of one (ADR-0036): its pages leave out what is only about dividing, until someone
// joins.

const flags = { 'sign-in': true, onboarding: true, 'household-of-one': true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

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
      await accounts.draftNextWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/plan`);
      const week = page.getByRole('region', { name: /^Next week: / });
      await expect(week.getByRole('listitem')).toHaveCount(1);
      await expect(page.getByRole('main')).not.toContainText(/draft|publish/i);

      await accounts.addTask(id, { name: 'Bathroom', duration: 40, frequency: 'weekly' });
      await week.getByRole('button', { name: 'Plan it again' }).click();
      await expect(week.getByRole('status')).toHaveText('The week is planned again.');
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
