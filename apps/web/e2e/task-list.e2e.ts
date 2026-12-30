import type { Page } from '@playwright/test';
import {
  addOn,
  expect,
  expectAccessible,
  forceFlags,
  openBarMenu,
  openRow,
  signIn,
  test,
} from './fixtures';

// A head brings in a list of tasks from a spreadsheet or another app: pastes it or chooses a file, checks
// what was read, adds the ticked ones at once, and can take that back (ADR-0051).

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, {
    'sign-in': true,
    onboarding: true,
    'task-list-import': true,
  });
});

const title = 'Bring in a list';
const listField = (page: Page) => page.getByLabel('Your list', { exact: true });
const read = (page: Page) => page.getByRole('button', { name: 'Check the list' });
const add = (page: Page) => page.getByRole('button', { name: 'Add the ticked tasks' });
const check = (page: Page) => page.getByRole('heading', { name: 'Check the tasks' });
const pick = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
const status = (page: Page) => page.getByRole('main').getByRole('status');

/** Whether the page is wider than the window, with text at 200%. */
const overflows = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    root.style.fontSize = '200%';
    const wide = root.scrollWidth > root.clientWidth;
    root.style.fontSize = '';
    return wide;
  });

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-10)', () => {
    test.use({ javaScriptEnabled });

    test('a head pastes a list, checks it, adds it and takes it back', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks`);
      await addOn(page, title);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
      if (javaScriptEnabled) await expectAccessible(page, 'bringing in a list');

      await read(page).click();
      const notRead = page.getByRole('region', { name: 'The list wasn’t read' });
      await expect(notRead).toContainText('Paste a list with at least one task');
      if (javaScriptEnabled) await expect(notRead).toBeFocused();

      await listField(page).fill(
        [
          'Task;How often;Minutes;Area;Who',
          'Mop the hall;every 10 weeks;20;Hall;Robin',
          '<b>Oven</b>;when needed;45;Kitchen;',
          'Sink;;;;',
          ';weekly;5;;',
          'sink;daily;;;',
        ].join('\n'),
      );
      await read(page).click();
      await expect(check(page)).toBeVisible();
      if (javaScriptEnabled) await expect(check(page)).toBeFocused();
      const table = page.getByRole('table', { name: 'Check the tasks' });
      await expect(table.getByRole('row')).toHaveCount(6);
      const main = page.getByRole('main');
      await expect(main).toContainText('We don’t use these columns: Who.');
      await expect(main).toContainText('There we filled in every week and 15 minutes');
      await expect(main).toContainText('1 task needs something from you');
      await expect(pick(page, 'Mop the hall')).toBeChecked();
      await expect(pick(page, 'sink')).not.toBeChecked();
      await expect(pick(page, 'sink')).toHaveAccessibleDescription(
        'This name is in your list twice.',
      );
      await expect(table).toContainText('A line without a name');
      const often = page.getByRole('combobox', { name: 'How often <b>Oven</b>' });
      await expect(often).toHaveAccessibleDescription('Your list says: “when needed”.');
      await expect(page.getByRole('spinbutton', { name: /Sink$/ })).toHaveValue('15');
      if (javaScriptEnabled) {
        await expect(main).toContainText('3 tasks are ticked.');
        await expectAccessible(page, 'the tasks of a list');
        await page.setViewportSize({ width: 320, height: 800 });
        await expectAccessible(page, 'the tasks of a list at 320 px');
        expect(await overflows(page)).toBe(false);
      }

      // What can't be read is asked, and what was changed stays.
      await page.getByRole('spinbutton', { name: /Sink$/ }).fill('5');
      await add(page).click();
      const failed = page.getByRole('region', { name: 'Nothing is added yet' });
      await expect(failed).toContainText('<b>Oven</b>: choose how often');
      if (javaScriptEnabled) await expect(failed).toBeFocused();
      await expect(page.getByRole('spinbutton', { name: /Sink$/ })).toHaveValue('5');
      await failed.getByRole('link').click();
      if (javaScriptEnabled) await expect(often).toBeFocused();
      await often.selectOption({ label: 'Every month' });
      await add(page).click();
      await expect(status(page)).toHaveText('3 tasks are added.');
      if (javaScriptEnabled) await expectAccessible(page, 'a list that was added');

      await page.getByRole('button', { name: 'Undo' }).click();
      await expect(status(page)).toHaveText('3 tasks are removed again.');
      // To go on with, such as when a column was wrong.
      await expect(listField(page)).toHaveValue(/^Task;How often;/);
      await page.goto(`/households/${id}/tasks`);
      await expect(page.getByRole('link', { name: 'Mop the hall' })).toHaveCount(0);
    });

    test('a head chooses a file from Excel, and tasks that are there start unticked', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto(`/households/${id}/tasks/from-list`);
      const file = page.getByLabel('Or choose a file');
      const csv = (buffer: Buffer) => ({ name: 'tasks.csv', mimeType: 'text/csv', buffer });
      await listField(page).fill('Mop');
      await file.setInputFiles(csv(Buffer.from('PK\u0003\u0004\0\0')));
      await read(page).click();
      const notRead = page.getByRole('region', { name: 'The list wasn’t read' });
      await expect(notRead).toContainText('This isn’t a text file.');
      await expect(listField(page)).toHaveValue('Mop');
      // Larger than the server takes of any form.
      await file.setInputFiles(csv(Buffer.alloc(3_000_000, 'x')));
      await read(page).click();
      await expect(notRead).toContainText('This list is too large.');
      if (javaScriptEnabled) await expect(listField(page)).toHaveValue('Mop');

      // As Excel writes it here: semicolons, and its own encoding.
      const list = 'Taak;Hoe vaak;Minuten\r\nCafé opruimen;elke dag;10\r\nRamen;maandelijks;60\r\n';
      await file.setInputFiles(csv(Buffer.from(list, 'latin1')));
      await read(page).click();
      await expect(pick(page, 'Café opruimen')).toBeChecked();
      await pick(page, 'Ramen').uncheck();
      await add(page).click();
      await expect(status(page)).toHaveText('1 task is added.');
      await page.getByRole('link', { name: 'To the tasks' }).click();
      await expect(page.getByRole('link', { name: 'Café opruimen' })).toBeVisible();

      await addOn(page, title);
      await listField(page).fill('Café opruimen\nRamen');
      await read(page).click();
      await expect(pick(page, 'Ramen')).toBeChecked();
      await expect(pick(page, 'Café opruimen')).not.toBeChecked();
      await expect(pick(page, 'Café opruimen')).toHaveAccessibleDescription(
        'You already have a task with this name.',
      );
      // The list can be put right below the rows.
      await openRow(page, 'Change your list');
      await listField(page).fill('Ramen wassen');
      await page.getByRole('button', { name: 'Check the list again' }).click();
      await expect(pick(page, 'Ramen wassen')).toBeChecked();
      await expect(pick(page, 'Ramen')).toHaveCount(0);
    });
  });
}

test('works with the keyboard only (UI-7)', async ({ page, accounts, account }) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks/from-list`);
  await listField(page).focus();
  await page.keyboard.type('Mop');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Sink');
  await read(page).press('Enter');
  await expect(check(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(pick(page, 'Mop')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByRole('main')).toContainText('1 task is ticked.');
  await add(page).press('Enter');
  await expect(status(page)).toHaveText('1 task is added.');
  await expect(status(page)).toBeFocused();
});

test('a list that is sent twice is added once, and can still be taken back (UI-12)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks/from-list`);
  await listField(page).fill('Mop');
  await read(page).click();
  await expect(check(page)).toBeFocused();
  let sent = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST') sent++;
  });
  const twice = (button: Element) => {
    if (!(button instanceof HTMLElement)) return;
    button.click();
    button.click();
  };
  await add(page).evaluate(twice);
  await expect(status(page)).toHaveText('1 task is added.');
  await page.getByRole('button', { name: 'Undo' }).evaluate(twice);
  await expect(status(page)).toHaveText('1 task is removed again.');
  expect(sent).toBe(2);
});

test('whoever opens the menu while the list is read keeps it open (UI-7)', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks/from-list`);
  const answer = Promise.withResolvers<undefined>();
  await page.route(/\/from-list\?\/read$/, async (route) => {
    await answer.promise;
    await route.continue();
  });
  await listField(page).fill('Mop');
  await read(page).click();
  const bar = await openBarMenu(page);
  answer.resolve(undefined);
  await expect(check(page)).toBeVisible();
  await expect(bar.locator('summary')).toBeFocused();
  await expect(bar.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
});

test('isn’t there before it is released (CODE-20)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true });
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/tasks`);
  await expect(page.getByRole('link', { name: title })).toHaveCount(0);
  const answer = await page.goto(`/households/${id}/tasks/from-list`);
  expect(answer?.status()).toBe(404);
});
