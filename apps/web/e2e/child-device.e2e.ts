import type { Page } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  lowLinks,
  signIn,
  test,
  withAuthenticator,
} from './fixtures';

// A guardian signs in a child's own device, which makes the child's account the first time (ADR-0010
// §4, §7). The child's device is a browser of its own, from another network.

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

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a guardian sets up the child’s first device, with their consent', async ({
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
      await accounts.addChild(id, 'Mia', nineYearsAgo, account.email);

      const tablet = await deviceOf(browser, 'tablet', flags, { javaScriptEnabled });
      const asking = await tablet.newPage();
      if (javaScriptEnabled) await withAuthenticator(asking);
      // On the way to a page, which signing in leads back to (ADR-0010 §2, clarification).
      await asking.goto(`/households/${id}`);
      await asking.getByRole('link', { name: 'Ask a parent' }).click();
      await expect(asking).toHaveTitle('Ask a parent · Householdr');
      if (javaScriptEnabled) await expectAccessible(asking, 'asking a parent');
      await asking.getByRole('button', { name: 'Show a code' }).click();
      await expect(asking.getByText('A parent scans the QR code')).toBeVisible();
      const code = (await asking.getByRole('code').textContent()) ?? '';

      await signIn(page, account, `/households/${id}`);
      await page.getByRole('link', { name: 'Correct Mia’s profile' }).click();
      await page.getByRole('link', { name: 'Set up a device for Mia' }).click();
      await expect(page.getByText('For a child’s device')).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'asking for the code');
      await page.getByLabel('Code on the new device').fill(code);
      await page.getByRole('button', { name: 'Continue' }).click();

      // Nobody is chosen beforehand, and the consent shows only for a child without an account.
      const who = page.getByRole('group', { name: 'Who is this device for?' });
      await expect(who.getByRole('radio')).toHaveCount(1);
      await expect(who.getByRole('radio', { checked: true })).toHaveCount(0);
      const consent = page.getByRole('checkbox', { name: 'I have parental responsibility' });
      await expect(consent).toBeHidden();
      await who.getByRole('radio', { name: 'Mia' }).check();
      await expect(consent).not.toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'the child is chosen');
      await page.getByRole('button', { name: 'Approve this device' }).click();
      const summary = page.getByRole('region', { name: 'The device isn’t approved yet' });
      await expect(summary).toBeVisible();
      await expect(who.getByRole('radio', { name: 'Mia' })).toBeChecked();
      if (javaScriptEnabled) await expectAccessible(page, 'without the consent');
      await consent.check();
      await page.getByRole('button', { name: 'Approve this device' }).click();
      await expect(page.getByText('shows the child’s name')).toBeVisible();

      if (!javaScriptEnabled) await asking.getByRole('button', { name: 'continue' }).click();
      await expect(asking.getByText('the account of Mia')).toBeVisible({ timeout: 15_000 });
      const goesOn = asking.getByRole('link', { name: 'Continue' });
      await expect(goesOn).toHaveAttribute('href', `/households/${id}`);
      if (javaScriptEnabled) {
        // Its first passkey, without a password or another passkey to confirm it with (§7).
        await asking.getByRole('link', { name: 'Add a passkey' }).click();
        const passkeys = asking.getByRole('region', { name: 'Passkeys' });
        await passkeys.getByRole('button', { name: 'Add a passkey' }).click();
        await passkeys.getByRole('button', { name: 'Add the passkey' }).click();
        await expect(passkeys.getByRole('status')).toHaveText('The passkey is added.');
        await expectAccessible(asking, 'the child’s security page');
      }
      await asking.goto(`/households/${id}`);
      await expect(asking.getByRole('list', { name: 'Members' })).toContainText('Mia (you)');
      await tablet.close();
    });
  });
}

test('someone who guards no child can’t approve a child’s device, and reads who can', async ({
  page,
  context,
  baseURL,
  browser,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  const tablet = await deviceOf(browser, 'tablet', flags);
  const asking = await tablet.newPage();
  await asking.goto('/sign-in/device?child');
  await asking.getByRole('button', { name: 'Show a code' }).click();
  const code = (await asking.getByRole('code').textContent()) ?? '';
  await signIn(page, account, '/');
  await page.goto('/approve-device');
  await page.getByLabel('Code on the new device').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Only a parent or guardian of that child')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve this device' })).toHaveCount(0);
  await expect(page.getByText(account.email)).toHaveCount(0);
  await expectAccessible(page, 'for someone who guards no child');
  await tablet.close();
});

test('a guardian reads why there is no account to make for a child of the consent age (§9, UI-7)', async ({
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
  const birthDate = Temporal.Now.plainDateISO().subtract({ years: 16 }).toString();
  await accounts.addChild(id, 'Noa', birthDate, account.email);
  const why = page.getByText('Noa is old enough to agree to an account themselves');

  await page.setViewportSize({ width: 320, height: 800 });
  await signIn(page, account, `/households/${id}`);
  await page.getByRole('link', { name: 'Correct Noa’s profile' }).click();
  await expect(why).toBeVisible();
  await expect(page.getByRole('link', { name: 'Set up a device' })).toHaveCount(0);
  await expectAccessible(page, 'the profile of a child of the consent age');
  await fits(page, 'the profile of a child of the consent age');

  const tablet = await deviceOf(browser, 'tablet', flags);
  const asking = await tablet.newPage();
  await asking.goto('/sign-in/device?child');
  await asking.getByRole('button', { name: 'Show a code' }).click();
  const code = (await asking.getByRole('code').textContent()) ?? '';
  await page.goto('/approve-device');
  await page.getByLabel('Code on the new device').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(why).toBeVisible();
  await expect(page.getByText('Only a parent or guardian of that child')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Approve this device' })).toHaveCount(0);
  await expectAccessible(page, 'approving for a child of the consent age');
  await fits(page, 'approving for a child of the consent age');
  await tablet.close();
});

test('nothing of it shows while it isn’t released (CODE-20)', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'children-accounts': false });
  await page.goto('/sign-in');
  await expect(page.getByRole('link', { name: 'Ask a parent' })).toHaveCount(0);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addChild(id, 'Mia', nineYearsAgo, account.email);
  await signIn(page, account, `/households/${id}`);
  await page.getByRole('link', { name: 'Correct Mia’s profile' }).click();
  await expect(page.getByRole('button', { name: 'Save' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Set up a device' })).toHaveCount(0);
});

test('works with the keyboard only, and fits 320 px, also with text at 200% (UI-7, UI-16)', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, flags);
  await page.setViewportSize({ width: 320, height: 800 });
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addChild(id, 'Mia', nineYearsAgo, account.email);

  const tablet = await deviceOf(browser, 'tablet', flags);
  const asking = await tablet.newPage();
  await asking.setViewportSize({ width: 320, height: 800 });
  await asking.goto('/sign-in/device?child');
  await fits(asking, 'asking a parent');
  await asking.getByRole('button', { name: 'Show a code' }).press('Enter');
  const code = (await asking.getByRole('code').textContent()) ?? '';
  await expect(asking.getByRole('heading', { level: 1 })).toBeFocused();
  await fits(asking, 'the code');

  await signIn(page, account, `/households/${id}`);
  await page.goto('/approve-device');
  await fits(page, 'asking for the code');
  await page.getByLabel('Code on the new device').fill(code);
  await page.keyboard.press('Enter');
  // Each step's own heading, rather than the top of the page.
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Approve this device?');
  await expect(heading).toBeFocused();
  await expect(page.getByRole('radio', { name: 'Me' })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Mia' }).focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('radio', { name: 'Mia' })).toBeChecked();
  await fits(page, 'the child is chosen');
  await page.keyboard.press('Tab');
  const consent = page.getByRole('checkbox', { name: 'I have parental responsibility' });
  await expect(consent).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'The device isn’t approved yet' })).toBeFocused();
  await fits(page, 'without the consent');
  await consent.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByText('shows the child’s name')).toBeVisible();
  await expect(heading).toHaveText('Device approved');
  await expect(heading).toBeFocused();
  await fits(page, 'approved');
  await expect(asking.getByText('the account of Mia')).toBeVisible({ timeout: 15_000 });
  await fits(asking, 'signed in');
  await tablet.close();
});
