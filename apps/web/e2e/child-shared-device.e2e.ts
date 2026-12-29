import type { Page } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  lowLinks,
  openBarMenu,
  signIn,
  signInWithForm,
  test,
} from './fixtures';
import { unfold } from './plan';

// Two children on one tablet, put on it by their guardian: a tap changes who uses it (ADR-0010 §7,
// clarification).

const flags = {
  ...{ 'sign-in': true, onboarding: true, passkeys: true },
  'children-accounts': true,
};

/** The birth date of a child below every country's consent age. */
const nineYearsAgo = Temporal.Now.plainDateISO().subtract({ years: 9 }).toString();

/**
 * Whether nothing sticks out of the right side of `shown`, with text at both sizes, and its links are
 * easy to tap (UI-8).
 */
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
  expect(await lowLinks(shown), `${state}, links`).toEqual([]);
};

/** The guardian on `phone` types the code that `asking` shows. */
const findsIt = async (phone: Page, asking: Page) => {
  const code = (await asking.getByRole('code').textContent()) ?? '';
  await phone.goto('/approve-device');
  const typed = phone.getByLabel('Code on the new device');
  // The page keeps a code it found before.
  if (!(await typed.isVisible())) await phone.context().clearCookies({ name: /device-code/ });
  await phone.goto('/approve-device');
  await typed.fill(code);
  await phone.getByRole('button', { name: 'Continue' }).click();
};

/** The guardian on `phone` approves the tablet for child `name`, which shows a code on `asking`. */
const approve = async (asking: Page, phone: Page, name: string) => {
  await asking.goto('/sign-in/device?child');
  // Unless it shows one already.
  const show = asking.getByRole('button', { name: 'Show a code' });
  if (await show.isVisible()) await show.click();
  await findsIt(phone, asking);
  await phone.getByRole('radio', { name }).check();
  await phone.getByRole('checkbox', { name: 'I have parental responsibility' }).check();
  await phone.getByRole('button', { name: 'Approve this device' }).click();
  await expect(phone.getByText('shows the child’s name')).toBeVisible();
};

/**
 * The tablet, whose page is `asking`, goes on as child `name`, whom a guardian approved. It asks every
 * 5 seconds, which `child-device.e2e.ts` waits for: here its clock goes on instead.
 */
const goesOn = async (asking: Page, name: string, javaScriptEnabled: boolean) => {
  if (javaScriptEnabled) await asking.clock.runFor(5000);
  else await asking.getByRole('button', { name: 'continue' }).click();
  await expect(asking.getByText(`the account of ${name}`)).toBeVisible({ timeout: 15_000 });
};

/** The guardian on `phone` puts child `name` on the tablet, whose page is `asking`. */
const putOn = async (asking: Page, phone: Page, name: string, javaScriptEnabled = true) => {
  if (javaScriptEnabled) await asking.clock.install();
  await approve(asking, phone, name);
  await goesOn(asking, name, javaScriptEnabled);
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
      await expect(page.getByRole('link', { name: 'Who’s using this device?' })).toHaveCount(0);

      const tablet = await deviceOf(browser, 'tablet', flags, { javaScriptEnabled });
      const theirs = await tablet.newPage();
      await theirs.setViewportSize({ width: 320, height: 800 });
      const members = theirs.getByRole('list', { name: 'Members' });
      await putOn(theirs, page, 'Mia', javaScriptEnabled);
      await theirs.goto(`/households/${id}`);
      // A tap out of curiosity would lock Mia out, so the button is only on the security page.
      await expect(theirs.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
      await theirs.getByRole('link', { name: 'Who’s using this device?' }).click();
      await expect(theirs).toHaveTitle('Who’s using this device? · Householdr');
      await expect(theirs.getByText('Nobody else uses this device.')).toBeVisible();
      const above = theirs.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link');
      await expect(above).toHaveText('Household');
      await expect(above).toHaveAttribute('href', `/households/${id}`);

      // The menu in the bar has it on every page.
      await theirs.goto('/account');
      const bar = await openBarMenu(theirs);
      await expect(bar.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
      await bar.getByRole('link', { name: 'Who’s using this device?' }).click();
      await expect(theirs).toHaveURL('/change-child');

      // Their guardian puts Kim on it too, while Mia is signed in.
      await theirs.getByRole('link', { name: 'Add a child' }).click();
      await expect(theirs).toHaveTitle('Ask a parent · Householdr');
      await expect(theirs.getByRole('link', { name: 'Who’s using this device?' })).toBeVisible();
      await theirs.getByRole('button', { name: 'Show a code' }).click();
      await findsIt(page, theirs);
      await expect(page.getByText('can open each other’s account there')).toBeVisible();
      await checked(page, 'approving a tablet that a child uses');
      await putOn(theirs, page, 'Kim', javaScriptEnabled);
      await theirs.goto('/security');
      await expect(theirs.getByText('Add a passkey that only you can use')).toBeVisible();
      await expect(theirs.getByText('has to approve this device again')).toBeVisible();
      await checked(theirs, 'the security page of a child on the tablet');
      await theirs.goto('/notification-settings');
      await expect(theirs.getByText('Push works here for one of you')).toBeVisible();
      await theirs.goto('/change-child');
      await expect(theirs.getByText('Kim is using it now.')).toBeVisible();
      await checked(theirs, 'the children on the tablet');
      // With the keyboard only (UI-7).
      await goOnAs(theirs, 'Mia').press('Enter');
      await expect(members).toContainText('Mia (you)');

      await theirs.goto('/signed-in');
      await expect(theirs.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
      await expect(theirs.getByText('Add a passkey')).toHaveCount(0);
      const security = theirs.getByRole('link', { name: 'Security', exact: true });
      await expect(security).toHaveAttribute('href', '/security');
      await checked(theirs, 'who is signed in on the tablet');

      // Their parent signs in on it, reads that they stay, and leaves it to them.
      await theirs.getByRole('link', { name: 'Who’s using this device?' }).click();
      await theirs.getByRole('link', { name: 'Sign in as someone else' }).click();
      await expect(theirs).toHaveURL('/sign-in');
      // Whoever tapped it by mistake finds the way back.
      await theirs.getByRole('link', { name: 'Who’s using this device?' }).click();
      await expect(theirs).toHaveURL('/change-child');
      await signInWithForm(theirs, account, `/households/${id}`);
      await openBarMenu(theirs);
      await expect(theirs.getByText('Children use this device too.')).toBeVisible();
      await checked(theirs, 'the household of a parent on the tablet');
      await theirs.getByRole('button', { name: 'Sign out', exact: true }).click();
      await goOnAs(theirs, 'Mia').click();
      await expect(members).toContainText('Mia (you)');

      // Mia signs out, which leaves Kim on the tablet.
      await theirs.goto('/security');
      await theirs.getByRole('button', { name: 'Sign out', exact: true }).click();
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
  await expect(first.getByRole('link', { name: 'Who’s using this device?' })).toBeVisible();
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
  const week = second.getByRole('region', { name: /^This week: / });
  const kims = week.getByRole('region', { name: 'Kim' });
  await unfold(kims);
  const dishes = kims.getByRole('listitem').filter({ hasText: 'Dishes' });
  await expect(dishes).toBeVisible();
  await expect(dishes).not.toContainText('Done today');
  await tablet.close();
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a tap on a child who was signed out elsewhere says so, with the focus there (UI-7)', async ({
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
      const names = ['Mia', 'Kim', 'Lee'];
      for (const name of names) await accounts.addChild(id, name, nineYearsAgo, account.email);
      await signIn(page, account, `/households/${id}`);
      const tablet = await deviceOf(browser, 'tablet', flags, { javaScriptEnabled });
      const theirs = await tablet.newPage();
      for (const name of names) await putOn(theirs, page, name, javaScriptEnabled);
      const signOut = async (name: string) => {
        await page.goto('/children');
        const child = page.getByRole('region', { name });
        await child.getByRole('button', { name: 'Sign out' }).click();
        await expect(child.getByText('Not signed in on any device.')).toBeVisible();
      };
      const gone = theirs.getByRole('region', { name: 'Signing in didn’t work' });

      // Lee is using it, and then nobody is.
      await theirs.goto('/change-child');
      await signOut('Mia');
      await goOnAs(theirs, 'Mia').click();
      await expect(gone).toContainText('They aren’t signed in on this device any more.');
      await expect(gone).toBeFocused();
      if (javaScriptEnabled) await expectAccessible(theirs, 'a child who is gone');
      await signOut('Lee');
      await theirs.goto('/sign-in');
      await signOut('Kim');
      await goOnAs(theirs, 'Kim').click();
      await expect(theirs).toHaveURL('/sign-in?child=gone');
      await expect(gone).toBeFocused();
      await tablet.close();
    });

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
      await theirs.goto('/sign-in/device?child');
      await theirs.getByRole('button', { name: 'Show a code' }).click();
      await findsIt(other, theirs);
      await expect(
        other.getByText('Ask someone who is a parent or guardian of all of them.'),
      ).toBeVisible();
      await expect(other.getByRole('radio')).toHaveCount(0);
      if (javaScriptEnabled) await expectAccessible(other, 'refused');

      // Once Mia signed out, the same code will do.
      await theirs.goto('/security');
      await theirs.getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect(theirs).toHaveURL('/sign-in');
      await theirs.goto('/sign-in/device?child');
      await other.reload();
      await other.getByRole('radio', { name: 'Kim' }).check();
      await other.getByRole('checkbox', { name: 'I have parental responsibility' }).check();
      await other.getByRole('button', { name: 'Approve this device' }).click();
      await expect(other.getByText('shows the child’s name')).toBeVisible();
      await goesOn(theirs, 'Kim', javaScriptEnabled);
      await phone.close();
      await tablet.close();
    });
  });
}

test('someone who turned 18 reads that the others can open their account there until it is their own', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}) => {
  const released = { ...flags, 'password-reset': true };
  await forceFlags(context, baseURL, released);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  for (const name of ['Mia', 'Kim']) await accounts.addChild(id, name, nineYearsAgo, account.email);
  await signIn(page, account, `/households/${id}`);
  const tablet = await deviceOf(browser, 'tablet', released);
  const theirs = await tablet.newPage();
  await theirs.setViewportSize({ width: 320, height: 800 });
  await putOn(theirs, page, 'Mia');
  await putOn(theirs, page, 'Kim');
  await accounts.turnEighteen(id, 'Kim');
  await accounts.makeGrownAdults(id);
  await theirs.goto('/security');
  await expect(theirs.getByRole('region', { name: 'Make this account your own' })).toContainText(
    'They can open your account here until it’s your own.',
  );
  await expect(theirs.getByText('you need a passkey to sign in again')).toBeVisible();
  await expectAccessible(theirs, 'the security page at 18, on a shared tablet');
  await fits(theirs, 'the security page at 18, on a shared tablet');
  await tablet.close();
});
