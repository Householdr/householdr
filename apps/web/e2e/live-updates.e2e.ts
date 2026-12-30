import type { TestAccount, testAccounts } from '@householdr/auth/testing';
import type { Browser, Page, Request, Route } from '@playwright/test';
import { testWhatsNewCookie } from '../src/lib/server/forced-whats-new';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  openMember,
  signIn,
  test,
} from './fixtures';
import { toggleChoices, unfold } from './plan';

// Open pages follow what others change, without moving anything under their reader (ADR-0019 §1–§4).
// The test helpers change the household from a process other than the server's, as the worker does.

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** Opens `path` and waits until the page's stream is open, so it hears whatever comes next. */
const openLive = async (page: Page, path: string) => {
  const stream = page.waitForResponse((response) => response.url().endsWith('/live'));
  await page.goto(path);
  expect((await stream).status()).toBe(200);
};

/** Whether `request` loads an open page again. */
const isLoad = (request: Request) => request.url().includes('__data.json');

/**
 * Signs in on household `id`'s page and waits until it has loaded again, as a page does once its
 * stream is open. A test that waits for a load, holds one or counts them from there would otherwise
 * get this one, which going to another page cuts off.
 */
const signInAndSettle = async (page: Page, account: TestAccount, id: string) => {
  const again = page.waitForEvent('requestfinished', isLoad);
  await signIn(page, account, `/households/${id}`);
  await again;
};

/** Waits until a load that was answered has surely changed the page. */
const settled = (page: Page) => page.waitForTimeout(300);

/** What the page tells whoever hears it. */
const said = (page: Page) => page.locator('[aria-live="polite"].sr-only');

/** `task` in this week's plan: from Saturday on, a head sees next week's draft as well (ADR-0006 §2). */
const itemOf = (page: Page, task: string) =>
  page
    .getByRole('region', { name: /^This week: / })
    .getByRole('listitem')
    .filter({ hasText: task });

/** What `member` has in this week's plan. */
const itemsOf = (page: Page, member: string) =>
  page
    .getByRole('region', { name: /^This week: / })
    .getByRole('region', { name: member })
    .getByRole('listitem');

/** Opens what `member` has in this week's plan. */
const unfoldThisWeek = (page: Page, member: string) =>
  unfold(page.getByRole('region', { name: /^This week: / }).getByRole('region', { name: member }));

/** Has `alex`, a head of household `id`, take Vacuum over from Robin on a device of their own. */
const takeVacuum = async (browser: Browser, alex: TestAccount, id: string) => {
  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/plan`);
    await unfoldThisWeek(other, 'Robin');
    const vacuum = itemOf(other, 'Vacuum');
    await toggleChoices(vacuum);
    await vacuum.getByText('Move to someone else').click();
    await vacuum.getByRole('radio', { name: 'Alex (you)' }).check();
    await vacuum.getByRole('button', { name: /^Move: Vacuum/ }).click();
    await expect(itemsOf(other, 'Alex (you)')).toHaveCount(1);
  } finally {
    await device.close();
  }
};

/** Marks the page as loaded, so a test can tell that it was never loaded anew. */
const mark = (page: Page) => page.evaluate(() => (document.body.dataset.kept = 'yes'));
const expectKept = (page: Page) => expect(page.locator('body')).toHaveAttribute('data-kept', 'yes');

test('a plan shows what another member does, as it happens', async ({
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
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await openLive(other, `/households/${id}/plan`);
    await mark(other);
    await expect(other.getByText('There’s no plan to show yet.')).toBeVisible();

    // The plan is published by another process than the server.
    await accounts.publishThisWeek(id);
    const alexs = other.getByRole('region', { name: 'Alex (you)' }).getByRole('listitem');
    await expect(alexs).toHaveCount(2);
    await expect(said(other)).toHaveText('The plan changed.');

    // A head marks a task of Alex's done: Alex's page shows it, their focus and what they look at as they were.
    await signIn(page, account, `/households/${id}`);
    await openLive(page, `/households/${id}/plan`);
    // What Alex may do with their other task, which is below this one.
    await expect(alexs).toContainText(['Dishes', 'Vacuum']);
    const below = itemOf(other, 'Vacuum').locator('summary').first();
    await below.focus();
    await expect(below).toBeFocused();
    // Where it is on the screen: the task above it stays as high as it was.
    const place = () => below.evaluate((row) => Math.round(row.getBoundingClientRect().top));
    const before = await place();
    await unfoldThisWeek(page, 'Alex');
    const dishes = itemOf(page, 'Dishes');
    await toggleChoices(dishes);
    await dishes.getByText('Someone did it?').click();
    const who = dishes.getByRole('group', { name: 'Who did it?' });
    await who.getByRole('checkbox', { name: 'Alex' }).check();
    await who.getByRole('checkbox', { name: 'Robin (you)' }).uncheck();
    await dishes.getByRole('button', { name: /^Mark as done: Dishes, / }).click();
    await expect(alexs.filter({ hasText: 'Dishes' })).toContainText(/Done .*by you/);
    await expect(said(other)).toHaveText('Dishes: done by you.');
    await expect(below).toBeFocused();
    expect(await place()).toBe(before);
    // Whoever did it hears it from the page itself, not a second time.
    await expect(said(page)).toBeEmpty();

    // The head gives Alex's other task to themselves: only that the plan changed is said.
    const stays = itemOf(other, 'Dishes').getByRole('checkbox');
    await stays.focus();
    const vacuum = itemOf(page, 'Vacuum');
    await toggleChoices(vacuum);
    await vacuum.getByText('Move to someone else').click();
    await vacuum.getByRole('radio', { name: 'Robin (you)' }).check();
    await vacuum.getByRole('button', { name: /^Move: Vacuum/ }).click();
    await expect(alexs).toHaveCount(1);
    await expect(said(other)).toHaveText('The plan changed.');
    await expect(stays).toBeFocused();
    await expectKept(other);
    await expectAccessible(other, 'a plan that followed changes');
  } finally {
    await device.close();
  }
});

test('a tap lands on the task it was meant for, whatever someone else does meanwhile (UI-12)', async ({
  page,
  browser,
  accounts,
  account,
  isMobile,
}, testInfo) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex', 'head');
  await accounts.addSecondFactor(alex.email);
  await accounts.setShare(id, alex.email, 0);
  for (const name of ['Bins', 'Dishes', 'Vacuum']) {
    await accounts.addTask(id, { name, duration: 20, frequency: 'weekly' });
  }
  await accounts.publishThisWeek(id);
  await signInAndSettle(page, account, id);
  const first = page.waitForEvent('requestfinished', isLoad);
  await openLive(page, `/households/${id}/plan`);
  await first;
  await settled(page);

  const rows = itemsOf(page, 'Robin (you)');
  await expect(rows).toHaveCount(3);
  const names = await rows.locator('summary[id$="-choices"]').allInnerTexts();
  const [top = '', , bottom = ''] = names.map((text) => text.split('\n')[0] ?? '');
  // At the top of the page, with the reason of the first one open to be read.
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await toggleChoices(rows.first());
  const reason = rows.first().getByText('You were the only one who could do it then.');
  await expect(reason).toBeVisible();
  const tops = () =>
    rows.evaluateAll((all) => all.map((row) => Math.round(row.getBoundingClientRect().top)));
  const before = await tops();
  const box = await rows.last().getByRole('checkbox').boundingBox();
  if (!box) throw new Error('No box to tick');

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/plan`);
    await unfoldThisWeek(other, 'Robin');
    const task = itemOf(other, top);
    await toggleChoices(task);
    await task.getByText('Someone did it?').click();
    await task.getByRole('button', { name: /^Mark as done: / }).click();
    // That someone else says so is what the reader sees at once (ADR-0002).
    await expect(rows.first().getByText('Logged by Alex.')).toBeVisible();
  } finally {
    await device.close();
  }
  await settled(page);
  expect(await tops()).toEqual(before);
  // Who reads the reason goes on reading it.
  await expect(reason).toBeVisible();
  await expect(rows.first().getByText('Done together, or by someone else?')).toBeHidden();

  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await (isMobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  await expect(itemOf(page, bottom).getByRole('checkbox')).toBeChecked();
  await expect(page.getByRole('checkbox', { name: /^Done: /, checked: true })).toHaveCount(2);
  // Closed and opened again, it says all of it.
  await toggleChoices(rows.first());
  await toggleChoices(rows.first());
  await expect(rows.first().getByText(/^Done today at .* by you\.$/)).toBeVisible();
});

for (const [size, frequency] of [
  ['longer than the window', 'daily'],
  ['that fits the window', 'weekly'],
] as const) {
  test(`nothing comes or goes above the lists while a plan ${size} is open (UI-12)`, async ({
    page,
    browser,
    baseURL,
    context,
    accounts,
    account,
    isMobile,
  }, testInfo) => {
    const approval = { ...flags, 'child-approval': true };
    await forceFlags(context, baseURL, approval);
    await accounts.addSecondFactor(account.email);
    const id = await accounts.addHousehold(account.email, 'Ash Lane');
    const kim = { email: `${testInfo.testId}-kim@example.org`, password: account.password };
    await accounts.add(kim);
    await accounts.addMember(kim.email, id, 'Kim', 'child');
    for (const name of ['Bins', 'Dishes', 'Vacuum', 'Windows']) {
      await accounts.addTask(id, { name, duration: 20, frequency });
    }
    await accounts.publishThisWeek(id);
    await signIn(page, account, `/households/${id}`);
    await page.goto(`/households/${id}/approvals`);
    await page.getByRole('button', { name: 'Turn on approval for Kim' }).click();
    await expect(page.getByRole('status')).toHaveText('Approval is on for Kim.');

    const open = async () => {
      const first = page.waitForEvent('requestfinished', isLoad);
      await openLive(page, `/households/${id}/plan`);
      await first;
      await settled(page);
      // The browser goes back to where the page was scrolled to when it opens the same one.
      await page.evaluate(() => {
        scrollTo({ top: 0, behavior: 'instant' });
      });
    };
    await open();
    if (!isMobile) {
      const fits = await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight);
      expect(fits).toBe(frequency === 'weekly');
    }
    const row = page.getByRole('main').getByRole('link', { name: 'Approval of children’s tasks' });
    await expect(row).toHaveCount(0);
    const task = itemsOf(page, 'Robin (you)').first();
    const top = () => task.evaluate((element) => Math.round(element.getBoundingClientRect().top));
    const before = await top();
    const kims = page.getByRole('region', { name: 'Kim' });

    const device = await deviceOf(browser, 'kim', approval);
    try {
      const other = await device.newPage();
      await signIn(other, kim, `/households/${id}`);
      await other.goto(`/households/${id}/plan`);
      const box = itemsOf(other, 'Kim (you)').first().getByRole('checkbox');
      await box.click();
      await expect(kims).toContainText(/\b1 of \d+ done/);
      expect(await top()).toBe(before);
      await expect(row).toHaveCount(0);

      // Once the plan is opened again it is there, and stays when nothing waits any more.
      await open();
      await expect(row).toBeInViewport();
      await expect(kims).toContainText('1 waits for approval');
      const lower = await top();
      await box.click();
      await expect(kims).not.toContainText('waits for approval');
      expect(await top()).toBe(lower);
      await expect(row).toBeVisible();
    } finally {
      await device.close();
    }
  });
}

test('approving what a child did takes away only that it waits (UI-12)', async ({
  page,
  browser,
  baseURL,
  context,
  accounts,
  account,
}, testInfo) => {
  test.slow();
  const approval = { ...flags, 'child-approval': true };
  await forceFlags(context, baseURL, approval);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const [kim, alex] = ['kim', 'alex'].map((name) => ({
    email: `${testInfo.testId}-${name}@example.org`,
    password: account.password,
  }));
  if (!kim || !alex) throw new Error('No one to sign in');
  await accounts.add(kim);
  await accounts.addMember(kim.email, id, 'Kim', 'child');
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex', 'head');
  await accounts.addSecondFactor(alex.email);
  await accounts.setShare(id, account.email, 0);
  await accounts.setShare(id, alex.email, 0);
  for (const name of ['Bins', 'Dishes', 'Vacuum']) {
    await accounts.addTask(id, { name, duration: 20, frequency: 'weekly' });
  }
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/approvals`);
  await page.getByRole('button', { name: 'Turn on approval for Kim' }).click();
  await expect(page.getByRole('status')).toHaveText('Approval is on for Kim.');

  const waits = 'This counts once a head approves it.';
  const topOf = (on: Page) =>
    itemOf(on, 'Vacuum').evaluate((row) => Math.round(row.getBoundingClientRect().top));
  const [kims, alexs] = [
    await deviceOf(browser, 'kim', approval),
    await deviceOf(browser, 'alex', approval),
  ];
  try {
    // Kim did one with Robin, and is asked how hard another was, which half of the times are.
    const child = await kims.newPage();
    await signIn(child, kim, `/households/${id}`);
    await openLive(child, `/households/${id}/plan`);
    const together = itemOf(child, 'Bins');
    await toggleChoices(together);
    await together.getByText('Done together, or by someone else?').click();
    await together.getByRole('checkbox', { name: 'Robin' }).check();
    await together.getByRole('button', { name: /^Mark as done: / }).click();
    await expect(together).toContainText(waits);
    const dishes = itemOf(child, 'Dishes');
    const box = dishes.getByRole('checkbox', { name: /^Done: Dishes, / });
    const question = child.getByRole('group', { name: 'How hard was “Dishes” this time?' });
    await expect(async () => {
      if (await box.isChecked()) await box.click();
      await expect(box).not.toBeChecked();
      await box.click();
      await expect(box).toBeChecked();
      await expect(question).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 60_000, intervals: [0] });

    const other = await alexs.newPage();
    await signIn(other, alex, `/households/${id}`);
    await openLive(other, `/households/${id}/plan`);
    await unfoldThisWeek(other, 'Kim');
    const seen = itemOf(other, 'Bins');
    await toggleChoices(seen);
    const undo = seen.getByRole('button', { name: /^Undo: / });
    await expect(undo).toBeVisible();
    await expect(seen.getByText(waits)).toBeVisible();
    const tops = [await topOf(child), await topOf(other)];

    // Robin approves both. Open plans show it once something else is done.
    await page.goto(`/households/${id}/approvals`);
    const list = page.getByRole('list', { name: 'Waiting for approval' });
    for (const left of [1, 0]) {
      await list
        .getByRole('button', { name: /^Approve: / })
        .first()
        .click();
      await expect(list.getByRole('listitem')).toHaveCount(left);
    }
    await page.goto(`/households/${id}/plan`);
    await unfoldThisWeek(page, 'Kim');
    const last = itemOf(page, 'Vacuum');
    await toggleChoices(last);
    await last.getByText('Someone did it?').click();
    await last.getByRole('button', { name: /^Mark as done: / }).click();

    await expect(itemOf(child, 'Vacuum')).toContainText('Logged by Robin.');
    await expect(child.getByText(waits)).toHaveCount(0);
    await expect(question).toBeVisible();
    await expect(itemOf(other, 'Vacuum')).toContainText('Done today by Kim.');
    await expect(other.getByText(waits)).toHaveCount(0);
    await expect(undo).toBeVisible();
    await expect(seen.getByText('Logged by Kim.')).toBeVisible();
    await expect(seen.getByText('Any day this week').filter({ visible: true })).toHaveCount(1);
    expect([await topOf(child), await topOf(other)]).toEqual(tops);
  } finally {
    await kims.close();
    await alexs.close();
  }
});

test('a form being filled in is never replaced: a message offers to load the page', async ({
  page,
  browser,
  accounts,
  account,
}, testInfo) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex', 'head');
  await accounts.addSecondFactor(alex.email);

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await openLive(other, `/households/${id}/settings`);
    const name = other.getByLabel('Household name');
    await name.fill('Alex’s place');

    await signIn(page, account, `/households/${id}`);
    await openLive(page, `/households/${id}/settings`);
    await page.getByLabel('Household name').fill('Elm Lane');
    await page.getByRole('button', { name: 'Save the settings' }).click();
    await expect(page.getByRole('status')).toHaveText('The settings are saved.');

    const load = other.getByRole('button', { name: 'Load again' });
    await expect(load).toBeVisible();
    await expect(said(other)).toHaveText(/^This page may have changed\./);
    await expect(name).toHaveValue('Alex’s place');
    await expect(name).toBeFocused();
    await expectAccessible(other, 'a form whose page may have changed');
    // At 320 px nothing sticks out of the page (UI-7).
    await other.setViewportSize({ width: 320, height: 640 });
    expect(await other.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
    await expect(load).toBeInViewport();

    await load.press('Enter');
    await expect(name).toHaveValue('Elm Lane');
    await expect(load).toHaveCount(0);
    // Whoever saved it is told nothing more.
    await expect(page.getByRole('button', { name: 'Load again' })).toHaveCount(0);

    // A change of their own, made in another tab, doesn't replace it either.
    await name.fill('Alex’s place');
    const tab = await device.newPage();
    await tab.goto(`/households/${id}/settings`);
    await tab.getByLabel('Household name').fill('Oak Lane');
    await tab.getByRole('button', { name: 'Save the settings' }).click();
    await expect(tab.getByRole('status')).toHaveText('The settings are saved.');
    await expect(load).toBeVisible();
    await expect(name).toHaveValue('Alex’s place');
    // Robin, who only looks at the settings by now, sees them change.
    await expect(page.getByLabel('Household name')).toHaveValue('Oak Lane');

    // Sent after all, it says what it conflicts with, and stays as it is while others go on.
    await other.getByRole('button', { name: 'Save the settings' }).click();
    const conflict = other.getByRole('region', { name: 'Saving didn’t work' });
    await expect(conflict).toBeFocused();
    await page.getByLabel('Household name').fill('Birch Lane');
    await page.getByRole('button', { name: 'Save the settings' }).click();
    await expect(page.getByRole('status')).toHaveText('The settings are saved.');
    await expect(load).toBeVisible();
    await expect(conflict).toBeFocused();
    await expect(name).toHaveValue('Alex’s place');
  } finally {
    await device.close();
  }
});

test('what is entered while the page loads again stays', async ({ page, accounts, account }) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signInAndSettle(page, account, id);
  // A slow answer to the load that follows opening the page.
  let answer = () => {};
  const typed = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/__data.json*', async (route) => {
    await typed;
    await route.continue();
  });
  const loading = page.waitForRequest('**/__data.json*');
  await page.goto(`/households/${id}/settings`);
  await loading;
  const name = page.getByLabel('Household name');
  await name.fill('Elm Lane');
  await page.getByLabel('Country').selectOption({ label: 'Netherlands' });
  const loaded = page.waitForResponse('**/__data.json*');
  answer();
  await (await loaded).finished();
  await page.getByRole('button', { name: 'Save the settings' }).click();
  await expect(page.getByRole('status')).toHaveText('The settings are saved.');
  await expect(name).toHaveValue('Elm Lane');
  await expect(page.getByLabel('Country').locator('option:checked')).toHaveText('Netherlands');
  await expect(page.getByLabel('Time zone')).toHaveValue('Europe/Amsterdam');
});

/** Holds the page's next load again, until `answer` gives what becomes of its request. */
const holdLoad = async (page: Page) => {
  let answer: (how: (route: Route) => Promise<void>) => void = () => {};
  const how = new Promise<(route: Route) => Promise<void>>((resolve) => (answer = resolve));
  await page.route('**/__data.json*', async (route) => (await how)(route), { times: 1 });
  return { loading: page.waitForRequest('**/__data.json*'), answer };
};

test('an open plan loads once as the household’s day turns, for someone alone too', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await page.clock.install();
  await signInAndSettle(page, account, id);
  const first = page.waitForEvent('requestfinished', isLoad);
  await openLive(page, `/households/${id}/plan`);
  await first;
  await settled(page);
  await mark(page);
  let loads = 0;
  page.on('request', (request) => {
    if (isLoad(request)) loads += 1;
  });
  await page.mouse.move(0, 0);
  const turned = page.waitForEvent('requestfinished', isLoad);
  // Past midnight in the household, wherever the day is now.
  await page.clock.fastForward('25:00:00');
  await turned;
  await settled(page);
  await expect(itemOf(page, 'Dishes')).toHaveCount(1);
  await expect(said(page)).toBeEmpty();
  await expectKept(page);
  expect(loads).toBe(1);
});

test('says that the plan changed as another week begins by itself', async ({
  page,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await page.clock.install();
  await signInAndSettle(page, account, id);
  const first = page.waitForEvent('requestfinished', isLoad);
  await openLive(page, `/households/${id}/plan`);
  await first;
  await settled(page);
  await page.mouse.move(0, 0);
  // The server's clock stays where it is, so its answer gets the next week's Monday.
  const today = Temporal.Now.plainDateISO('Europe/Brussels');
  const monday = today.subtract({ days: today.dayOfWeek - 1 });
  await page.route('**/__data.json*', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replaceAll(
      `"${monday.toString()}"`,
      `"${monday.add({ weeks: 1 }).toString()}"`,
    );
    await route.fulfill({ response, body });
  });
  await expect(said(page)).toBeEmpty();
  await page.clock.fastForward('25:00:00');
  await expect(said(page)).toHaveText('The plan changed.');
});

test('the day turning takes neither an open choice away nor a task that waits to be sent', async ({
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
  await accounts.publishThisWeek(id);
  await page.clock.install();
  await signInAndSettle(page, account, id);
  const first = page.waitForEvent('requestfinished', isLoad);
  await openLive(page, `/households/${id}/plan`);
  await first;
  await settled(page);
  let loads = 0;
  page.on('request', (request) => {
    if (isLoad(request)) loads += 1;
  });
  const dishes = itemOf(page, 'Dishes');
  await toggleChoices(dishes);
  await dishes.getByText('Move to someone else').click();
  await page.mouse.move(0, 0);
  await page.clock.fastForward('25:00:00');
  await expect(page.getByRole('button', { name: 'Load again' })).toBeVisible();
  await expect(dishes.getByRole('group', { name: 'Who does it?' })).toBeVisible();
  expect(loads).toBe(0);
  let loaded = page.waitForEvent('requestfinished', isLoad);
  await toggleChoices(dishes);
  await page.mouse.move(0, 0);
  await loaded;
  await settled(page);
  expect(loads).toBe(1);

  await context.setOffline(true);
  await page.getByRole('checkbox', { name: /^Done: Dishes, / }).click();
  await page.mouse.move(0, 0);
  await page.clock.fastForward('25:00:00');
  await expect(dishes).toContainText('Not sent yet.');
  expect(loads).toBe(1);
  loaded = page.waitForEvent('requestfinished', isLoad);
  await context.setOffline(false);
  await loaded;
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
});

test('a page whose stream is gone stays as it is, and loads again once the stream is back', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim', { share: 0 });
  await accounts.setShare(id, account.email, 100);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signInAndSettle(page, account, id);

  // The first stream opens once a choice is open, so its load waits, and then the server goes down.
  let open = () => {};
  const chosen = new Promise<void>((resolve) => (open = resolve));
  let restart = () => {};
  const up = new Promise<void>((resolve) => (restart = resolve));
  let streams = 0;
  let isUp = false;
  await page.route('**/live', async (route) => {
    streams += 1;
    if (streams === 1) {
      await chosen;
      await route.fulfill({ contentType: 'text/event-stream', body: 'retry: 100\n\n' });
      return;
    }
    await up;
    await route.continue();
  });
  await page.route('**/__data.json*', (route) => (isUp ? route.continue() : route.abort()));
  await page.goto(`/households/${id}/plan`);
  await mark(page);
  const summary = page.locator('summary[id$="-choices"]');
  await summary.click();
  await page.getByText('Done together, or by someone else?').click();
  open();
  await expect.poll(() => streams).toBe(2);

  await summary.click();
  await page.mouse.move(0, 0);
  // Longer than it takes to look whether the page is free.
  await page.waitForTimeout(2500);
  await expect(summary).toBeVisible();
  await expectKept(page);

  await accounts.draftNextWeek(id);
  isUp = true;
  restart();
  await expect(page.getByRole('heading', { name: 'Next week' })).toBeVisible();
  await expectKept(page);
});

test('what was entered while the page loaded again doesn’t come back once its form went through', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signInAndSettle(page, account, id);
  const { loading, answer } = await holdLoad(page);
  await page.goto(`/households/${id}/settings`);
  await loading;
  const name = page.getByLabel('Household name');
  // Saved without the spaces, while that load is still under way.
  await name.fill('  Elm Lane  ');
  await page.getByRole('button', { name: 'Save the settings' }).click();
  await expect(page.getByRole('status')).toHaveText('The settings are saved.');
  await expect(name).toHaveValue('Elm Lane');
  const loaded = page.waitForEvent('requestfinished', isLoad);
  answer((route) => route.continue());
  await loaded;
  await settled(page);
  await expect(name).toHaveValue('Elm Lane');
});

test('someone who was added doesn’t come back into the emptied form after a slow load', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signInAndSettle(page, account, id);
  await page.goto(`/households/${id}/members/new/adult`);
  const { loading, answer } = await holdLoad(page);
  const add = page.getByRole('main').locator('form');
  const name = add.getByLabel('Name');
  await name.fill('Sam');
  await add.getByRole('button').click();
  // The load after adding, which is still under way.
  await loading;
  await expect(name).toHaveValue('');
  const loaded = page.waitForEvent('requestfinished', isLoad);
  answer((route) => route.continue());
  await loaded;
  await settled(page);
  await expect(page.getByRole('status').filter({ hasText: 'Sam' })).toBeVisible();
  await expect(name).toHaveValue('');
});

for (const change of ['name', 'country'] as const) {
  test(`saving only another ${change} leaves the other settings as they were`, async ({
    page,
    accounts,
    account,
  }) => {
    await accounts.addSecondFactor(account.email);
    const id = await accounts.addHousehold(account.email, 'Ash Lane');
    await signIn(page, account, `/households/${id}`);
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    const name = page.getByLabel('Household name');
    const country = page.getByLabel('Country').locator('option:checked');
    const zone = page.getByLabel('Time zone');
    const language = page.getByLabel('Language').locator('option:checked');
    await expect(name).toHaveValue('Ash Lane');
    const spoken = await language.textContent();
    if (change === 'name') await name.fill('Elm Lane');
    else await page.getByLabel('Country').selectOption({ label: 'Netherlands' });
    await page.getByRole('button', { name: 'Save the settings' }).click();
    await expect(page.getByRole('status')).toHaveText('The settings are saved.');
    // Also after the load that follows the change.
    await settled(page);
    await expect(name).toHaveValue(change === 'name' ? 'Elm Lane' : 'Ash Lane');
    await expect(country).toHaveText(change === 'name' ? 'Belgium' : 'Netherlands');
    await expect(zone).toHaveValue(change === 'name' ? 'Europe/Brussels' : 'Europe/Amsterdam');
    await expect(language).toHaveText(spoken ?? '');
  });
}

const chosenLast = [
  { last: 'Spain', zone: 'Europe/Madrid' },
  { last: 'Netherlands', zone: 'Europe/Amsterdam' },
];
for (const { last, zone: itsZone } of chosenLast) {
  test(`what was chosen while the page loads again stays as it was chosen last: ${last}`, async ({
    page,
    accounts,
    account,
  }) => {
    await accounts.addSecondFactor(account.email);
    const id = await accounts.addHousehold(account.email, 'Ash Lane');
    await signInAndSettle(page, account, id);
    const { loading, answer } = await holdLoad(page);
    await page.goto(`/households/${id}/settings`);
    await loading;
    const country = page.getByLabel('Country');
    const zone = page.getByLabel('Time zone');
    await country.selectOption({ label: 'Spain' });
    await zone.selectOption('Atlantic/Canary');
    // Each country chooses its own time zone, also when it is chosen again.
    for (const label of ['France', last]) await country.selectOption({ label });
    await expect(zone).toHaveValue(itsZone);
    const loaded = page.waitForEvent('requestfinished', isLoad);
    answer((route) => route.continue());
    await loaded;
    await settled(page);
    await expect(country.locator('option:checked')).toHaveText(last);
    await expect(zone).toHaveValue(itsZone);
  });
}

test('what is entered before the page’s code runs stays when it loads again', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  let run = () => {};
  const running = new Promise<void>((resolve) => (run = resolve));
  await page.route('**/*.js', async (route) => {
    await running;
    await route.continue();
  });
  const opening = page.goto(`/households/${id}/settings`);
  const name = page.getByLabel('Household name');
  await name.fill('Elm Lane');
  const loaded = page.waitForEvent('requestfinished', isLoad);
  run();
  await opening;
  await loaded;
  await settled(page);
  await expect(name).toHaveValue('Elm Lane');
});

test('a page without a connection stays as it is, and loads again once it is back', async ({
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
  await accounts.addMember(alex.email, id, 'Alex', 'head');
  await accounts.addSecondFactor(alex.email);
  await accounts.setShare(id, alex.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signInAndSettle(page, account, id);
  const first = page.waitForEvent('requestfinished', isLoad);
  await openLive(page, `/households/${id}/plan`);
  await first;
  await mark(page);
  const summary = itemOf(page, 'Dishes').locator('summary[id$="-choices"]');
  await summary.click();
  await itemOf(page, 'Dishes').getByText('Done together, or by someone else?').click();

  // The other task goes to Alex while a choice is open.
  await takeVacuum(browser, alex, id);
  await expect(page.getByRole('button', { name: 'Load again' })).toBeVisible();
  await context.setOffline(true);
  await summary.click();
  await page.mouse.move(0, 0);
  // Longer than it takes to look whether the page is free.
  await page.waitForTimeout(2500);
  await expect(itemsOf(page, 'Robin (you)')).toHaveCount(2);
  await expectKept(page);

  await context.setOffline(false);
  await expect(itemsOf(page, 'Robin (you)')).toHaveCount(1);
  await expectKept(page);
});

/** Has every load of an open page find no connection, though the browser thinks there is one, until it is ended. */
const loseLoads = async (page: Page) => {
  const lose = (route: Route) => route.abort('internetdisconnected');
  await page.route('**/__data.json*', lose);
  return () => page.unroute('**/__data.json*', lose);
};
const lostLoad = (page: Page) => page.waitForEvent('requestfailed', isLoad);

type Accounts = Awaited<ReturnType<typeof testAccounts>>;

/** Opens the empty plan of a household with two tasks, once it has loaded again on its stream. */
const openEmptyPlan = async (
  page: Page,
  accounts: Accounts,
  account: TestAccount,
  { daytime = false } = {},
) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  if (daytime) await accounts.moveToDaytime(id);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await signInAndSettle(page, account, id);
  const first = page.waitForEvent('requestfinished', isLoad);
  await openLive(page, `/households/${id}/plan`);
  await first;
  await settled(page);
  await mark(page);
  return id;
};
const noPlan = (page: Page) => page.getByText('There’s no plan to show yet.');

test('a load that is lost is done again a few seconds later, and then each minute', async ({
  page,
  accounts,
  account,
}) => {
  await page.clock.install();
  // The page loads once more as the day turns, which the clock below could reach.
  const id = await openEmptyPlan(page, accounts, account, { daytime: true });
  let loads = 0;
  page.on('request', (request) => (loads += isLoad(request) ? 1 : 0));
  const found = await loseLoads(page);
  const failed = lostLoad(page);
  await accounts.publishThisWeek(id);
  await failed;
  await settled(page);
  expect(loads).toBe(1);
  const failedAgain = lostLoad(page);
  await page.clock.runFor(5000);
  await failedAgain;
  await found();
  await page.clock.runFor(50_000);
  await settled(page);
  expect(loads).toBe(2);
  await expect(noPlan(page)).toBeVisible();
  // Nothing is said of a plan that isn't there yet.
  await expect(said(page)).toBeEmpty();
  await page.clock.runFor(15_000);
  await expect(itemOf(page, 'Dishes')).toBeVisible();
  await expect(said(page)).toHaveText('The plan changed.');
  await expectKept(page);
});

test('settings that were saved show soon when the load after it was lost, and save again', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await openEmptyPlan(page, accounts, account);
  // Until then a household has no settings yet, only its setup.
  await accounts.publishThisWeek(id);
  await expect(itemOf(page, 'Dishes')).toBeVisible();
  const first = page.waitForEvent('requestfinished', isLoad);
  await openLive(page, `/households/${id}/settings`);
  await first;
  await settled(page);
  await mark(page);
  const name = page.getByLabel('Household name');
  const save = page.getByRole('button', { name: 'Save the settings' });
  const found = await loseLoads(page);
  const failed = lostLoad(page);
  await name.fill('Elm Lane');
  await save.click();
  await failed;
  await expect(page.getByRole('status')).toHaveText('The settings are saved.');
  await settled(page);
  const loaded = page.waitForEvent('requestfinished', isLoad);
  await found();
  await loaded;
  await expect(name).toHaveValue('Elm Lane');

  // By whoever saved them a moment ago, from the settings as they are now.
  await name.fill('Oak Lane');
  const answered = page.waitForResponse((response) => response.request().method() === 'POST');
  await save.click();
  await (await answered).finished();
  await expect(page.getByRole('status')).toHaveText('The settings are saved.');
  await page.reload();
  await expect(name).toHaveValue('Oak Lane');
});

test('a page follows changes after its load was lost and its reader went to another address of it', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await openEmptyPlan(page, accounts, account);
  await accounts.publishThisWeek(id);
  await expect(itemOf(page, 'Dishes')).toBeVisible();
  const found = await loseLoads(page);
  const failed = lostLoad(page);
  await page.goto(`/households/${id}/plan?from=elsewhere`);
  await mark(page);
  await failed;
  await found();
  // The same page without the query, so its stream stays the same one.
  await page.getByRole('link', { name: 'Plan', exact: true }).click();
  await expect(page).toHaveURL(`/households/${id}/plan`);
  const next = page.getByRole('heading', { name: 'Next week' });
  await expect(next).toHaveCount(0);
  await accounts.draftNextWeek(id);
  await expect(next).toBeVisible();
  await expectKept(page);
});

test('a form whose page can’t load again doesn’t get stuck, and the page follows later', async ({
  page,
  accounts,
  account,
}) => {
  const id = await openEmptyPlan(page, accounts, account);
  await accounts.publishThisWeek(id);
  await expect(itemOf(page, 'Dishes')).toBeVisible();
  const box = (task: string) =>
    page.getByRole('checkbox', { name: new RegExp(`: ${task}, `) }).first();
  const found = await loseLoads(page);
  const failed = lostLoad(page);
  await box('Dishes').click();
  await failed;
  await settled(page);
  await expectKept(page);
  await found();
  await box('Vacuum').click();
  await expect(itemOf(page, 'Vacuum')).toContainText('Done today');
  await expect(itemOf(page, 'Dishes')).toContainText('Done today');
  await expectKept(page);
});

test('an error of the server while a page loads again is shown, as ever', async ({
  page,
  accounts,
  account,
}) => {
  const id = await openEmptyPlan(page, accounts, account);
  await page.route(
    '**/__data.json*',
    (route) => route.fulfill({ status: 500, json: { message: 'Internal Error' } }),
    { times: 1 },
  );
  await accounts.publishThisWeek(id);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Something went wrong');
});

test('the bar stays under a mouse that goes from the list to it', async ({
  page,
  browser,
  accounts,
  account,
  isMobile,
}, testInfo) => {
  test.skip(isMobile, 'Only a mouse rests on something.');
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex', 'head');
  await accounts.addSecondFactor(alex.email);
  await accounts.setShare(id, alex.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signInAndSettle(page, account, id);
  const first = page.waitForEvent('requestfinished', isLoad);
  await openLive(page, `/households/${id}/plan`);
  await first;
  await mark(page);
  await itemOf(page, 'Dishes').hover();
  await takeVacuum(browser, alex, id);
  const load = page.getByRole('button', { name: 'Load again' });
  await expect(load).toBeVisible();
  await load.hover();
  // Longer than it takes to look whether the page is free.
  await page.waitForTimeout(2500);
  await expect(load).toBeVisible();
  await load.click();
  await expect(page.locator('body')).not.toHaveAttribute('data-kept');
  await expect(page.getByRole('checkbox', { name: /^Done: Dishes, / })).not.toBeChecked();
});

test('a page follows what changes again once something dragged on it is let go', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await signInAndSettle(page, account, id);
  await openLive(page, `/households/${id}/plan`);
  // Sent by the test, as Safari's engine sends no `pointercancel` or `pointerup` around a drag.
  const link = page.getByRole('banner').getByRole('link', { name: 'Householdr' });
  await link.dispatchEvent('pointerdown');
  await link.dispatchEvent('dragstart');
  await accounts.publishThisWeek(id);
  await expect(page.getByRole('button', { name: 'Load again' })).toBeVisible();
  const thisWeek = page.getByRole('region', { name: /^This week: / });
  await expect(thisWeek).toHaveCount(0);
  await link.dispatchEvent('dragend');
  await expect(thisWeek).toBeVisible();
  await expect(page.getByRole('button', { name: 'Load again' })).toHaveCount(0);
});

test('a page opened from data that was loaded before a change shows that change', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  const first = page.waitForEvent('requestfinished', isLoad);
  await signIn(page, account, `/households/${id}`);
  await first;
  const link = page.getByRole('link', { name: 'Plan', exact: true });
  const early = page.waitForEvent('requestfinished', isLoad);
  await link.hover();
  await early;
  await accounts.publishThisWeek(id);
  await link.click();
  await expect(itemOf(page, 'Dishes')).toHaveCount(1);
});

test('“Load again” never sends a form again that the page came from', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/settings`);
  const name = page.getByLabel('Household name');
  await name.fill('Elm Lane');
  // Sent by the browser itself, as before the page's code has loaded.
  const stream = page.waitForResponse((response) => response.url().endsWith('/live'));
  await name.evaluate((input: HTMLInputElement) => input.form?.submit());
  await stream;
  await expect(page.getByRole('status')).toHaveText('The settings are saved.');
  await name.fill('Oak Lane');

  const tab = await page.context().newPage();
  await tab.goto(`/households/${id}/settings`);
  await tab.getByLabel('Household name').fill('Birch Lane');
  await tab.getByRole('button', { name: 'Save the settings' }).click();
  await expect(tab.getByRole('status')).toHaveText('The settings are saved.');

  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') sent.push(request.url());
  });
  await page.getByRole('button', { name: 'Load again' }).click();
  await expect(name).toHaveValue('Birch Lane');
  expect(sent).toEqual([]);
});

test('a choice someone has open stays open, and the plan follows once they close it', async ({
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
  await accounts.setShare(id, account.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signInAndSettle(page, account, id);

  // Robin opens a choice while the page loads again for the first time.
  let answer = () => {};
  const opened = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/__data.json*', async (route) => {
    await opened;
    await route.continue();
  });
  const loading = page.waitForRequest('**/__data.json*');
  await page.goto(`/households/${id}/plan`);
  await loading;
  const vacuum = itemOf(page, 'Vacuum');
  const choice = vacuum.getByRole('group', { name: 'Who does it?' });
  await unfoldThisWeek(page, 'Alex');
  await toggleChoices(vacuum);
  await vacuum.getByText('Move to someone else').click();
  const loaded = page.waitForResponse('**/__data.json*');
  answer();
  await (await loaded).finished();

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/plan`);
    await other.getByRole('checkbox', { name: /^Done: Dishes, / }).click();
    await expect(other.getByRole('checkbox', { name: /^Done: Dishes, / })).toBeChecked();

    // Alex did the other task: Robin's choice stays as it is, with a message.
    const dishes = itemOf(page, 'Dishes');
    await expect(page.getByRole('button', { name: 'Load again' })).toBeVisible();
    await expect(choice).toBeVisible();
    await expect(dishes).not.toContainText('Done today');
    await expectAccessible(page, 'a choice open while the plan changed');
    await toggleChoices(vacuum);
    // Nor does a list change under the pointer.
    await page.mouse.move(0, 0);
    await expect(dishes).toContainText('Done today by Alex.');
    await expect(page.getByRole('button', { name: 'Load again' })).toHaveCount(0);
  } finally {
    await device.close();
  }
});

test('a part that the address leads to stays closed once its reader closed it', async ({
  page,
  browser,
  accounts,
  account,
}, testInfo) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex', 'head');
  await accounts.addSecondFactor(alex.email);
  await accounts.setShare(id, alex.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signInAndSettle(page, account, id);
  const first = page.waitForEvent('requestfinished', isLoad);
  await openLive(page, `/households/${id}/plan`);
  await first;

  // The address leads into what is folded in Robin's own task.
  const dishes = itemOf(page, 'Dishes');
  const choice = dishes.getByText('Done together, or by someone else?');
  await expect(choice).toBeHidden();
  const place = (await dishes.locator('fieldset').first().getAttribute('id')) ?? '';
  await page.goto(`/households/${id}/plan#${place}`);
  await expect(choice).toBeVisible();

  await toggleChoices(dishes);
  await expect(choice).toBeHidden();
  await page.evaluate(() => {
    scrollTo(0, 0);
  });
  await page.mouse.move(0, 0);
  await takeVacuum(browser, alex, id);
  await expect(itemsOf(page, 'Robin (you)')).toHaveCount(1);
  await expect(choice).toBeHidden();
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test('a change between loading the page and following it isn’t missed', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  // Published on a later day than it was added, the task would have been due the day before.
  await accounts.moveToDaytime(id);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await signInAndSettle(page, account, id);
  let loads = 0;
  page.on('request', (request) => {
    if (request.url().includes('__data.json')) loads += 1;
  });
  // The plan is published once the page has loaded, while its stream is still to open.
  await page.route('**/live', async (route) => {
    await accounts.publishThisWeek(id);
    await route.continue();
  });
  await page.goto(`/households/${id}/plan`);
  await expect(itemOf(page, 'Dishes')).toHaveCount(1);
  // With one load more than the page's own.
  expect(loads).toBe(1);
});

test('a member who is removed no longer sees the plan they had open', async ({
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
  await accounts.setShare(id, account.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await openLive(other, `/households/${id}/plan`);
    await expect(other.getByText('Dishes').first()).toBeVisible();

    await signIn(page, account, `/households/${id}`);
    await openMember(page, 'Alex');
    await page.getByRole('link', { name: 'Remove Alex' }).click();
    await page.getByRole('button', { name: 'Remove Alex' }).click();
    await expect(page).toHaveURL(`/households/${id}?removed`);
    await expect(other.getByText('Dishes')).toHaveCount(0);
    expect((await other.request.get(`/households/${id}/live`)).status()).toBe(404);
  } finally {
    await device.close();
  }
});

test('what didn’t change on a page stays as it is, focus and all, when the rest is loaded again', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}, testInfo) => {
  // Something new to read, whose link has a marker (ADR-0032).
  const entries = [{ number: 1, date: '2027-01-31', title: 'A thing', text: 'It does one thing.' }];
  const value = encodeURIComponent(JSON.stringify(entries));
  await context.addCookies([{ name: testWhatsNewCookie, value, url: baseURL }]);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex', 'head');
  await accounts.addSecondFactor(alex.email);
  await signIn(page, account, `/households/${id}`);
  const link = page.getByRole('link', { name: 'What’s new New since you last looked' });
  await link.focus();
  await link.evaluate((element) => {
    // Anything taken out of the link or put in it, even for a moment, is counted.
    element.dataset.changes = '0';
    new MutationObserver((changes) => {
      element.dataset.changes = String(Number(element.dataset.changes) + changes.length);
    }).observe(element, { childList: true, characterData: true, subtree: true });
  });

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/settings`);
    await other.getByLabel('Household name').fill('Elm Lane');
    await other.getByRole('button', { name: 'Save the settings' }).click();
    await expect(other.getByRole('status')).toHaveText('The settings are saved.');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Elm Lane');
    await expect(link).toBeFocused();
    await expect(link).toHaveAttribute('data-changes', '0');
  } finally {
    await device.close();
  }
});

test('a page whose stream is refused for good loads once more, after what is open on it', async ({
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
  await accounts.setShare(id, account.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);

  // Its own page follows changes too, so the plan's streams are counted from here.
  await signInAndSettle(page, alex, id);

  // The server ends the first stream, as it does at its next check. The browser connects again once
  // Alex has left, which announces nothing.
  let leave = () => {};
  const left = new Promise<void>((resolve) => (leave = resolve));
  let streams = 0;
  await page.route('**/live', async (route) => {
    streams += 1;
    if (streams === 1) {
      await route.fulfill({ contentType: 'text/event-stream', body: 'retry: 100\n\n' });
      return;
    }
    await left;
    await route.continue();
  });
  const again = page.waitForResponse('**/plan/__data.json*');
  await page.goto(`/households/${id}/plan`);
  await (await again).finished();
  const summary = page.locator('summary[id$="-choices"]');
  await summary.click();
  await page.getByText('Done together, or by someone else?').click();

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/leave`);
    await other.getByRole('button', { name: 'Leave the household' }).click();
    await expect(other).toHaveURL('/?left');
  } finally {
    await device.close();
  }
  leave();

  // The choice Alex has open stays until they close it; then the guard answers.
  await expect(page.getByRole('button', { name: 'Load again' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Who did it?' })).toBeVisible();
  await summary.click();
  // Nor does a list change under the pointer.
  await page.mouse.move(0, 0);
  await expect(page.getByText('Dishes')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('You can’t open this page');
  // The stream that ended, the one refused, and asking why.
  expect(streams).toBe(3);
});

test('with live updates switched off, a page opens no stream and shows nothing of them', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'live-updates': false });
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const streams: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/live')) streams.push(request.url());
  });
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  await expect(said(page)).toHaveCount(0);
  expect(streams).toEqual([]);
  expect((await page.request.get(`/households/${id}/live`)).status()).toBe(204);
});
