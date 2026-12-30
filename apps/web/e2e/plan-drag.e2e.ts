import type { Locator, Page } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  signIn,
  test,
  openSetting,
} from './fixtures';
import { toggleChoices, unfold } from './plan';

// A head drags a task of a draft to another member with a mouse, which sends the form “Move to
// someone else” (ADR-0006 §2, ADR-0011 §6, UI-11). `plans.e2e.ts` tests that form itself. A phone
// has only the form.

const flags = { 'sign-in': true, onboarding: true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

const nextWeek = (page: Page) => page.getByRole('region', { name: /^Next week: / });
const listOf = (page: Page, name: string) => nextWeek(page).getByRole('region', { name });
const tasksOf = (page: Page, name: string) => listOf(page, name).getByRole('listitem');
const handles = (page: Page) => page.locator('[data-drag]');
const hint = (page: Page) => page.getByText(/^With a mouse, you can also drag a task by its dots/);

/** Takes `task` by its dots and holds it over `list`, whose line then says it takes it. */
const holdOver = async (page: Page, task: Locator, list: Locator) => {
  await task.locator('[data-drag]').hover();
  await page.mouse.down();
  // Any list but its own can take it, before the pointer is there.
  await page.mouse.move(5, 300, { steps: 5 });
  await expect(list).toHaveCSS('outline-style', 'dashed');
  await list.hover();
  await page.mouse.move(...(await middle(list)), { steps: 5 });
  await expect(list).toHaveCSS('outline-style', 'solid');
};
const middle = async (element: Locator): Promise<[number, number]> => {
  const box = await element.boundingBox();
  if (!box) throw new Error('Not on the page');
  return [box.x + box.width / 2, box.y + box.height / 2];
};

test.describe('a draft with Robin, a head, and Alex', () => {
  let id = '';
  test.beforeEach(async ({ page, accounts, account }, testInfo) => {
    await accounts.addSecondFactor(account.email);
    id = await accounts.addHousehold(account.email, 'Ash Lane');
    const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
    await accounts.add(alex);
    await accounts.addMember(alex.email, id, 'Alex');
    // With no share, the draft gives Alex nothing.
    await accounts.setShare(id, alex.email, 0);
    await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
    await signIn(page, account, `/households/${id}`);
  });

  test('a head drags a task to someone else’s list', async ({ page, accounts, isMobile }) => {
    await accounts.draftNextWeek(id);
    await page.goto(`/households/${id}/plan`);
    const robins = tasksOf(page, 'Robin (you)');
    await expect(robins).toHaveCount(1);
    if (isMobile) {
      await toggleChoices(robins);
      await expect(robins.getByText('Move to someone else')).toBeVisible();
      await expect(handles(page)).toHaveCount(0);
      await expect(hint(page)).toBeHidden();
      return;
    }
    await expect(hint(page)).toBeVisible();
    await expectAccessible(page, 'a draft to drag in');

    // Let go over its own list, or stopped with Escape, it stays where it is.
    const sent: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST') sent.push(request.url());
    });
    await handles(page).hover();
    await page.mouse.down();
    await page.mouse.move(...(await middle(robins)), { steps: 5 });
    await expect(listOf(page, 'Alex')).toHaveCSS('outline-style', 'dashed');
    await expect(listOf(page, 'Robin (you)')).toHaveCSS('outline-style', 'none');
    await page.mouse.up();
    await expect(listOf(page, 'Alex')).toHaveCSS('outline-style', 'none');
    await holdOver(page, robins, listOf(page, 'Alex'));
    await page.keyboard.press('Escape');
    await expect(listOf(page, 'Alex')).toHaveCSS('outline-style', 'none');
    await page.mouse.up();
    await expect(robins).toHaveCount(1);
    expect(sent).toEqual([]);

    await holdOver(page, robins, listOf(page, 'Alex'));
    await page.mouse.up();
    await expect(nextWeek(page).getByRole('status')).toHaveText('Vacuum is moved.');
    await expect(robins).toHaveCount(0);
    const alexs = tasksOf(page, 'Alex');
    await expect(alexs).toContainText('A head gave it to Alex.');
    await expect(listOf(page, 'Alex')).toHaveCSS('outline-style', 'none');
    // As after moving it with the form (UI-7).
    await expect(alexs.locator('summary').first()).toBeFocused();
    expect(sent).toHaveLength(1);

    // Once published, nothing is dragged; the form still moves it (ADR-0006 §3).
    await nextWeek(page).getByRole('button', { name: 'Publish now' }).click();
    await expect(nextWeek(page).getByRole('status')).toContainText('The plan is published');
    await toggleChoices(alexs);
    await expect(alexs.getByText('Move to someone else')).toBeVisible();
    await expect(handles(page)).toHaveCount(0);
    await expect(hint(page)).toHaveCount(0);
  });

  test('“Publish now” stays where it is when dragging is there', async ({
    page,
    accounts,
    isMobile,
  }) => {
    test.skip(isMobile, 'Only a mouse drags.');
    await accounts.draftNextWeek(id);
    // Its code comes later than the page, as on a slow connection.
    let go = () => {};
    const held = new Promise<void>((resolve) => (go = resolve));
    await page.route(/\/_app\/immutable\/.*\.js$/, async (route) => {
      const response = await route.fetch();
      if ((await response.text()).includes('application/x-householdr-task')) await held;
      await route.fulfill({ response });
    });
    await page.goto(`/households/${id}/plan`);
    const publish = nextWeek(page).getByRole('button', { name: 'Publish now' });
    await expect(publish).toBeVisible();
    await expect(hint(page)).toBeHidden();
    const before = await publish.boundingBox();
    go();
    await expect(hint(page)).toBeVisible();
    expect((await publish.boundingBox())?.y).toBe(before?.y);
  });

  test.describe('without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled: false });

    test('no room is kept for how to drag', async ({ page, accounts }) => {
      await accounts.draftNextWeek(id);
      await page.goto(`/households/${id}/plan`);
      await expect(nextWeek(page).getByRole('button', { name: 'Publish now' })).toBeVisible();
      await expect(hint(page)).toHaveCSS('display', 'none');
    });
  });

  test('a head drags a task to a list that is folded (ADR-0011 §2)', async ({
    page,
    accounts,
    isMobile,
  }) => {
    test.skip(isMobile, 'Only a mouse drags.');
    await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
    await accounts.draftNextWeek(id);
    await page.goto(`/households/${id}/plan`);
    const alexs = listOf(page, 'Alex');
    await holdOver(page, tasksOf(page, 'Robin (you)').filter({ hasText: 'Dishes' }), alexs);
    await page.mouse.up();
    await expect(tasksOf(page, 'Alex')).toHaveCount(1);
    // Folded again, its name is all there is to drop the next one on.
    await alexs.getByRole('heading').click();
    await expect(tasksOf(page, 'Alex')).toHaveCount(0);
    await expect(alexs).toContainText('1 task');

    await holdOver(page, tasksOf(page, 'Robin (you)').filter({ hasText: 'Vacuum' }), alexs);
    await page.mouse.up();
    await expect(nextWeek(page).getByRole('status')).toHaveText('Vacuum is moved.');
    // It opens for the task that takes the focus there (UI-7).
    await expect(tasksOf(page, 'Alex')).toHaveCount(2);
    const vacuum = tasksOf(page, 'Alex').filter({ hasText: 'Vacuum' });
    await expect(vacuum.locator('summary').first()).toBeFocused();
  });

  test('a dragged task takes the focus from the one that had it (UI-7)', async ({
    page,
    accounts,
    isMobile,
  }) => {
    test.skip(isMobile, 'Only a mouse drags.');
    await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
    await accounts.draftNextWeek(id);
    await page.goto(`/households/${id}/plan`);
    const robins = tasksOf(page, 'Robin (you)');
    const dishes = robins.filter({ hasText: 'Dishes' }).locator('summary').first();
    await dishes.focus();
    await holdOver(page, robins.filter({ hasText: 'Vacuum' }), listOf(page, 'Alex'));
    await expect(dishes).toBeFocused();
    await page.mouse.up();
    await expect(nextWeek(page).getByRole('status')).toHaveText('Vacuum is moved.');
    await expect(tasksOf(page, 'Alex').locator('summary').first()).toBeFocused();
  });

  test('is warned about a task that is never theirs, as by the form (ADR-0001 §7)', async ({
    page,
    accounts,
    isMobile,
  }) => {
    test.skip(isMobile, 'Only a mouse drags.');
    await page.goto(`/households/${id}/tasks`);
    await page.getByRole('link', { name: 'Vacuum' }).click();
    await openSetting(page, 'Who does it');
    await page.getByLabel('Alex', { exact: true }).selectOption('Never theirs');
    await page.getByRole('button', { name: 'Save the task' }).click();
    await expect(page.getByRole('status')).toHaveText('The task is saved.');
    await accounts.draftNextWeek(id);
    await page.goto(`/households/${id}/plan`);
    const robins = tasksOf(page, 'Robin (you)');
    await expect(robins).toHaveCount(1);

    await holdOver(page, robins, listOf(page, 'Alex'));
    await page.mouse.up();
    const warning = page.getByRole('region', { name: 'Check who does it first' });
    await expect(warning).toContainText('Vacuum is set to never go to Alex.');
    await expect(warning).toBeFocused();
    // It stays Robin's, and the form's choice still says so.
    await expect(robins.getByRole('radio', { name: 'Robin (you)' })).toBeChecked();
    await robins.getByRole('button', { name: /^Move it to Alex anyway: Vacuum, / }).click();
    await expect(tasksOf(page, 'Alex')).toContainText('Vacuum');
  });

  test('a plan that changes meanwhile waits until the task is let go (ADR-0019 §4)', async ({
    page,
    accounts,
    isMobile,
  }) => {
    test.skip(isMobile, 'Only a mouse drags.');
    await accounts.draftNextWeek(id);
    const stream = page.waitForResponse((response) => response.url().endsWith('/live'));
    await page.goto(`/households/${id}/plan`);
    await stream;
    const vacuum = tasksOf(page, 'Robin (you)').filter({ hasText: 'Vacuum' });
    await vacuum.locator('[data-drag]').hover();
    await page.mouse.down();
    // Off every list, so only the drag holds the page.
    await page.mouse.move(5, 300, { steps: 5 });
    await expect(listOf(page, 'Alex')).toHaveCSS('outline-style', 'dashed');
    await accounts.publishThisWeek(id);
    const thisWeek = page.getByRole('region', { name: /^This week: / });
    await expect(page.getByRole('button', { name: 'Load again' })).toBeVisible();
    await expect(thisWeek).toHaveCount(0);
    await page.mouse.up();
    await expect(thisWeek).toBeVisible();
    await expect(page.getByRole('button', { name: 'Load again' })).toHaveCount(0);
  });

  test('a task someone else moved during the drag stays where they put it (ADR-0019 §5)', async ({
    page,
    context,
    accounts,
    isMobile,
  }) => {
    test.skip(isMobile, 'Only a mouse drags.');
    await accounts.draftNextWeek(id);
    const stream = page.waitForResponse((response) => response.url().endsWith('/live'));
    await page.goto(`/households/${id}/plan`);
    await stream;
    const elsewhere = await context.newPage();
    await elsewhere.goto(`/households/${id}/plan`);
    await page.bringToFront();
    await holdOver(page, tasksOf(page, 'Robin (you)'), listOf(page, 'Alex'));
    const theirs = tasksOf(elsewhere, 'Robin (you)');
    await toggleChoices(theirs);
    await theirs.getByText('Move to someone else').click();
    await theirs.getByRole('radio', { name: 'Alex' }).check();
    await theirs.getByRole('button', { name: /^Move/ }).click();
    await expect(tasksOf(elsewhere, 'Alex')).toContainText('Vacuum');
    // The open page still shows the task where the drag began.
    await expect(tasksOf(page, 'Robin (you)')).toHaveCount(1);
    await page.mouse.up();
    await expect(page.getByRole('region', { name: 'Moving it didn’t work' })).toBeFocused();
    await unfold(listOf(page, 'Alex'));
    await expect(tasksOf(page, 'Alex')).toContainText('Vacuum');
    await expect(tasksOf(page, 'Robin (you)')).toHaveCount(0);
  });

  test('a drop without a connection isn’t sent, and says so (ADR-0019 §7)', async ({
    page,
    context,
    accounts,
    isMobile,
  }) => {
    test.skip(isMobile, 'Only a mouse drags.');
    await accounts.draftNextWeek(id);
    // Live updates load the page once more as it opens; a connection lost then ends in an error.
    const loaded = page.waitForResponse((response) => response.url().includes('/plan/__data.json'));
    await page.goto(`/households/${id}/plan`);
    await (await loaded).finished();
    const robins = tasksOf(page, 'Robin (you)');
    await context.setOffline(true);
    await holdOver(page, robins, listOf(page, 'Alex'));
    await page.mouse.up();
    await expect(page.getByText('There’s no connection, so this wasn’t sent.')).toBeVisible();
    await expect(robins).toHaveCount(1);
    await expect(listOf(page, 'Alex')).toHaveCSS('outline-style', 'none');

    await context.setOffline(false);
    await holdOver(page, robins, listOf(page, 'Alex'));
    await page.mouse.up();
    await expect(tasksOf(page, 'Alex')).toContainText('Vacuum');
  });

  test('a drag whose task leaves the page is over with the next move', async ({
    page,
    accounts,
    isMobile,
  }) => {
    test.skip(isMobile, 'Only a mouse drags.');
    await accounts.draftNextWeek(id);
    const stream = page.waitForResponse((response) => response.url().endsWith('/live'));
    await page.goto(`/households/${id}/plan`);
    await stream;
    await handles(page).hover();
    await page.mouse.down();
    await page.mouse.move(5, 300, { steps: 5 });
    await expect(listOf(page, 'Alex')).toHaveCSS('outline-style', 'dashed');
    // Its `dragend` then goes to an element that is no longer on the page.
    await handles(page).evaluate((handle) => {
      handle.remove();
    });
    await page.mouse.up();
    await page.mouse.move(8, 310, { steps: 2 });
    await expect(listOf(page, 'Alex')).toHaveCSS('outline-style', 'none');
    // And the page follows what changes again.
    await accounts.publishThisWeek(id);
    await expect(page.getByRole('region', { name: /^This week: / })).toBeVisible();
  });
});

test('a draft with a long task name fits 320 px, also with text at 200% (UI-16)', async ({
  page,
  accounts,
  account,
  isMobile,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addProfile(id, 'Kim', { share: 0 });
  const name = 'Badezimmerspiegelschrankreinigung';
  await accounts.addTask(id, { name, duration: 30, frequency: 'weekly' });
  await accounts.draftNextWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`/households/${id}/plan`);
  const task = nextWeek(page).getByRole('listitem').filter({ hasText: name });
  await expect(task).toBeVisible();
  await expect(handles(page)).toHaveCount(isMobile ? 0 : 1);
  for (const size of ['200%', '100%']) {
    const { scrollWidth, clientWidth } = await page.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
    }, size);
    expect(scrollWidth, `at ${size}`).toBe(clientWidth);
  }
});

test('shows nothing of it to a member who isn’t a head', async ({
  browser,
  accounts,
  account,
}, testInfo) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.addTask(id, { name: 'Vacuum', duration: 30, frequency: 'weekly' });
  await accounts.draftNextWeek(id);

  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/plan`);
    await expect(other.getByText('There’s no plan to show yet.')).toBeVisible();
    await expect(handles(other)).toHaveCount(0);
  } finally {
    await device.close();
  }
});
