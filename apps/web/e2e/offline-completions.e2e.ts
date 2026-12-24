import type { Page } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// Tasks marked done without a connection wait in the open page, and are sent later (ADR-0019 §7).

const flags = { 'sign-in': true, onboarding: true, 'offline-completions': true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

const box = (page: Page, task: string) =>
  page.getByRole('checkbox', { name: new RegExp(`^Done: ${task}, `) });
const itemOf = (page: Page, task: string) => page.getByRole('listitem').filter({ hasText: task });
const waits = 'Not sent yet. Keep this page open until it’s sent.';

test('a task marked done without a connection is sent once there is one', async ({
  page,
  context,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);

  await context.setOffline(true);
  await box(page, 'Dishes').click();
  await expect(box(page, 'Dishes')).toBeChecked();
  await expect(box(page, 'Dishes')).toBeFocused();
  await expect(itemOf(page, 'Dishes')).toContainText(waits);
  await expect(
    page.getByRole('status').filter({ hasText: /^Dishes isn’t marked done yet/ }),
  ).toBeVisible();
  await expectAccessible(page, 'a task that waits to be sent');
  // At 320 px nothing sticks out of the page (UI-7).
  const size = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  if (size) await page.setViewportSize(size);

  // The other one, marked and taken back.
  await box(page, 'Vacuum').click();
  await expect(box(page, 'Vacuum')).toBeChecked();
  await box(page, 'Vacuum').click();
  await expect(box(page, 'Vacuum')).not.toBeChecked();
  await expect(itemOf(page, 'Vacuum')).not.toContainText(waits);

  await context.setOffline(false);
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
  await expect(itemOf(page, 'Dishes')).toContainText(/Done today .*by you/);
  await expect(itemOf(page, 'Dishes')).not.toContainText(waits);
  await page.reload();
  await expect(box(page, 'Dishes')).toBeChecked();
  await expect(box(page, 'Vacuum')).not.toBeChecked();
});

test('a task that someone else did meanwhile stays theirs, and the page says so', async ({
  page,
  context,
  browser,
  accounts,
  account,
}, testInfo) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.setShare(id, account.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);

  // Robin picks up Alex's task, which has no box for them.
  await context.setOffline(true);
  const dishes = itemOf(page, 'Dishes');
  await dishes.getByText('Someone did it?').click();
  await dishes.getByRole('checkbox', { name: 'Alex' }).uncheck();
  await dishes.getByRole('button', { name: /^Mark as done: Dishes, / }).click();
  await expect(page.getByRole('region', { name: 'Marking it done didn’t work' })).toBeVisible();
  await dishes.getByRole('checkbox', { name: 'Robin (you)' }).check();
  await dishes.getByRole('checkbox', { name: 'Alex' }).uncheck();
  await dishes.getByRole('button', { name: /^Mark as done: Dishes, / }).click();
  await expect(dishes).toContainText(waits);
  await expect(dishes.getByRole('button', { name: /^Undo/ })).toBeFocused();

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/plan`);
    await box(other, 'Dishes').click();
    await expect(box(other, 'Dishes')).toBeChecked();
  } finally {
    await device.close();
  }

  await context.setOffline(false);
  await expect(page.getByText('Dishes is done already, by Alex.')).toBeVisible();
  await expect(dishes).toContainText('Done today by Alex.');
});

test('a task whose answer is lost waits too', async ({ page, context, accounts, account }) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  await page.route('**/plan?/complete', (route) => route.abort());
  await box(page, 'Dishes').click();
  await expect(itemOf(page, 'Dishes')).toContainText(waits);

  // The connection comes back for good.
  await context.setOffline(true);
  await page.unroute('**/plan?/complete');
  await context.setOffline(false);
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
});

test('while the feature is off, nothing is kept', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'offline-completions': false });
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  await context.setOffline(true);
  await box(page, 'Dishes').click();
  await expect(page.getByText(waits)).toHaveCount(0);
});

test('any other form says that there is no connection, and keeps what was entered', async ({
  page,
  context,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/settings`);
  const name = page.getByLabel('Household name');
  await name.fill('Elm Lane');
  await context.setOffline(true);
  await name.press('Enter');
  const said = page.getByText('There’s no connection, so this wasn’t sent.');
  await expect(said).toBeInViewport();
  await expect(name).toHaveValue('Elm Lane');
  await expect(name).toBeFocused();
  await expectAccessible(page, 'a form without a connection');
  // At 320 px, and where there is no room for a bar, it is still in view once it is said (UI-7).
  await page.setViewportSize({ width: 320, height: 400 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await context.setOffline(false);
  await expect(said).toHaveCount(0);
  await context.setOffline(true);
  await name.press('Enter');
  await expect(said).toBeInViewport();
  await context.setOffline(false);
  await name.press('Enter');
  await expect(page.getByRole('status')).toHaveText('The settings are saved.');
  await expect(name).toHaveValue('Elm Lane');
});

test('signing out is never held back, and forms are sent as ever without the feature', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  // The browser says that there is no connection, while there is one.
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { get: () => false });
  });
  const said = page.getByText('There’s no connection, so this wasn’t sent.');
  await page.goto(`/households/${id}/settings`);
  await page.getByLabel('Household name').press('Enter');
  await expect(said).toBeVisible();

  await forceFlags(context, baseURL, { ...flags, 'offline-completions': false });
  await page.reload();
  await page.getByLabel('Household name').press('Enter');
  await expect(page.getByRole('status')).toHaveText('The settings are saved.');

  await forceFlags(context, baseURL, flags);
  await page.goto('/security');
  await page.getByRole('button', { name: 'Sign out', exact: true }).first().click();
  await expect(page).toHaveURL(/\/sign-in/);
});
