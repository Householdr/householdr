import type { Page } from '@playwright/test';
import { expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// A head takes a task's dates from a calendar file, such as a waste collection's, and picks which of
// its titles are the task (ADR-0042 §1, §2). The files are made up, in the shape collectors use.

test.use({ timezoneId: 'Europe/Brussels' });

const flags = { 'sign-in': true, onboarding: true, 'dates-from-file': true };

/** A day `days` from now, as a calendar file has it. */
const fromNow = (days: number) =>
  new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10).replaceAll('-', '');

const every = (days: number, count: number, title: string) =>
  Array.from({ length: count }, (_, i) =>
    [
      ...['BEGIN:VEVENT', `DTSTART;VALUE=DATE:${fromNow(7 + i * days)}`],
      ...[`SUMMARY;LANGUAGE=nl:${title}`, 'STATUS:CONFIRMED', 'END:VEVENT'],
    ].join('\r\n'),
  );

const calendar = (...entries: string[][]) => ({
  name: 'calendar.ics',
  mimeType: 'text/calendar',
  buffer: Buffer.from(
    ['BEGIN:VCALENDAR', 'VERSION:2.0', ...entries.flat(), 'END:VCALENDAR', ''].join('\r\n'),
  ),
});

/** Adds a weekly task and opens its page, on an advanced schedule. */
async function openTask(page: Page, household: string) {
  await page.goto(`/households/${household}/tasks`);
  const form = page.getByRole('region', { name: 'Add a task' });
  await form.getByLabel('What needs doing').fill('Put the PMD bin out');
  await form.getByLabel('How long it takes, in minutes').fill('5');
  await form.getByLabel('How often').selectOption({ label: 'Every week' });
  await form.getByLabel('What needs doing').press('Enter');
  await expect(form.getByRole('status')).toHaveText('Put the PMD bin out is added.');
  // Nothing to take over for a task that isn't there yet.
  await expect(page.getByRole('link', { name: 'calendar file' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Edit Put the PMD bin out' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Edit the task');
  await page.getByLabel('How often').selectOption({ label: 'Advanced schedule' });
}

const link = (page: Page) =>
  page.getByRole('link', { name: 'Take the dates from a calendar file' });

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-10)', () => {
    test.use({ javaScriptEnabled });

    test('a head picks which titles of a file are the task', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await openTask(page, id);
      await link(page).click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'Put the PMD bin out: take the dates from a calendar file',
      );
      if (javaScriptEnabled) await expectAccessible(page, 'dates from a file');

      // Something else than a calendar, and a file larger than the server reads.
      const file = page.getByLabel('Calendar file', { exact: true });
      const show = page.getByRole('button', { name: 'Show what’s in it' });
      const problem = page.getByRole('region', { name: 'The file wasn’t read' });
      await file.setInputFiles({ ...calendar(), buffer: Buffer.from('<html></html>') });
      await show.click();
      await expect(problem).toContainText('This isn’t a complete calendar file.');
      await file.setInputFiles({ ...calendar(), buffer: Buffer.alloc(3_000_000, 'x') });
      await show.click();
      await expect(problem).toContainText('This file is too large.');
      if (javaScriptEnabled) await expectAccessible(page, 'a file that wasn’t read');

      // A title is the text the file has, whatever is in it.
      const written = `<b>${'Restafval'.repeat(9)}</b>`;
      const repeats = every(7, 1, 'Glas').map((entry) =>
        entry.replace('STATUS:CONFIRMED', 'RRULE:FREQ=MONTHLY'),
      );
      await file.setInputFiles(
        calendar(every(14, 26, 'PMD'), every(30, 12, 'Papier\\, karton'), every(7, 60, written), [
          ...repeats,
        ]),
      );
      await show.click();
      const heading = page.getByRole('heading', { name: 'What’s in the file' });
      await expect(heading).toBeVisible();
      if (javaScriptEnabled) await expect(heading).toBeFocused();
      const titles = page.getByRole('group', { name: 'Which of these belong to this task?' });
      await expect(titles.getByRole('checkbox')).toHaveCount(3);
      await expect(titles).toContainText(written);
      await expect(page.getByText('1 entry in the file repeats by a rule')).toBeVisible();
      if (javaScriptEnabled) {
        await expectAccessible(page, 'the titles in a file');
        await page.setViewportSize({ width: 320, height: 800 });
        const wide = await page.evaluate(() => {
          const root = document.documentElement;
          root.style.fontSize = '200%';
          const overflows = root.scrollWidth > root.clientWidth;
          root.style.fontSize = '';
          return overflows;
        });
        expect(wide).toBe(false);
      }

      // None ticked, then one, with the keyboard.
      const save = page.getByRole('button', { name: 'Save the dates' });
      await save.click();
      await expect(
        page.getByRole('region', { name: 'Saving the dates didn’t work' }),
      ).toContainText('Tick at least one title');
      const pmd = titles.getByRole('checkbox', { name: /^PMD 26 dates, first on / });
      await pmd.focus();
      await page.keyboard.press('Space');
      await expect(pmd).toBeChecked();
      await save.press('Enter');
      await expect(page.getByRole('status')).toHaveText('The task is saved.');
      await expect(page.getByLabel('How often')).toHaveValue('advanced');
      await page.goto(`/households/${id}/tasks`);
      await expect(
        page.getByRole('list', { name: 'Tasks' }).getByRole('listitem').first(),
      ).toContainText(/How often\s*On 26 dates, up to \d+ \w+ \d{4}/);
    });
  });
}

test('there is no trace of it while its flag is off (CODE-20)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'dates-from-file': false });
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await openTask(page, id);
  await expect(page.getByRole('group', { name: 'Rules' })).toBeVisible();
  await expect(link(page)).toHaveCount(0);
  const response = await page.goto(`${page.url()}/calendar-file`);
  expect(response?.status()).toBe(404);
});

test('a head hears on the plan that a task runs out of dates, until it has new ones (§3)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await openTask(page, id);
  const task = page.url();
  const take = async (count: number) => {
    await page.goto(`${task}/calendar-file`);
    await page
      .getByLabel('Calendar file', { exact: true })
      .setInputFiles(calendar(every(7, count, 'PMD')));
    await page.getByRole('button', { name: 'Show what’s in it' }).click();
    await page.getByRole('checkbox', { name: 'PMD' }).check();
    await page.getByRole('button', { name: 'Save the dates' }).click();
    await expect(page.getByRole('status')).toHaveText('The task is saved.');
    await page.goto(`/households/${id}/plan`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  };

  // The last in a week, then in ten.
  await take(1);
  const told = page.getByRole('list', { name: 'Tasks that need new dates' });
  await expect(told).toContainText(/“Put the PMD bin out” has no dates after \d+ \w+ \d{4}\./);
  await expectAccessible(page, 'the plan with a task that runs out of dates');
  await page.getByRole('link', { name: 'Change the dates of “Put the PMD bin out”' }).click();
  await expect(page).toHaveURL(task);
  await take(10);
  await expect(told).toHaveCount(0);
});
