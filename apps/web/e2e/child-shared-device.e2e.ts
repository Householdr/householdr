import type { Page } from '@playwright/test';
import { deviceOf, expect, expectAccessible, forceFlags, signIn, test } from './fixtures';

// Two children on one tablet, put on it by their guardian: a tap changes who uses it (ADR-0010 §7,
// clarification).

const flags = {
  ...{ 'sign-in': true, onboarding: true, 'offline-completions': true },
  'children-accounts': true,
};

/** The birth date of a child below every country's consent age. */
const nineYearsAgo = Temporal.Now.plainDateISO().subtract({ years: 9 }).toString();

/** Whether nothing sticks out of the right side of `shown`, with text at both sizes. */
const fits = async (shown: Page, state: string) => {
  for (const size of ['100%', '200%']) {
    const [content, width] = await shown.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      const widths = [root.scrollWidth, root.clientWidth] as const;
      root.style.fontSize = '';
      return widths;
    }, size);
    expect(content, `${state}, text at ${size}`).toBeLessThanOrEqual(width);
  }
};

/** The guardian on `phone` approves the tablet for child `name`, which shows a code on `asking`. */
const approve = async (asking: Page, phone: Page, name: string) => {
  await asking.goto('/sign-in/device?child');
  await asking.getByRole('button', { name: 'Show a code' }).click();
  const code = (await asking.getByRole('code').textContent()) ?? '';
  await phone.goto('/approve-device');
  await phone.getByLabel('Code on the new device').fill(code);
  await phone.getByRole('button', { name: 'Continue' }).click();
  await phone.getByRole('radio', { name }).check();
  await phone.getByRole('checkbox', { name: 'I have parental responsibility' }).check();
  await phone.getByRole('button', { name: 'Approve this device' }).click();
  await expect(phone.getByText('shows the child’s name')).toBeVisible();
};

/** The guardian on `phone` puts child `name` on the tablet, whose page is `asking`. */
const putOn = async (asking: Page, phone: Page, name: string, javaScriptEnabled = true) => {
  await approve(asking, phone, name);
  if (!javaScriptEnabled) await asking.getByRole('button', { name: 'continue' }).click();
  await expect(asking.getByText(`the account of ${name}`)).toBeVisible({ timeout: 15_000 });
};

const goOnAs = (shown: Page, name: string) =>
  shown.getByRole('button', { name: `Go on as ${name}` });

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('two children change who uses a tablet, and one signs out', async ({
      page,
      context,
      baseURL,
      browser,
      accounts,
      account,
    }) => {
      const checked = async (shown: Page, state: string) => {
        if (!javaScriptEnabled) return;
        await expectAccessible(shown, state);
        await fits(shown, state);
      };
      await forceFlags(context, baseURL, flags);
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      for (const name of ['Mia', 'Kim']) {
        await accounts.addChild(id, name, nineYearsAgo, account.email);
      }
      await signIn(page, account, `/households/${id}`);
      await expect(page.getByRole('link', { name: 'Someone else' })).toHaveCount(0);

      const tablet = await deviceOf(browser, 'tablet', flags, { javaScriptEnabled });
      const theirs = await tablet.newPage();
      await theirs.setViewportSize({ width: 320, height: 800 });
      const members = theirs.getByRole('list', { name: 'Members' });
      await putOn(theirs, page, 'Mia', javaScriptEnabled);
      await theirs.goto(`/households/${id}`);
      await theirs.getByRole('link', { name: 'Someone else' }).click();
      await expect(theirs).toHaveTitle('Who’s using this device? · Householdr');
      await expect(theirs.getByText('Nobody else uses this device.')).toBeVisible();

      await putOn(theirs, page, 'Kim', javaScriptEnabled);
      await theirs.goto('/change-child');
      await expect(theirs.getByText('Kim is using it now.')).toBeVisible();
      await checked(theirs, 'the children on the tablet');
      // With the keyboard only (UI-7).
      await goOnAs(theirs, 'Mia').press('Enter');
      await expect(members).toContainText('Mia (you)');

      // Mia signs out, which leaves Kim on the tablet.
      await theirs.goto('/security');
      await theirs.getByRole('button', { name: 'Sign out', exact: true }).first().click();
      await expect(theirs.getByRole('heading', { name: 'Who’s using this device?' })).toBeVisible();
      await expect(goOnAs(theirs, 'Mia')).toHaveCount(0);
      await checked(theirs, 'the sign-in page of the tablet');
      await goOnAs(theirs, 'Kim').click();
      await expect(members).toContainText('Kim (you)');
      await tablet.close();
    });
  });
}

test('a task one child marked done without a connection never counts for another', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  // Kim gets the task, as Mia joins once the week is planned.
  await accounts.addChild(id, 'Kim', nineYearsAgo, account.email);
  await accounts.setShare(id, account.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await accounts.addChild(id, 'Mia', nineYearsAgo, account.email);
  await signIn(page, account, `/households/${id}`);
  const tablet = await deviceOf(browser, 'tablet', flags);
  const first = await tablet.newPage();
  await putOn(first, page, 'Mia');
  await putOn(first, page, 'Kim');

  // Kim marks it done, but it doesn't get through; in another tab, Mia goes on.
  await first.goto(`/households/${id}/plan`);
  const box = first.getByRole('checkbox', { name: /^Done: Dishes, / });
  const lost = (url: URL) => url.pathname.endsWith('/plan') && url.search.startsWith('?/complete');
  await first.route(lost, (route) => route.abort());
  await box.click();
  await expect(first.getByText('Not sent yet. Keep this page open until it’s sent.')).toBeVisible();
  const second = await tablet.newPage();
  await second.goto('/change-child');
  await goOnAs(second, 'Mia').click();
  await expect(second.getByRole('list', { name: 'Members' })).toContainText('Mia (you)');

  const answer = first.waitForResponse((response) => lost(new URL(response.url())));
  await first.unroute(lost);
  await first.evaluate(() => window.dispatchEvent(new Event('online')));
  expect(((await (await answer).json()) as { type: string }).type).not.toBe('success');
  await second.goto(`/households/${id}/plan`);
  const dishes = second.getByRole('listitem').filter({ hasText: 'Dishes' });
  await expect(dishes).toContainText('Kim');
  await expect(dishes).not.toContainText('Done today');
  await tablet.close();
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a child whose guardian doesn’t look after the others isn’t put on the tablet', async ({
      page,
      context,
      baseURL,
      browser,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, flags);
      const sam = { email: `sam-${test.info().testId}@example.org`, password: account.password };
      await accounts.add(sam);
      const homes: string[] = [];
      for (const [{ email }, home, name] of [
        [account, 'Ash Lane', 'Mia'],
        [sam, 'Birch Court', 'Kim'],
      ] as const) {
        await accounts.addSecondFactor(email);
        const id = await accounts.addHousehold(email, home);
        await accounts.addChild(id, name, nineYearsAgo, email);
        homes.push(`/households/${id}`);
      }
      const tablet = await deviceOf(browser, 'tablet', flags, { javaScriptEnabled });
      const theirs = await tablet.newPage();
      await signIn(page, account, homes[0]);
      await putOn(theirs, page, 'Mia', javaScriptEnabled);
      const phone = await deviceOf(browser, 'sam', flags, { javaScriptEnabled });
      const other = await phone.newPage();
      await signIn(other, sam, homes[1]);
      await approve(theirs, other, 'Kim');
      if (!javaScriptEnabled) await theirs.getByRole('button', { name: 'continue' }).click();
      const why = theirs.getByText(
        'The children already on this device have to sign out here first.',
      );
      await expect(why).toBeVisible({ timeout: 15_000 });
      if (javaScriptEnabled) await expectAccessible(theirs, 'refused');
      await theirs.goto('/change-child');
      await expect(theirs.getByText('Mia is using it now.')).toBeVisible();
      await phone.close();
      await tablet.close();
    });
  });
}
