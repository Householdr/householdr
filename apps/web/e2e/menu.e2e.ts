import type { testAccounts, TestAccount } from '@householdr/auth/testing';
import type { Page } from '@playwright/test';
import {
  expect,
  expectAccessible,
  forceFlags,
  lowLinks,
  openMember,
  signIn,
  test,
} from './fixtures';

// The menu of a household's pages (ADR-0011 §2, clarification).

const flags = { 'sign-in': true, onboarding: true };

const menuOn = (page: Page) => page.getByRole('navigation', { name: /^(Main menu|Hoofdmenu)$/ });

/** A phone, the narrowest and shortest window with a bar, and a tablet: the menu is at the bottom. */
const withBar = [
  { width: 390, height: 844 },
  { width: 320, height: 480 },
  { width: 834, height: 1112 },
];
/** A phone on its side, and a desktop window at 400% zoom: the menu scrolls with the page. */
const low = [
  { width: 844, height: 390 },
  { width: 320, height: 256 },
];

/** A household that has started, with Robin's account, a head, and Alex's, an adult. */
async function started(
  accounts: Awaited<ReturnType<typeof testAccounts>>,
  account: TestAccount,
  testId: string,
) {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const alex = { email: `${testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  return { id, alex };
}

/** Where the menu is in the window, and how much of the window it takes. */
const boxOf = async (page: Page) => {
  const box = await menuOn(page).boundingBox();
  if (!box) throw new Error('No menu');
  return { ...box, end: box.x + box.width, bottom: box.y + box.height };
};

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('leads any member to the places they need most, and says where they are', async ({
      page,
      accounts,
      account,
    }, testInfo) => {
      const { id, alex } = await started(accounts, account, testInfo.testId);
      await signIn(page, alex, `/households/${id}`);
      const links = menuOn(page).getByRole('link');
      await expect(links).toHaveText(['Plan', 'Tasks', 'Balances', 'Household']);
      const current = menuOn(page).locator('[aria-current="page"]');
      await expect(current).toHaveText('Household');
      for (const [name, path] of [
        ['Plan', '/plan'],
        ['Tasks', '/tasks'],
        ['Balances', '/balances'],
        ['Household', ''],
      ] as const) {
        await links.filter({ hasText: name }).click();
        await expect(page).toHaveURL(`/households/${id}${path}`);
        await expect(current).toHaveText(name);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      }
      // The pages below have it as well, with the item they belong to marked (ADR-0049 §2).
      for (const [name, path] of [
        ['Household', '/activity'],
        ['Tasks', '/tasks/areas'],
      ] as const) {
        await page.goto(`/households/${id}${path}`);
        await expect(links).toHaveCount(4);
        await expect(current).toHaveCount(0);
        await expect(menuOn(page).locator('[aria-current="true"]')).toHaveText(name);
      }
      if (javaScriptEnabled) await expectAccessible(page, 'a page with the menu');
    });
  });
}

test('is at the bottom of a phone, beside a wide page, and scrolls with a low one (UI-16, UI-19)', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await started(accounts, account, testInfo.testId);
  await signIn(page, account, `/households/${id}`);
  const toEnd = () =>
    page.evaluate(() => {
      scrollTo(0, document.documentElement.scrollHeight);
    });
  const toStart = () =>
    page.evaluate(() => {
      scrollTo(0, 0);
    });
  // A long page and a short one.
  for (const path of ['/plan', '/notifications']) {
    await page.goto(`/households/${id}${path}`);
    for (const size of withBar) {
      await page.setViewportSize(size);
      const where = `${path} at ${String(size.width)} × ${String(size.height)}`;
      await toStart();
      expect((await boxOf(page)).bottom, where).toBeCloseTo(size.height, 0);
      expect((await boxOf(page)).height, `${where}: one line`).toBeLessThan(72);
      await toEnd();
      expect((await boxOf(page)).bottom, `${where}, at its end`).toBeCloseTo(size.height, 0);
      // It covers nothing at the end of the page, where something to follow or press may be.
      const last = await page
        .getByRole('main')
        .locator('a, button, input, summary')
        .filter({ visible: true })
        .last()
        .boundingBox();
      if (!last) throw new Error('Nothing to press');
      expect(last.y + last.height, where).toBeLessThanOrEqual((await boxOf(page)).y);
      await expectAccessible(page, where);
    }
    for (const size of low) {
      await page.setViewportSize(size);
      const where = `${path} at ${String(size.width)} × ${String(size.height)}`;
      await toStart();
      const main = await page.getByRole('main').boundingBox();
      expect((await boxOf(page)).bottom, where).toBeLessThanOrEqual(main?.y ?? 0);
      await toEnd();
      await expect(menuOn(page), where).not.toBeInViewport();
      await expectAccessible(page, where);
    }
    await page.setViewportSize({ width: 1024, height: 768 });
    const main = await page.getByRole('main').boundingBox();
    expect((await boxOf(page)).end, path).toBeLessThanOrEqual(main?.x ?? 0);
    await toEnd();
    await expect(menuOn(page), path).toBeInViewport({ ratio: 1 });
    await expectAccessible(page, `${path}, beside the page`);
  }
});

test('never covers what has the focus, also with text at 200% (UI-7, UI-8)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}, testInfo) => {
  test.slow();
  const { id } = await started(accounts, account, testInfo.testId);
  // Dutch, with its longer words.
  await context.addCookies([{ name: 'PARAGLIDE_LOCALE', value: 'nl', url: baseURL }]);
  await signIn(page, account, `/households/${id}`);
  const browser = await context.newCDPSession(page);
  for (const size of withBar) {
    await page.setViewportSize(size);
    for (const standard of [16, 32]) {
      const where = `${String(size.width)} × ${String(size.height)}, text of ${String(standard)} px`;
      // As someone sets it in their browser, so the page's `rem` and its media queries follow.
      await browser.send('Page.setFontSizes', { fontSizes: { standard } });
      await page.goto(`/households/${id}`);
      await expect(page.locator('html')).toHaveCSS('font-size', `${String(standard)}px`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), where).toBe(
        size.width,
      );
      expect(await lowLinks(page), where).toEqual([]);
      // Beside larger text a phone has no room for a bar.
      const bar = standard === 16 || size.width > 640;
      await expect(menuOn(page), where).toHaveCSS('position', bar ? 'sticky' : 'static');
      if (standard === 16) {
        expect((await boxOf(page)).height, `${where}: one line`).toBeLessThan(72);
      }
      const covered = [];
      let reached = 0;
      // The page comes after the menu.
      await menuOn(page).getByRole('link').last().focus();
      for (;;) {
        await page.keyboard.press('Tab');
        const focus = await page.evaluate(() => {
          const { activeElement: active } = document;
          const menu = document.querySelector('[data-menu]');
          if (!active || !menu || active === document.body) return null;
          if (menu.contains(active)) return { inMenu: true, hidden: false, text: '' };
          const control = active.getBoundingClientRect();
          const bar = menu.getBoundingClientRect();
          const hidden = control.bottom > bar.top && control.top < bar.bottom;
          return { inMenu: false, hidden, text: active.textContent.trim() || active.id };
        });
        // Past the last control, the focus leaves the page or starts again.
        if (!focus || (focus.inMenu && reached > 0)) break;
        if (focus.inMenu) continue;
        reached += 1;
        if (focus.hidden) covered.push(focus.text);
      }
      expect(reached, where).toBeGreaterThan(10);
      expect(covered, where).toEqual([]);
    }
  }
});

test('other bars at the bottom stay above it', async ({
  page,
  context,
  accounts,
  account,
}, testInfo) => {
  const { id } = await started(accounts, account, testInfo.testId);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/members/new/adult`);
  await page.setViewportSize({ width: 390, height: 844 });
  await context.setOffline(true);
  await page.getByLabel('Name', { exact: true }).fill('Kim');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const said = page.getByText(/^There’s no connection, so this wasn’t sent/);
  await expect(said).toBeInViewport({ ratio: 1 });
  const bar = await said.boundingBox();
  expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeLessThanOrEqual((await boxOf(page)).y);
  expect((await boxOf(page)).bottom).toBeCloseTo(844, 0);
});

test('shows where you are and what has the focus in a contrast theme, and isn’t printed', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await started(accounts, account, testInfo.testId);
  await signIn(page, account, `/households/${id}`);
  await page.emulateMedia({ forcedColors: 'active' });
  const link = (name: string) => menuOn(page).getByRole('link', { name });
  await expect(link('Household')).toHaveCSS('text-decoration-line', 'underline');
  await expect(link('Plan')).toHaveCSS('text-decoration-line', 'none');
  // After the bar at the top.
  await page.getByRole('banner').locator('summary').focus();
  await page.keyboard.press('Tab');
  await expect(link('Plan')).toBeFocused();
  await expect(link('Plan')).not.toHaveCSS('outline-style', 'none');
  await page.emulateMedia({ forcedColors: 'none', media: 'print' });
  await expect(menuOn(page)).toBeHidden();
});

test('isn’t on a page that asks something step by step, nor outside a household', async ({
  page,
  accounts,
  account,
}, testInfo) => {
  const { id } = await started(accounts, account, testInfo.testId);
  await accounts.addTasks(account.email, id, 'Ironing', 'Vacuum');
  await accounts.addChild(id, 'Mia', '2018-05-01', account.email);
  const setup = await accounts.addHousehold(account.email, 'Elm Street');
  await signIn(page, account, '/');
  await page.goto(`/households/${id}`);
  await expect(menuOn(page)).toBeVisible();
  await openMember(page, 'Mia');
  const handOver = await page
    .getByRole('link', { name: 'Ask Mia which tasks are hard' })
    .getAttribute('href');
  for (const path of [
    ...['/', '/account', '/security'],
    ...['', '/shares', '/tasks', '/tasks/catalogue', '/start'].map(
      (step) => `/households/${setup}${step}`,
    ),
    ...[`/households/${id}/comparisons`, `/households/${id}/comparisons/first`],
    ...[handOver ?? '', `${handOver ?? ''}/play`],
    // An error page leads to the start page.
    `/households/${id}/tasks/${id}`,
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }), path).toBeVisible();
    await expect(menuOn(page), path).toHaveCount(0);
  }
});
