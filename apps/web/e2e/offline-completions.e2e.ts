import type { Page, Route } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  openBarMenu,
  signIn,
  signOut,
  stepUp,
  test,
  openSetting,
} from './fixtures';
import { openDone, toggleChoices, unfold } from './plan';

// Tasks marked done without a connection wait in the open page, and are sent later (ADR-0019 §7).

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

const box = (page: Page, task: string) =>
  page.getByRole('checkbox', { name: new RegExp(`^Done: ${task}, `) });
/** `task` in this week's plan: from Saturday on, a head sees next week's draft as well (ADR-0006 §2). */
const itemOf = (page: Page, task: string) =>
  page
    .getByRole('region', { name: /^This week: / })
    .getByRole('listitem')
    .filter({ hasText: task });
/** The reader's own list in this week's plan. */
const ownList = (page: Page) =>
  page.getByRole('region', { name: /^This week: / }).getByRole('region', { name: / \(you\)$/ });
const waits = 'Not sent yet. Keep this page open until it’s sent.';

/**
 * Takes the mouse off the plan's lists. While it rests on one, a change that may reorder it waits
 * (ADR-0019 §4), and with it what was sent: such as next week's draft, which the worker makes from
 * Saturday on.
 */
const leaveLists = (page: Page) => page.mouse.move(0, 0);

/**
 * Opens the page at `path` and waits until live updates loaded it once more, as they do for what
 * changed while it opened (ADR-0019 §3). A connection lost during a load ends in an error page.
 */
async function open(page: Page, path: string) {
  const loaded = page.waitForResponse((response) => response.url().includes(`${path}/__data.json`));
  await page.goto(path);
  await (await loaded).finished();
}

test('a task marked done without a connection is sent once there is one', async ({
  page,
  context,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim', { share: 0 });
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await open(page, `/households/${id}/plan`);

  await context.setOffline(true);
  await box(page, 'Dishes').click();
  await expect(box(page, 'Dishes')).toBeChecked();
  await expect(box(page, 'Dishes')).toBeFocused();
  await expect(itemOf(page, 'Dishes')).toContainText(waits);
  await expect(
    page.getByRole('status').filter({ hasText: /^Dishes isn’t marked done yet/ }),
  ).toBeVisible();
  await expectAccessible(page, 'a task that waits to be sent');
  // At 320 px nothing sticks out of the page (UI-16).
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

  await leaveLists(page);
  await context.setOffline(false);
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
  await expect(itemOf(page, 'Dishes')).toContainText(/Done today .*by you/);
  await expect(itemOf(page, 'Dishes')).not.toContainText(waits);
  await page.reload();
  await openDone(ownList(page));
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
  await open(page, `/households/${id}/plan`);

  // Robin picks up Alex's task, which has no box for them.
  await context.setOffline(true);
  const dishes = itemOf(page, 'Dishes');
  const week = page.getByRole('region', { name: /^This week: / });
  await unfold(week.getByRole('region', { name: 'Alex' }));
  await toggleChoices(dishes);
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

  await leaveLists(page);
  await context.setOffline(false);
  await expect(page.getByText('Dishes is done already, by Alex.')).toBeVisible();
  await expect(dishes).toContainText('Done today by Alex.');
});

test('what a child did says that it waits for approval once it is sent (ADR-0006 §4)', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}, testInfo) => {
  const withApproval = { ...flags, 'child-approval': true };
  await forceFlags(context, baseURL, withApproval);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const kim = { email: `${testInfo.testId}-kim@example.org`, password: account.password };
  await accounts.add(kim);
  await accounts.addMember(kim.email, id, 'Kim', 'child');
  await accounts.setShare(id, account.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/approvals`);
  await page.getByRole('button', { name: 'Turn on approval for Kim' }).click();
  await expect(page.getByRole('status')).toHaveText('Approval is on for Kim.');

  const device = await deviceOf(browser, 'kim', withApproval);
  try {
    const child = await device.newPage();
    await signIn(child, kim, `/households/${id}`);
    await open(child, `/households/${id}/plan`);
    await device.setOffline(true);
    await box(child, 'Dishes').click();
    await expect(itemOf(child, 'Dishes')).toContainText(waits);
    await device.setOffline(false);
    await expect(child.getByText('Sent and marked done: Dishes.')).toBeVisible();
    await expect(itemOf(child, 'Dishes')).toContainText('This counts once a head approves it.');
    await expect(itemOf(child, 'Dishes')).not.toContainText(waits);
  } finally {
    await device.close();
  }
});

test('two tasks of the same name that someone else did are both said', async ({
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
  await accounts.setShare(id, alex.email, 0);
  for (let i = 0; i < 2; i++) {
    await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  }
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await open(page, `/households/${id}/plan`);
  await context.setOffline(true);
  await box(page, 'Dishes').nth(0).click();
  await box(page, 'Dishes').nth(1).click();
  await expect(page.getByText(waits)).toHaveCount(2);

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/plan`);
    const week = other.getByRole('region', { name: /^This week: / });
    await unfold(week.getByRole('region', { name: 'Robin' }));
    for (const done of [1, 2]) {
      const open = itemOf(other, 'Dishes').filter({ hasText: 'Someone did it?' }).first();
      await toggleChoices(open);
      await open.getByText('Someone did it?').click();
      await open.getByRole('checkbox', { name: 'Robin' }).uncheck();
      await open.getByRole('checkbox', { name: 'Alex (you)' }).check();
      await open.getByRole('button', { name: /^Mark as done: Dishes, / }).click();
      await expect(other.getByText(/Done today .*by you/)).toHaveCount(done);
    }
  } finally {
    await device.close();
  }

  await context.setOffline(false);
  await expect(page.getByText('Dishes is done already, by Alex.')).toHaveCount(2);
});

test('nothing takes the plan away silently while a task waits', async ({
  page,
  context,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim', { share: 0 });
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await open(page, `/households/${id}/plan`);
  await box(page, 'Vacuum').click();
  await expect(itemOf(page, 'Vacuum')).toContainText(/Done today .*by you/);
  await open(page, `/households/${id}/plan`);
  await openDone(ownList(page));
  // No answer comes, though the browser thinks there is a connection.
  await page.route(/\/plan\?\/(complete|undo)$/, (route) => route.abort());
  await box(page, 'Dishes').click();
  await expect(itemOf(page, 'Dishes')).toContainText(waits);

  // Another form that gets no answer: undoing the other task.
  await box(page, 'Vacuum').click();
  await expect(page.getByRole('region', { name: 'That may not have gone through' })).toBeFocused();
  await expect(box(page, 'Vacuum')).toBeChecked();
  await expect(itemOf(page, 'Dishes')).toContainText(waits);

  // Without a connection it isn’t even sent.
  await context.setOffline(true);
  await box(page, 'Vacuum').click();
  const said = page.getByText('There’s no connection, so this wasn’t sent.');
  await expect(said).toBeInViewport();
  // It goes once another form is let through: the task that waits, taken back and marked again.
  await box(page, 'Dishes').click();
  await expect(said).toHaveCount(0);
  await box(page, 'Dishes').click();
  await expect(itemOf(page, 'Dishes')).toContainText(waits);

  // A link in the app: it asks first, and staying keeps the task.
  const asked: string[] = [];
  page.on('dialog', (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  const back = page
    .getByRole('navigation', { name: 'Main menu' })
    .getByRole('link', { name: 'Household' });
  await back.click();
  await expect.poll(() => asked).toEqual([expect.stringContaining('isn’t all sent yet')]);
  await expect(itemOf(page, 'Dishes')).toContainText(waits);

  // Once it is sent, nothing is asked any more.
  await page.unroute(/\/plan\?\/(complete|undo)$/);
  await context.setOffline(false);
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(new RegExp(`/households/${id}$`));
  expect(asked).toHaveLength(1);
});

test('once sent, a task no longer says that it waits, also before the plan loads', async ({
  page,
  context,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim', { share: 0 });
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await open(page, `/households/${id}/plan`);
  // An open choice keeps live updates from loading the plan (ADR-0019 §3).
  await toggleChoices(itemOf(page, 'Vacuum'));
  await itemOf(page, 'Vacuum').getByText('Done together, or by someone else?').click();
  await context.setOffline(true);
  await box(page, 'Dishes').click();
  await expect(itemOf(page, 'Dishes')).toContainText(waits);
  await context.setOffline(false);
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
  await expect(itemOf(page, 'Dishes')).not.toContainText(waits);
  await expect(itemOf(page, 'Dishes')).not.toContainText('Done today');
  await expect(itemOf(page, 'Dishes')).toContainText('Dishes is marked done.');
  await expect(box(page, 'Dishes')).toBeChecked();
  await expectAccessible(page, 'a task that was sent, before the plan loads');
  const size = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  if (size) await page.setViewportSize(size);

  // A tap on it shows what the server has, instead of taking it back.
  await box(page, 'Dishes').click();
  await expect(itemOf(page, 'Dishes')).toContainText(/Done today .*by you/);
  await expect(box(page, 'Dishes')).toBeChecked();
  await expect(box(page, 'Dishes')).toBeFocused();
});

test('once sent, a task looks done while the mouse on a list holds the plan back', async ({
  page,
  context,
  browser,
  accounts,
  account,
  isMobile,
}, testInfo) => {
  test.skip(isMobile, 'Only a mouse rests on a list.');
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.setShare(id, account.email, 0);
  for (const name of ['Dishes', 'Vacuum', 'Windows']) {
    await accounts.addTask(id, { name, duration: 20, frequency: 'weekly' });
  }
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await open(page, `/households/${id}/plan`);

  await context.setOffline(true);
  const alexs = page
    .getByRole('region', { name: /^This week: / })
    .getByRole('region', { name: 'Alex' });
  await unfold(alexs);
  for (const task of ['Dishes', 'Vacuum']) {
    const item = itemOf(page, task);
    await toggleChoices(item);
    await item.getByText('Someone did it?').click();
    await item.getByRole('checkbox', { name: 'Alex' }).uncheck();
    await item.getByRole('checkbox', { name: 'Robin (you)' }).check();
    await item.getByRole('button', { name: new RegExp(`^Mark as done: ${task}, `) }).click();
    await expect(item).toContainText(waits);
    // Marked done, it is no longer offered to be given to someone else.
    await expect(item.getByText('Move to someone else')).toHaveCount(0);
  }
  await expect(alexs).toContainText('0 of 3 done');

  // Meanwhile Alex does one of them, and next week's plan is drafted, which may reorder the lists.
  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/plan`);
    await box(other, 'Vacuum').click();
    await expect(box(other, 'Vacuum')).toBeChecked();

    await accounts.draftNextWeek(id);
    await itemOf(page, 'Windows').hover();
    await context.setOffline(false);
    await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
    await expect(page.getByText('Vacuum is done already, by Alex.')).toBeVisible();
    for (const task of ['Dishes', 'Vacuum']) {
      await expect(itemOf(page, task)).toContainText(`${task} is marked done.`);
      await expect(itemOf(page, task)).not.toContainText(waits);
      await expect(itemOf(page, task).getByText(/Someone did it|Move to/)).toHaveCount(0);
    }
    await expect(alexs).toContainText('2 of 3 done');
    // The plan itself is still held back.
    await expect(page.getByRole('region', { name: /^Next week: / })).toHaveCount(0);
    await expectAccessible(page, 'a task that was sent, before the plan loads');

    // Alex undoes it: once the plan loads, what it says goes.
    await other.reload();
    await openDone(ownList(other));
    await itemOf(other, 'Vacuum')
      .getByRole('checkbox', { name: /^Done: / })
      .click();
    await expect(box(other, 'Vacuum')).not.toBeChecked();
  } finally {
    await device.close();
  }
  await leaveLists(page);
  await expect(itemOf(page, 'Dishes')).toContainText(/Done today .*by you/);
  await expect(itemOf(page, 'Vacuum')).not.toContainText('is marked done.');
  await expect(itemOf(page, 'Vacuum').getByText('Someone did it?')).toHaveCount(1);
  await expect(alexs).toContainText('1 of 3 done');
});

test('a task marked done isn’t asked for in a swap, and why it was refused stays true', async ({
  page,
  context,
  accounts,
  account,
}, testInfo) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 20, frequency: 'weekly' });
  await signIn(page, account, `/households/${id}`);
  // So Dishes is Robin's and Vacuum Alex's.
  for (const [task, member] of [
    ['Dishes', 'Alex'],
    ['Vacuum', 'Robin'],
  ] as const) {
    await page.goto(`/households/${id}/tasks`);
    await page.getByRole('link', { name: task, exact: true }).click();
    await openSetting(page, 'Who does it');
    await page.getByLabel(member, { exact: true }).selectOption('Never theirs');
    await page.getByRole('button', { name: 'Save the task' }).click();
    await expect(page.getByRole('status')).toHaveText('The task is saved.');
  }
  await accounts.publishThisWeek(id);
  await open(page, `/households/${id}/plan`);

  const dishes = itemOf(page, 'Dishes');
  const inReturn = dishes.locator('option').filter({ hasText: 'Vacuum' });
  await expect(inReturn).toHaveCount(1);
  const alexs = page
    .getByRole('region', { name: /^This week: / })
    .getByRole('region', { name: 'Alex' });
  await unfold(alexs);
  const vacuum = alexs.getByRole('listitem');
  const pickUp = async () => {
    await context.setOffline(true);
    // The second time, the task is still open, with its choices folded.
    if (!(await vacuum.getByText('Someone did it?').isVisible())) await toggleChoices(vacuum);
    const alex = vacuum.getByRole('checkbox', { name: 'Alex' });
    await vacuum.getByText('Someone did it?').click();
    await alex.uncheck();
    await vacuum.getByRole('checkbox', { name: 'Robin (you)' }).check();
    await vacuum.getByRole('button', { name: /^Mark as done: Vacuum, / }).click();
    await expect(vacuum).toContainText(waits);
  };
  await pickUp();
  await expect(inReturn).toHaveCount(0);

  await context.setOffline(false);
  const refused = page.getByText(
    /^Vacuum isn’t for Robin \(you\), .* first give it to whoever did it with “Move to someone else”/,
  );
  await expect(refused).toBeVisible();
  await expect(inReturn).toHaveCount(1);
  // Marked done again, a head can still give it to someone else, so that stays what it says.
  await pickUp();
  await expect(refused).toBeVisible();
});

test('undoing what someone else had done keeps the focus at the task (UI-7)', async ({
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
  await accounts.setShare(id, alex.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await open(other, `/households/${id}/plan`);
    await unfold(
      other.getByRole('region', { name: /^This week: / }).getByRole('region', { name: 'Robin' }),
    );
    const dishes = itemOf(other, 'Dishes');
    await device.setOffline(true);
    await toggleChoices(dishes);
    await dishes.getByText('Someone did it?').click();
    await dishes.getByRole('checkbox', { name: 'Robin' }).uncheck();
    await dishes.getByRole('checkbox', { name: 'Alex (you)' }).check();
    await dishes.getByRole('button', { name: /^Mark as done: Dishes, / }).click();
    await expect(dishes).toContainText(waits);
    // An open choice keeps live updates from loading the plan (ADR-0019 §3).
    await toggleChoices(itemOf(other, 'Vacuum'));
    await itemOf(other, 'Vacuum').getByText('Someone did it?').click();

    await signIn(page, account, `/households/${id}`);
    await page.goto(`/households/${id}/plan`);
    await box(page, 'Dishes').click();
    await expect(box(page, 'Dishes')).toBeChecked();

    await device.setOffline(false);
    await expect(other.getByText('Dishes is done already, by Robin.')).toBeVisible();
    // It isn't Alex's to undo: the focus goes to the task, which says who did it.
    await dishes.getByRole('button', { name: /^Undo/ }).press('Enter');
    await expect(dishes.getByText(/^Done today by Robin\.$/)).toBeVisible();
    await expect(dishes.locator('summary').first()).toBeFocused();
  } finally {
    await device.close();
  }
});

test('a task marked done again while an earlier one is sent goes as it was chosen last', async ({
  page,
  context,
  accounts,
  account,
}, testInfo) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.setShare(id, alex.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await open(page, `/households/${id}/plan`);
  await context.setOffline(true);
  await box(page, 'Dishes').click();
  await box(page, 'Vacuum').click();
  await expect(page.getByText(waits)).toHaveCount(2);

  // The first is on its way until `arrive`.
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  await page.route('**/plan?/complete', async (route) => {
    await arrived;
    await route.continue();
  });
  const sending = page.waitForRequest('**/plan?/complete');
  await context.setOffline(false);
  await sending;

  // Meanwhile Vacuum is taken back, and marked done by Alex, which gets no answer.
  await page.route('**/plan?/completeBy', (route) => route.abort());
  await box(page, 'Vacuum').click();
  const vacuum = itemOf(page, 'Vacuum');
  await toggleChoices(vacuum);
  await vacuum.getByText('Done together, or by someone else?').click();
  await vacuum.getByRole('checkbox', { name: 'Robin (you)' }).uncheck();
  await vacuum.getByRole('checkbox', { name: 'Alex' }).check();
  await vacuum.getByRole('button', { name: /^Mark as done: Vacuum, / }).click();
  await expect(vacuum).toContainText(waits);

  await page.unroute('**/plan?/completeBy');
  await leaveLists(page);
  arrive();
  await expect(vacuum).toContainText('Done today by Alex.');
  await expect(itemOf(page, 'Dishes')).toContainText(/Done today .*by you/);
});

test('without live updates, the plan loads once a task is sent', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'live-updates': false });
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim', { share: 0 });
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  await context.setOffline(true);
  await box(page, 'Dishes').click();
  await expect(itemOf(page, 'Dishes')).toContainText(waits);
  await context.setOffline(false);
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
  await expect(itemOf(page, 'Dishes')).toContainText(/Done today .*by you/);
  await expect(itemOf(page, 'Dishes')).not.toContainText(waits);
  await expect(box(page, 'Dishes')).toBeFocused();
});

test('a task whose answer is lost waits too', async ({ page, context, accounts, account }) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await open(page, `/households/${id}/plan`);
  await page.route('**/plan?/complete', (route) => route.abort());
  await box(page, 'Dishes').click();
  await expect(itemOf(page, 'Dishes')).toContainText(waits);

  // The connection comes back for good.
  await context.setOffline(true);
  await page.unroute('**/plan?/complete');
  await context.setOffline(false);
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
});

test('a task is sent soon, also when the first try after the connection is back fails', async ({
  page,
  context,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await open(page, `/households/${id}/plan`);
  await context.setOffline(true);
  await box(page, 'Dishes').click();
  await expect(itemOf(page, 'Dishes')).toContainText(waits);

  // The browser says that there is a connection a moment before requests get through.
  await page.route('**/plan?/complete', (route) => route.abort('internetdisconnected'), {
    times: 1,
  });
  const failed = page.waitForEvent('requestfailed', (request) =>
    request.url().endsWith('/plan?/complete'),
  );
  await context.setOffline(false);
  await failed;
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
});

test('signing out from the plan asks first while a task still waits to be sent', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await open(page, `/households/${id}/plan`);
  await page.route('**/plan?/complete', (route) => route.abort());
  await box(page, 'Dishes').click();
  await expect(itemOf(page, 'Dishes')).toContainText(waits);

  const asked: string[] = [];
  let agrees = false;
  page.on('dialog', (dialog) => {
    asked.push(dialog.message());
    void (agrees ? dialog.accept() : dialog.dismiss());
  });
  await openBarMenu(page);
  const signingOut = page.getByRole('button', { name: 'Sign out' });
  await signingOut.click();
  await expect.poll(() => asked).toEqual([expect.stringContaining('isn’t all sent yet')]);
  await expect(itemOf(page, 'Dishes')).toContainText(waits);
  // Nothing was sent: this device is still signed in.
  const device = await page.context().newPage();
  await device.goto('/security');
  await expect(device).toHaveURL('/security');

  // Asked once more, and not again as the page is left.
  agrees = true;
  await signingOut.click();
  await expect(page).toHaveURL('/sign-in');
  expect(asked).toHaveLength(2);
});

test('live updates load the plan only once nothing waits to be sent any more', async ({
  page,
  browser,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim', { share: 0 });
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.clock.install();
  await open(page, `/households/${id}/plan`);
  // The browser thinks there is a connection, and the stream is open.
  await page.route('**/plan?/complete', (route) => route.abort());
  await box(page, 'Dishes').click();
  await expect(itemOf(page, 'Dishes')).toContainText(waits);

  const device = await deviceOf(browser, 'other', flags);
  try {
    const other = await device.newPage();
    await signIn(other, account, `/households/${id}`);
    await other.goto(`/households/${id}/plan`);
    await box(other, 'Vacuum').click();
    await expect(itemOf(other, 'Vacuum')).toContainText(/Done today .*by you/);
  } finally {
    await device.close();
  }
  await page.clock.runFor(5000);
  await expect(itemOf(page, 'Vacuum')).not.toContainText('Done today');
  await expect(itemOf(page, 'Dishes')).toContainText(waits);

  // It tries again by itself, and only then does the plan load.
  await page.unroute('**/plan?/complete');
  await page.clock.runFor(30_000);
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
  await expect(itemOf(page, 'Dishes')).toContainText(/Done today .*by you/);
  await expect(itemOf(page, 'Vacuum')).toContainText(/Done today .*by you/);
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
  await open(page, `/households/${id}/settings`);
  const name = page.getByLabel('Household name');
  await name.fill('Elm Lane');
  await context.setOffline(true);
  await name.press('Enter');
  const said = page.getByText('There’s no connection, so this wasn’t sent.');
  await expect(said).toBeInViewport();
  await expect(name).toHaveValue('Elm Lane');
  await expect(name).toBeFocused();
  await expectAccessible(page, 'a form without a connection');

  // Each attempt says it again (UI-12), and the page stays where it is.
  const before = await said.elementHandle();
  const top = await page.evaluate(() => window.scrollY);
  await name.press('Enter');
  await expect.poll(() => before.evaluate((element) => element.isConnected)).toBe(false);
  await expect(said).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(top);

  // A button at the bottom of the window moves clear of the message once it is pressed (UI-7).
  await page.setViewportSize({ width: 320, height: 640 });
  const save = page.getByRole('button', { name: 'Save the settings' });
  await save.evaluate((button) => {
    window.scrollBy(0, button.getBoundingClientRect().bottom - window.innerHeight);
    button.focus({ preventScroll: true });
  });
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => {
      const [button, bar] = [await save.boundingBox(), await said.boundingBox()];
      return button && bar && button.y + button.height <= bar.y;
    })
    .toBe(true);
  await expect(save).toBeInViewport({ ratio: 1 });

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

test('signing out is never held back without a connection', async ({
  page,
  context,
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

  // Gone with the page it was about, as links still work here.
  await page.goto(`/households/${id}/settings`);
  await page.getByLabel('Household name').press('Enter');
  await expect(said).toBeVisible();
  await stepUp(page, 'Household');
  await expect(page).toHaveURL(new RegExp(`/households/${id}$`));
  await expect(said).toHaveCount(0);

  for (const from of ['/security', '/signed-in']) {
    await page.goto(from);
    // The page a new device gets has a button of its own.
    if (from === '/security') await signOut(page);
    else await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page).toHaveURL(/\/sign-in/);
    if (from === '/security') await signIn(page, account, `/households/${id}`);
  }
});

test.describe('over a bad connection', () => {
  let id = '';
  const plan = () => `/households/${id}/plan`;
  test.beforeEach(async ({ page, accounts, account }) => {
    await accounts.addSecondFactor(account.email);
    id = await accounts.addHousehold(account.email, 'Ash Lane');
    await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
    await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
    await accounts.addTask(id, { name: 'Bins', duration: 5, frequency: 'weekly' });
    await accounts.publishThisWeek(id);
    await signIn(page, account, `/households/${id}`);
  });

  /** Lets the requests to `url` hang, without any answer, until what this gives back is called. */
  const hang = async (page: Page, url: string) => {
    let hangs = true;
    await page.route(url, async (route) => {
      if (hangs) return;
      await route.fallback();
    });
    return () => (hangs = false);
  };

  /** Gives back what `page` said from now on, also while it changed. */
  const listen = async (page: Page) => {
    await page.evaluate(() => {
      const heard: string[] = [];
      Object.assign(window, { heard });
      new MutationObserver(() =>
        heard.push(document.querySelector('main')?.innerText ?? ''),
      ).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    return async () => {
      const heard = await page.evaluate(() => (window as unknown as { heard: string[] }).heard);
      expect(heard.length).toBeGreaterThan(0);
      return heard.join('\n');
    };
  };

  test('a connection that hangs is given up after a while, and what it held goes later', async ({
    page,
  }) => {
    await page.clock.install();
    await open(page, plan());
    const sending = () => page.waitForRequest('**/plan?/complete');
    const works = await hang(page, '**/plan?/complete');
    let sent = sending();
    await box(page, 'Dishes').click();
    await sent;
    await page.clock.runFor(16_000);
    await expect(itemOf(page, 'Dishes')).toContainText(waits);
    // Why isn't known: there may be a connection.
    await expect(page.getByText(/isn’t marked done yet, as it couldn’t be sent\./)).toBeVisible();
    await expect(box(page, 'Dishes')).toBeChecked();
    // Sent again by itself, it hangs again, and is given up again: it still can be taken back.
    sent = sending();
    await page.clock.runFor(30_000);
    await sent;
    const givenUp = page.waitForEvent('requestfailed');
    await page.clock.runFor(16_000);
    await givenUp;
    await box(page, 'Dishes').click();
    await expect(box(page, 'Dishes')).not.toBeChecked();

    // While it hangs once more, the browser hears of a new connection, which sends it at once.
    await box(page, 'Dishes').click();
    await page.clock.runFor(16_000);
    await expect(itemOf(page, 'Dishes')).toContainText(waits);
    sent = sending();
    await page.clock.runFor(30_000);
    await sent;
    works();
    await leaveLists(page);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
    await expect(itemOf(page, 'Dishes')).toContainText('Done today');
  });

  test('a task that goes through sends one that hangs again', async ({ page }) => {
    await page.clock.install();
    await open(page, plan());
    const works = await hang(page, '**/plan?/complete');
    await box(page, 'Dishes').click();
    await page.clock.runFor(16_000);
    await expect(itemOf(page, 'Dishes')).toContainText(waits);
    const sent = page.waitForRequest('**/plan?/complete');
    await page.clock.runFor(30_000);
    await sent;
    works();
    await box(page, 'Vacuum').click();
    await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
    await expect(box(page, 'Vacuum')).toBeChecked();
  });

  test('undoing over a connection that hangs says so, and keeps the plan open', async ({
    page,
  }) => {
    await page.clock.install();
    await open(page, plan());
    await box(page, 'Dishes').click();
    await expect(itemOf(page, 'Dishes')).toContainText('Done today');
    await hang(page, '**/plan?/undo');
    const sent = page.waitForRequest('**/plan?/undo');
    await box(page, 'Dishes').click();
    await sent;
    await page.clock.runFor(16_000);
    const said = page.getByRole('region', { name: 'That may not have gone through' });
    await expect(said).toContainText('No answer came.');
    await expect(said).toBeFocused();
    await expect(box(page, 'Dishes')).toBeChecked();
    await expectAccessible(page, 'an undo without an answer');
  });

  test('an undo without an answer stays said while the plan loads for something else', async ({
    page,
    context,
  }) => {
    await page.clock.install();
    await open(page, plan());
    await box(page, 'Dishes').click();
    await expect(itemOf(page, 'Dishes')).toContainText('Done today');
    await leaveLists(page);
    const works = await hang(page, '**/plan?/undo');
    const sent = page.waitForRequest('**/plan?/undo');
    await box(page, 'Dishes').press('Enter');
    await sent;

    // Something else changes meanwhile, which the plan shows only once the undo is given up.
    const other = await context.newPage();
    await other.goto(plan());
    await box(other, 'Vacuum').click();
    await expect(itemOf(other, 'Vacuum')).toContainText('Done today');
    await page.clock.runFor(16_000);
    await expect(itemOf(page, 'Vacuum')).toContainText('Done today');
    const said = page.getByRole('region', { name: 'That may not have gone through' });
    await expect(said).toContainText('No answer came.');
    await expect(said).toBeFocused();
    await expect(box(page, 'Dishes')).toBeChecked();

    // Once the plan shows that it is open again, there is nothing left to warn of.
    works();
    await openDone(ownList(other));
    await box(other, 'Dishes').click();
    await expect(box(page, 'Dishes')).not.toBeChecked();
    await expect(said).toHaveCount(0);
  });

  test('an undo without an answer says that tasks wait only while they do', async ({ page }) => {
    await page.clock.install();
    await open(page, plan());
    await box(page, 'Dishes').click();
    await expect(itemOf(page, 'Dishes')).toContainText('Done today');
    const works = await hang(page, '**/plan?/complete');
    await box(page, 'Vacuum').click();
    await page.clock.runFor(16_000);
    await expect(itemOf(page, 'Vacuum')).toContainText(waits);
    await hang(page, '**/plan?/undo');
    const sent = page.waitForRequest('**/plan?/undo');
    await box(page, 'Dishes').click();
    await sent;
    await page.clock.runFor(16_000);
    const said = page.getByRole('region', { name: 'That may not have gone through' });
    await expect(said).toContainText('tasks you marked done still have to be sent');

    works();
    await leaveLists(page);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByText('Sent and marked done: Vacuum.')).toBeVisible();
    await expect(said).toContainText('No answer came.');
    await expect(said).not.toContainText('still have to be sent');
    await expect(box(page, 'Dishes')).toBeChecked();
  });

  test('taking back what may have been sent doesn’t say that it is open again', async ({
    page,
  }) => {
    await page.clock.install();
    await open(page, plan());
    // The page shows what the server has only once this lets it.
    const mayLoad = Promise.withResolvers<undefined>();
    await page.route('**/__data.json*', async (route) => {
      await mayLoad.promise;
      await route.fallback();
    });
    // It gets there, but the answer doesn't.
    const arrived = Promise.withResolvers<undefined>();
    await page.route('**/plan?/complete', async (route) => {
      await route.fetch();
      arrived.resolve(undefined);
    });
    await box(page, 'Dishes').click();
    await arrived.promise;
    await page.clock.runFor(16_000);
    await expect(itemOf(page, 'Dishes')).toContainText(waits);
    await box(page, 'Dishes').click();
    const said = page.getByRole('region', { name: 'That may not have gone through' });
    await expect(said).toContainText('No answer came.');
    await expect(said).toBeFocused();
    await expect(page.getByText('Dishes is open again.')).toHaveCount(0);

    // Once the plan shows that it is done after all, there is nothing left to warn of.
    mayLoad.resolve(undefined);
    await leaveLists(page);
    await expect(itemOf(page, 'Dishes')).toContainText('Done today');
    await expect(said).toHaveCount(0);
    await expect(page.locator('body')).not.toBeFocused();
  });

  test('tapping again while a task is on its way sends nothing more', async ({ page }) => {
    await page.clock.install();
    await open(page, plan());
    let requests = 0;
    page.on('request', (request) => {
      if (request.url().endsWith('/plan?/complete')) requests += 1;
    });
    await hang(page, '**/plan?/complete');
    const sent = page.waitForRequest('**/plan?/complete');
    await box(page, 'Dishes').click();
    await sent;
    await page.clock.runFor(5000);
    await box(page, 'Dishes').click();
    await page.clock.runFor(11_000);
    await expect(itemOf(page, 'Dishes')).toContainText(waits);
    await box(page, 'Dishes').click();
    await expect(box(page, 'Dishes')).not.toBeChecked();
    // When a second one would be given up.
    await page.clock.runFor(8000);
    await expect(box(page, 'Dishes')).not.toBeChecked();
    expect(requests).toBe(1);
  });

  test('what waits stays when something else than the app answers', async ({ page }) => {
    await page.clock.install();
    await open(page, plan());
    await page.route('**/plan?/complete', (route) => route.abort());
    await box(page, 'Dishes').click();
    await expect(itemOf(page, 'Dishes')).toContainText(waits);
    await page.unroute('**/plan?/complete');
    await page.route('**/plan?/complete', (route) =>
      route.fulfill({ status: 404, contentType: 'text/plain', body: '404 page not found' }),
    );
    const answered = page.waitForResponse('**/plan?/complete');
    await page.clock.runFor(30_000);
    await (await answered).finished();
    await page.unroute('**/plan?/complete');
    await page.clock.runFor(30_000);
    await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
  });

  test('a load that is cut takes nothing away, and doesn’t ask', async ({ page, context }) => {
    const loading = page.waitForRequest('**/plan/__data.json?*');
    let cut = false;
    const held: Route[] = [];
    await page.route('**/plan/__data.json?*', async (route) => {
      if (cut) await route.abort();
      else held.push(route);
    });
    await page.goto(plan());
    await loading;
    await context.setOffline(true);
    await box(page, 'Dishes').click();
    await expect(itemOf(page, 'Dishes')).toContainText(waits);
    const asked: string[] = [];
    page.on('dialog', (dialog) => {
      asked.push(dialog.message());
      void dialog.dismiss();
    });
    const failed = page.waitForEvent('requestfailed', (request) =>
      request.url().includes('/plan/__data.json?'),
    );
    cut = true;
    for (const route of held) await route.abort();
    await failed;
    await expect(itemOf(page, 'Dishes')).toContainText(waits);
    await context.setOffline(false);
    await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
    expect(asked).toEqual([]);
  });

  test('signed out meanwhile, the plan asks to sign in, and sends it after that', async ({
    page,
    context,
    account,
  }) => {
    await page.clock.install();
    await open(page, plan());
    await context.setOffline(true);
    await box(page, 'Dishes').click();
    await expect(itemOf(page, 'Dishes')).toContainText(waits);
    await context.clearCookies({ name: /session/ });
    await context.setOffline(false);
    await expect(page.getByText(/^You’re signed out, so what you marked done/)).toBeVisible();
    await expect(page.getByText(/as it couldn’t be sent/)).toHaveCount(0);
    await expect(itemOf(page, 'Dishes')).toContainText(waits);
    await expectAccessible(page, 'signed out while a task waits');

    const opened = page.waitForEvent('popup');
    await page.getByRole('link', { name: 'Sign in (opens in a new tab)' }).click();
    const tab = await opened;
    await expect(tab).toHaveURL(`/sign-in?next=${plan()}`);
    await signIn(tab, account, `/households/${id}`);
    await page.clock.runFor(30_000);
    await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
    await expect(page.getByText(/^You’re signed out/)).toHaveCount(0);
  });

  for (const member of [true, false]) {
    test(`a page forgets what waits when someone else signs in on it, ${member ? 'a member' : 'of no household'}`, async ({
      page,
      context,
      accounts,
      account,
    }, testInfo) => {
      const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
      await accounts.add(alex);
      if (member) await accounts.addMember(alex.email, id, 'Alex');
      await page.clock.install();
      await open(page, plan());
      await page.route('**/plan?/complete', (route) => route.abort());
      await box(page, 'Dishes').click();
      await expect(itemOf(page, 'Dishes')).toContainText(waits);

      await context.clearCookies({ name: /session/ });
      const tab = await context.newPage();
      await signIn(tab, alex, member ? `/households/${id}` : '/');
      await page.unroute('**/plan?/complete');
      const heard = await listen(page);
      await page.clock.runFor(30_000);
      const theirs = member
        ? page.getByRole('region', { name: 'Alex (you)' })
        : page.getByRole('heading', { name: 'You can’t open this page' });
      await expect(theirs).toBeVisible();
      await expect(page.getByText(waits)).toHaveCount(0);
      expect(await heard()).not.toMatch(/any more|Sent and marked done/);
      await expect(page.getByRole('status').filter({ hasText: 'Dishes' })).toHaveCount(0);
      if (!member) return;
      await tab.goto(plan());
      await expect(tab.getByRole('region', { name: 'Robin' })).toContainText('0 of 3 done');
    });
  }

  for (const queued of [true, false]) {
    test(`a page forgets what waits when someone else signs in on it, ${queued ? 'halfway' : 'before it waits'}`, async ({
      page,
      context,
      accounts,
      account,
    }, testInfo) => {
      const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
      await accounts.add(alex);
      await accounts.addMember(alex.email, id, 'Alex');
      await page.clock.install();
      await open(page, plan());
      // One goes through first when some are queued; the next one hangs.
      let through = queued ? 1 : 0;
      const held = Promise.withResolvers<undefined>();
      await page.route('**/plan?/complete', async (route) => {
        if (through === 0) {
          held.resolve(undefined);
          return;
        }
        through -= 1;
        await route.fallback();
      });
      if (queued) await context.setOffline(true);
      await box(page, 'Dishes').click();
      if (queued) {
        await box(page, 'Vacuum').click();
        await expect(itemOf(page, 'Vacuum')).toContainText(waits);
        await context.setOffline(false);
      }
      await held.promise;

      await context.clearCookies({ name: /session/ });
      const tab = await context.newPage();
      await signIn(tab, alex, `/households/${id}`);
      // What Alex sends from the open page loads the plan with it: Alex's now.
      const bins = itemOf(page, 'Bins');
      await toggleChoices(bins);
      await bins.getByText('Done together, or by someone else?').click();
      await bins.getByRole('checkbox', { name: 'Robin (you)' }).uncheck();
      await bins.getByRole('checkbox', { name: 'Alex' }).check();
      const givenUp = page.waitForEvent('requestfailed', (request) =>
        request.url().endsWith('/plan?/complete'),
      );
      await bins.getByRole('button', { name: /^Mark as done: Bins, / }).click();
      await expect(page.getByRole('region', { name: 'Alex (you)' })).toBeVisible();
      const nothingSaid = async () => {
        await expect(page.getByText(waits)).toHaveCount(0);
        await expect(
          page.getByText(/any more|Sent and marked done|isn’t marked done yet/),
        ).toHaveCount(0);
      };
      await page.clock.runFor(16_000);
      await givenUp;
      await nothingSaid();
      await page.unroute('**/plan?/complete');
      await page.clock.runFor(31_000);
      await nothingSaid();
      await tab.goto(plan());
      const undone = queued ? 'Vacuum' : 'Dishes';
      await unfold(tab.getByRole('region', { name: 'Robin' }));
      await expect(itemOf(tab, undone)).toBeVisible();
      await expect(itemOf(tab, undone)).not.toContainText('Done today');
    });
  }

  test('a task sent after its week says that the week is over', async ({ page, context }) => {
    await open(page, plan());
    await context.setOffline(true);
    await box(page, 'Dishes').click();
    await expect(itemOf(page, 'Dishes')).toContainText(waits);
    // As the server answers then, which its own tests check.
    await page.route('**/plan?/complete', (route) =>
      route.fulfill({
        json: { type: 'failure', status: 409, data: '[{"problem":1},"week-over"]' },
      }),
    );
    await context.setOffline(false);
    await expect(
      page.getByText('Dishes can’t be marked done any more: its week is over.'),
    ).toBeVisible();
    await expect(box(page, 'Dishes')).not.toBeChecked();
  });
});
