import { addOn, expect, expectAccessible, forceFlags, signIn, stepUp, test } from './fixtures';

// What every page is made of (ADR-0049 §1, §2): its header with a breadcrumb and Add, and its rows.

const flags = { 'sign-in': true, onboarding: true, walkthrough: true };
const breadcrumb = { name: 'Breadcrumb' };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('Add, a row and the breadcrumb lead where they say', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
      await accounts.publishThisWeek(id);
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/plan`);
      await expect(page.getByRole('navigation', breadcrumb)).toHaveCount(0);
      await addOn(page, 'Log extra work');
      await expect(page).toHaveURL(`/households/${id}/plan/extra`);

      await page.goto(`/households/${id}/settings`);
      if (javaScriptEnabled) await expectAccessible(page, 'the settings');
      await page.getByRole('link', { name: 'Planning the week' }).click();
      await expect(page).toHaveURL(`/households/${id}/settings/plan`);
      await page.goto(`/households/${id}/settings`);
      await stepUp(page, 'Household');
      await expect(page).toHaveURL(`/households/${id}`);
    });

    test('a page outside a household starts at the reader’s own, or at the list of them', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto('/how-it-works');
      await stepUp(page, 'Household');
      await expect(page).toHaveURL(`/households/${id}`);
      await accounts.addHousehold(account.email, 'Elm Street');
      await page.goto('/how-it-works');
      await stepUp(page, 'Your households');
      await expect(page).toHaveURL('/');
    });
  });
}

test('the breadcrumb has the page itself last, and one step up on a phone', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/settings`);
  const trail = page.getByRole('navigation', breadcrumb);
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(trail.getByRole('listitem')).toHaveText([
    /^\s*Household\s*$/,
    /^\s*Household settings\s*$/,
  ]);
  await expect(trail.locator('[aria-current="page"]')).toHaveText('Household settings');
  await expect(trail.getByRole('link')).toHaveText(['Household']);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(trail.getByRole('listitem')).toHaveText([/^\s*Household\s*$/]);

  // A card with one row is about as high as a row, which is a target of its own (UI-8).
  for (const width of [390, 1024]) {
    await page.setViewportSize({ width, height: 800 });
    const row = page.getByRole('link', { name: 'Delete the household' });
    const [inner, card] = await Promise.all([
      row.boundingBox(),
      page.locator('.card').filter({ has: row }).boundingBox(),
    ]);
    expect(inner?.height).toBeGreaterThanOrEqual(44);
    expect((card?.height ?? 0) - (inner?.height ?? 0)).toBeLessThanOrEqual(12);
  }
});

test('Add works with the keyboard and fits 320 px at 200% (UI-7, UI-16)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  const main = page.getByRole('main');
  const opener = main.locator('summary').first();
  await expect(opener).toHaveText('Add');
  const ahead = main.getByRole('link', { name: 'Do a task ahead' });
  await opener.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(ahead).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const box = await ahead.boundingBox();
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(320);
  await expectAccessible(page, 'Add, open');
  await page.keyboard.press('Escape');
  await expect(ahead).toBeHidden();
  await expect(opener).toBeFocused();

  // The buttons and rows of the settings fit as well.
  await page.goto(`/households/${id}/settings`);
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
