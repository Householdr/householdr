import type { Page, TestInfo } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';
import { unfold } from './plan';

// A head has what a child does wait for approval (ADR-0006 §4): turned on per child, shown to the
// child and to heads who can approve it, and approved or opened again on a page of its own. Two
// members at once (TEST-10).

const flags = { 'sign-in': true, onboarding: true, 'child-approval': true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/**
 * Ash Lane, whose head Robin is the test's account, with Kim, a child with an account who has every
 * task of this week's published plan: dishes and laundry every day from today.
 */
const household = async (
  accounts: Parameters<Parameters<typeof test>[2]>[0]['accounts'],
  { email, password }: { email: string; password: string },
  testInfo: TestInfo,
) => {
  await accounts.addSecondFactor(email);
  const id = await accounts.addHousehold(email, 'Ash Lane');
  const kim = { email: `${testInfo.testId}-kim@example.org`, password };
  await accounts.add(kim);
  await accounts.addMember(kim.email, id, 'Kim', 'child');
  await accounts.setShare(id, email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.addTask(id, { name: 'Laundry', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  return { id, kim };
};

/** Kim's own first `task` in the plan open on `page`. */
const own = (page: Page, task: string) =>
  page
    .getByRole('region', { name: 'Kim (you)' })
    .getByRole('listitem')
    .filter({ hasText: task })
    .first();

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a head approves what a child did, or opens it again', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const accessible = async (on: Page, state: string) => {
        if (javaScriptEnabled) await expectAccessible(on, state);
      };
      const { id, kim } = await household(accounts, account, testInfo);
      await signIn(page, account, `/households/${id}`);
      await page.getByRole('link', { name: 'Approval of children’s tasks' }).click();
      await expect(page).toHaveURL(`/households/${id}/approvals`);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Approval of children’s tasks' }),
      ).toBeVisible();
      const main = page.getByRole('main');
      await expect(main).toContainText('Nothing is waiting for approval.');
      await accessible(page, 'approval, off');
      await page.getByRole('button', { name: 'Turn on approval for Kim' }).click();
      await expect(page.getByRole('status')).toHaveText('Approval is on for Kim.');
      const off = page.getByRole('button', { name: 'Turn off approval for Kim' });
      await expect(off).toBeVisible();
      if (javaScriptEnabled) await expect(off).toBeFocused();

      const device = await deviceOf(browser, 'kim', flags, { javaScriptEnabled });
      try {
        const child = await device.newPage();
        await signIn(child, kim, `/households/${id}`);
        await expect(child.getByRole('link', { name: 'Approval of children’s tasks' })).toHaveCount(
          0,
        );
        await child.goto(`/households/${id}/plan`);
        for (const task of ['Dishes', 'Laundry']) {
          await own(child, task)
            .getByRole('checkbox', { name: /^Done: / })
            .click();
          await expect(own(child, task)).toContainText('This counts once a head approves it.');
        }
        await expect(child.getByRole('link', { name: 'Approval of children’s tasks' })).toHaveCount(
          0,
        );
        await accessible(child, 'the plan of a child, with tasks that wait');

        // The head sees it in the plan, which leads to where they approve it.
        await page.goto(`/households/${id}/plan`);
        const week = page.getByRole('region', { name: /^This week: / });
        const kims = week.getByRole('region', { name: 'Kim' });
        await expect(kims).toContainText('2 wait for approval');
        await unfold(kims);
        await expect(page.getByText('This counts once a head approves it.')).toHaveCount(2);
        await page.getByRole('link', { name: 'Approval of children’s tasks' }).click();
        const list = page.getByRole('list', { name: 'Waiting for approval' });
        await expect(list.getByRole('listitem')).toHaveCount(2);
        await expect(list.getByRole('listitem').first()).toContainText('Done by Kim.');
        await expect(list.getByRole('listitem').first()).toContainText('Today');
        await accessible(page, 'approval, with tasks that wait');

        const heading = page.getByRole('heading', { name: 'Waiting for approval' });
        await list.getByRole('button', { name: /^Approve: Dishes, / }).click();
        await expect(page.getByRole('status')).toHaveText('Approved. It counts now.');
        await expect(list.getByRole('listitem')).toHaveCount(1);
        if (javaScriptEnabled) await expect(heading).toBeFocused();
        await list.getByRole('button', { name: /^Not done: Laundry, / }).click();
        await expect(page.getByRole('status')).toHaveText('It no longer counts as done.');
        await expect(main).toContainText('Nothing is waiting for approval.');
        if (javaScriptEnabled) await expect(heading).toBeFocused();

        await child.goto(`/households/${id}/plan`);
        await expect(own(child, 'Dishes')).toContainText('Done today');
        await expect(child.getByText('This counts once a head approves it.')).toHaveCount(0);
        await expect(
          own(child, 'Laundry').getByRole('checkbox', { name: /^Done: / }),
        ).not.toBeChecked();
      } finally {
        await device.close();
      }
    });
  });
}

test('a head who is just too late is told so, and sees what waits now', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}, testInfo) => {
  // A page that follows changes would no longer offer it, so this one doesn't (ADR-0019 §1).
  await forceFlags(context, baseURL, { ...flags, 'live-updates': false });
  const { id, kim } = await household(accounts, account, testInfo);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/approvals`);
  await page.getByRole('button', { name: 'Turn on approval for Kim' }).click();
  await expect(page.getByRole('status')).toHaveText('Approval is on for Kim.');
  const device = await deviceOf(browser, 'kim', flags);
  try {
    const child = await device.newPage();
    await signIn(child, kim, `/households/${id}`);
    await child.goto(`/households/${id}/plan`);
    const box = own(child, 'Dishes').getByRole('checkbox', { name: /^Done: / });
    await box.click();
    await expect(box).toBeChecked();
    await page.reload();
    const approve = page.getByRole('button', { name: /^Approve: Dishes, / });
    await expect(approve).toBeVisible();
    await box.click();
    await expect(box).not.toBeChecked();
    await approve.click();
  } finally {
    await device.close();
  }
  const summary = page.getByRole('region', { name: 'That didn’t work' });
  await expect(summary).toBeFocused();
  await expect(summary).toContainText('it was undone already');
  await expect(page.getByRole('main')).toContainText('Nothing is waiting for approval.');
  await expectAccessible(page, 'approving what was undone');
});

test('open pages follow an approval: the child’s plan and another head’s list (ADR-0019 §1)', async ({
  page,
  browser,
  accounts,
  account,
  isMobile,
}, testInfo) => {
  const { id, kim } = await household(accounts, account, testInfo);
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  await accounts.add(alex);
  await accounts.addMember(alex.email, id, 'Alex', 'head');
  await accounts.addSecondFactor(alex.email);
  const openLive = async (on: Page, path: string) => {
    const stream = on.waitForResponse((response) => response.url().endsWith('/live'));
    await on.goto(path);
    expect((await stream).status()).toBe(200);
  };
  await signIn(page, account, `/households/${id}`);
  await openLive(page, `/households/${id}/approvals`);
  await page.getByRole('button', { name: 'Turn on approval for Kim' }).click();
  await expect(page.getByRole('status')).toHaveText('Approval is on for Kim.');
  // The mouse still rests on that button, in a list, which would hold the page back.
  await page.mouse.move(0, 0);
  const waiting = page.getByRole('list', { name: 'Waiting for approval' }).getByRole('listitem');

  const kims = await deviceOf(browser, 'kim', flags);
  const alexs = await deviceOf(browser, 'alex', flags);
  try {
    const child = await kims.newPage();
    await signIn(child, kim, `/households/${id}`);
    await openLive(child, `/households/${id}/plan`);
    // Robin's list grows while it is open.
    for (const [index, task] of ['Dishes', 'Laundry'].entries()) {
      await own(child, task)
        .getByRole('checkbox', { name: /^Done: / })
        .click();
      await expect(own(child, task)).toContainText('This counts once a head approves it.');
      await expect(waiting).toHaveCount(index + 1);
    }

    const other = await alexs.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/approvals`);
    // Nothing moves under a mouse that is about to press a button in the list (ADR-0019 §4).
    if (!isMobile) await waiting.filter({ hasText: 'Laundry' }).getByRole('button').first().hover();
    await other.getByRole('button', { name: /^Approve: Dishes, / }).click();
    await expect(other.getByRole('status')).toHaveText('Approved. It counts now.');
    const waits = child.getByText('This counts once a head approves it.');
    await expect(waits.filter({ visible: true })).toHaveCount(1);
    await expect(own(child, 'Laundry')).toContainText('This counts once a head approves it.');
    if (!isMobile) {
      await expect(page.getByRole('button', { name: 'Load again' })).toBeVisible();
      await expect(waiting).toHaveCount(2);
      await page.mouse.move(0, 0);
    }
    await expect(waiting).toHaveCount(1);
    await expect(waiting).toContainText('Laundry');

    await other.getByRole('button', { name: /^Not done: Laundry, / }).click();
    await expect(page.getByRole('main')).toContainText('Nothing is waiting for approval.');
    await expect(
      own(child, 'Laundry').getByRole('checkbox', { name: /^Done: / }),
    ).not.toBeChecked();
  } finally {
    await kims.close();
    await alexs.close();
  }
});

test('approving fits 320 px, also with text at 200% (UI-16), with the keyboard alone (UI-7)', async ({
  page,
  browser,
  accounts,
  account,
}, testInfo) => {
  const { id, kim } = await household(accounts, account, testInfo);
  await page.setViewportSize({ width: 320, height: 800 });
  const expectFit = async (state: string) => {
    for (const size of ['200%', '100%']) {
      const { scrollWidth, clientWidth } = await page.evaluate((fontSize) => {
        const root = document.documentElement;
        root.style.fontSize = fontSize;
        return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
      }, size);
      expect(scrollWidth, `${state}, text at ${size}`).toBe(clientWidth);
    }
  };
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/approvals`);
  await page.getByRole('button', { name: 'Turn on approval for Kim' }).press('Enter');
  await expect(page.getByRole('status')).toHaveText('Approval is on for Kim.');
  const device = await deviceOf(browser, 'kim', flags);
  try {
    const child = await device.newPage();
    await signIn(child, kim, `/households/${id}`);
    await child.goto(`/households/${id}/plan`);
    const box = own(child, 'Dishes').getByRole('checkbox', { name: /^Done: / });
    await box.click();
    await expect(box).toBeChecked();
  } finally {
    await device.close();
  }
  await page.reload();
  await expectFit('with a task that waits');
  await page.getByRole('button', { name: /^Approve: Dishes, / }).press('Enter');
  await expect(page.getByRole('status')).toHaveText('Approved. It counts now.');
  await expectFit('approved');
});

test('a child on their own device, which a parent approved, waits for a head’s approval (ADR-0010 §7)', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}) => {
  const released = { ...flags, 'children-accounts': true };
  await forceFlags(context, baseURL, released);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const birthDate = Temporal.Now.plainDateISO().subtract({ years: 9 }).toString();
  await accounts.addChild(id, 'Mia', birthDate, account.email);
  await accounts.setShare(id, account.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);

  const device = await deviceOf(browser, 'tablet', released);
  try {
    const child = await device.newPage();
    await child.goto('/sign-in/device?child');
    await child.getByRole('button', { name: 'Show a code' }).click();
    const code = (await child.getByRole('code').textContent()) ?? '';
    await signIn(page, account, `/households/${id}`);
    await page.goto('/approve-device');
    await page.getByLabel('Code on the new device').fill(code);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('radio', { name: 'Mia' }).check();
    await page.getByRole('checkbox', { name: 'I have parental responsibility' }).check();
    await page.getByRole('button', { name: 'Approve this device' }).click();
    await expect(child.getByText('the account of Mia')).toBeVisible({ timeout: 15_000 });

    await page.goto(`/households/${id}/approvals`);
    await page.getByRole('button', { name: 'Turn on approval for Mia' }).click();
    await expect(page.getByRole('status')).toHaveText('Approval is on for Mia.');

    await child.goto(`/households/${id}/plan`);
    const dishes = child
      .getByRole('region', { name: 'Mia (you)' })
      .getByRole('listitem')
      .filter({ hasText: 'Dishes' })
      .first();
    await dishes.getByRole('checkbox', { name: /^Done: / }).click();
    await expect(dishes).toContainText('This counts once a head approves it.');
    await expectAccessible(child, 'the plan on the child’s own device');
    // A child approves nothing, their own least of all.
    const refused = await child.goto(`/households/${id}/approvals`);
    expect(refused?.status()).toBe(403);

    await page.reload();
    const list = page.getByRole('list', { name: 'Waiting for approval' });
    await expect(list.getByRole('listitem')).toHaveText([/Done by Mia\./]);
    await list.getByRole('button', { name: /^Approve: Dishes, / }).click();
    await expect(page.getByRole('status')).toHaveText('Approved. It counts now.');

    await child.goto(`/households/${id}/plan`);
    await expect(dishes).toContainText('Done today');
    await expect(child.getByText('This counts once a head approves it.')).toHaveCount(0);
  } finally {
    await device.close();
  }
});
