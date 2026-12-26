import type { Page } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  lowLinks,
  signIn,
  signInWithForm,
  test,
  withAuthenticator,
} from './fixtures';
import { emailChangeLink, forgetMail, mailTo } from './mail';

// A child of the consent age makes their managed account their own (ADR-0010 §7), on their own
// device, which a guardian approved just before.

const flags = {
  ...{ 'sign-in': true, passkeys: true },
  ...{ 'children-accounts': true, 'password-reset': true },
};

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

/** Goes on from the ten recovery codes that come with the first way in (ADR-0030 §1). */
const showsCodes = async (shown: Page) => {
  await expect(shown.getByRole('listitem')).toHaveCount(10);
  await shown.getByRole('link', { name: 'Continue' }).click();
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a child takes their account over, and chooses how to sign in', async ({
      page,
      context,
      baseURL,
      browser,
      accounts,
      account,
    }) => {
      /** Checks a page of the child's, which without JavaScript is the same. */
      const checked = async (shown: Page, state: string) => {
        if (!javaScriptEnabled) return;
        await expectAccessible(shown, state);
        await fits(shown, state);
      };
      const own = `mia-${test.info().testId}@example.org`;
      await forgetMail(own);
      await forgetMail(account.email);
      await forceFlags(context, baseURL, flags);
      await accounts.addSecondFactor(account.email);
      const birthDate = Temporal.Now.plainDateISO().subtract({ years: 16, days: 1 }).toString();
      await accounts.addChildAccount(account.email, [], { birthDate });

      const phone = await deviceOf(browser, 'phone', flags, { javaScriptEnabled });
      const theirs = await phone.newPage();
      await theirs.setViewportSize({ width: 320, height: 800 });
      if (javaScriptEnabled) await withAuthenticator(theirs);
      await theirs.goto('/sign-in/device?child');
      await theirs.getByRole('button', { name: 'Show a code' }).click();
      const code = (await theirs.getByRole('code').textContent()) ?? '';
      await signIn(page, account);
      await page.goto('/approve-device');
      await page.getByLabel('Code on the new device').fill(code);
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('radio', { name: 'Mia' }).check();
      await page.getByRole('button', { name: 'Approve this device' }).click();
      await expect(page.getByText('shows the child’s name')).toBeVisible();
      if (!javaScriptEnabled) await theirs.getByRole('button', { name: 'continue' }).click();
      await expect(theirs.getByText('the account of Mia')).toBeVisible({ timeout: 15_000 });

      await theirs.goto('/security');
      const section = theirs.getByRole('region', { name: 'Make this account your own' });
      await checked(theirs, 'the child’s security page');
      await section.getByLabel('Your own e-mail address').fill(own);
      await theirs.keyboard.press('Enter');
      await expect(section.getByRole('status')).toContainText(`If ${own} can be used`);

      // Opening the link changes nothing yet, and says what will.
      await theirs.goto(await emailChangeLink(own));
      await expect(theirs).toHaveTitle('Make this account your own · Householdr');
      await expect(theirs.getByRole('main')).toContainText(`with ${own} as its address`);
      await checked(theirs, 'confirming it');
      await expect(theirs.getByRole('main')).toContainText('Heads of your household can see');
      await theirs.getByLabel('I accept the terms').check();
      const confirm = theirs.getByRole('button', { name: 'Make it my own' });
      await confirm.focus();
      await theirs.keyboard.press('Enter');

      await expect(theirs).toHaveURL('/reset-password');
      await expect(theirs.getByRole('heading', { level: 1 })).toHaveText('Choose how you sign in');
      await checked(theirs, 'choosing how to sign in');
      if (javaScriptEnabled) {
        await theirs.getByRole('button', { name: 'Add a new passkey' }).click();
        await showsCodes(theirs);
        await expect(theirs).toHaveURL('/sign-in?passkey=added');
        await theirs.getByRole('button', { name: 'Sign in with a passkey' }).click();
        await expect(theirs).not.toHaveURL('/sign-in?passkey=added');
      } else {
        // Playwright's text locators skip what is inside <noscript> (TEST-3 exception).
        const unsupported = theirs.locator('noscript p');
        await expect(unsupported).toContainText('This browser can’t make a passkey.');
        const password = 'a password of my own';
        await theirs.getByLabel('New password').fill(password);
        await theirs.getByRole('button', { name: 'Save the new password' }).click();
        await showsCodes(theirs);
        await expect(theirs).toHaveURL('/sign-in?password=changed');
        await signInWithForm(theirs, { email: own, password });
      }
      await theirs.goto('/security');
      await expect(theirs.getByText(`Your account’s address is ${own}.`)).toBeVisible();
      await expect(section).toHaveCount(0);

      // The guardian is told, without the address, and no longer sees the child's devices.
      const notice = await mailTo(
        account.email,
        'Your child now runs their own Householdr account',
      );
      expect(notice).not.toContain(own);
      await page.goto('/children');
      await expect(page.getByText('None of your children has a device')).toBeVisible();
      await phone.close();
    });
  });
}

test('someone who turned 18 with a managed account gives it an address of their own', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}) => {
  const own = `mia-${test.info().testId}@example.org`;
  await forgetMail(own);
  await forceFlags(context, baseURL, flags);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const birthDate = Temporal.Now.plainDateISO().subtract({ years: 9 }).toString();
  await accounts.addChild(id, 'Mia', birthDate, account.email);

  const phone = await deviceOf(browser, 'phone', flags);
  const theirs = await phone.newPage();
  await theirs.setViewportSize({ width: 320, height: 800 });
  await theirs.goto('/sign-in/device?child');
  await theirs.getByRole('button', { name: 'Show a code' }).click();
  const code = (await theirs.getByRole('code').textContent()) ?? '';
  await signIn(page, account);
  await page.goto('/approve-device');
  await page.getByLabel('Code on the new device').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('radio', { name: 'Mia' }).check();
  await page.getByRole('checkbox', { name: 'I have parental responsibility' }).check();
  await page.getByRole('button', { name: 'Approve this device' }).click();
  await expect(theirs.getByText('the account of Mia')).toBeVisible({ timeout: 15_000 });

  await accounts.turnEighteen(id, 'Mia');
  await accounts.makeGrownAdults(id);

  // The parent no longer runs the account, which stays signed in.
  await page.goto('/children');
  await expect(page.getByText('None of your children has a device')).toBeVisible();
  await theirs.goto('/notification-settings');
  await expect(theirs.getByRole('main')).toContainText('your own e-mail address first');
  await expectAccessible(theirs, 'the notification settings at 18');
  await fits(theirs, 'the notification settings at 18');
  // The page of a paused household leads to where they can make it go on.
  await theirs.goto('/paused');
  await expectAccessible(theirs, 'a paused household at 18');
  await fits(theirs, 'a paused household at 18');
  await theirs.getByRole('link', { name: 'Security' }).click();
  await expect(theirs).toHaveURL('/security');
  const section = theirs.getByRole('region', { name: 'Make this account your own' });
  await expect(section).toContainText('You’re 18');
  await expectAccessible(theirs, 'the security page at 18');
  await fits(theirs, 'the security page at 18');
  await section.getByLabel('Your own e-mail address').fill(own);
  await theirs.keyboard.press('Enter');
  await expect(section.getByRole('status')).toContainText(`If ${own} can be used`);

  await theirs.goto(await emailChangeLink(own));
  await expect(theirs.getByRole('main')).toContainText(`with ${own} as its address`);
  await expect(theirs.getByRole('main')).not.toContainText('guardian');
  await expectAccessible(theirs, 'confirming it at 18');
  await theirs.getByLabel('I accept the terms').check();
  await theirs.getByRole('button', { name: 'Make it my own' }).click();
  await expect(theirs).toHaveURL('/reset-password');
  await phone.close();
});
