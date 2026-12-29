import type { testAccounts, TestAccount } from '@householdr/auth/testing';
import type { Browser, BrowserContext, Page } from '@playwright/test';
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
import { emailChangeLink, forgetMail, mailTo, stopTakeOverLink, takenOverLink } from './mail';

// A child of the consent age makes their managed account their own (ADR-0010 §7), on their own
// device, which a guardian approved just before. It takes 7 days, in which it can be stopped
// (ADR-0043).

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

/** The fixtures that putting a child on their own device takes. */
interface Fixtures {
  page: Page;
  context: BrowserContext;
  baseURL: string | undefined;
  browser: Browser;
  accounts: Awaited<ReturnType<typeof testAccounts>>;
  account: TestAccount;
}

/** Mia, 16, on a phone that `page`'s guardian just approved, and what they do there to take over. */
const childOnTheirPhone = async (
  { page, context, baseURL, browser, accounts, account }: Fixtures,
  javaScriptEnabled: boolean,
) => {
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
  return {
    ...{ own, phone, theirs, section },
    /** Checks a page, which without JavaScript is the same. */
    checked: async (shown: Page, state: string) => {
      if (!javaScriptEnabled) return;
      await expectAccessible(shown, state);
      await fits(shown, state);
    },
    /** Asks for the link to the new address, and opens it. */
    asks: async () => {
      await section.getByLabel('Your own e-mail address').fill(own);
      await theirs.keyboard.press('Enter');
      await expect(section.getByRole('status')).toContainText(`If ${own} can be used`);
      await theirs.goto(await emailChangeLink(own));
    },
    /** Confirms it, which starts the 7 days. */
    confirms: async () => {
      await theirs.getByLabel('I accept the terms').check();
      await theirs.getByRole('button', { name: 'Make it my own' }).focus();
      await theirs.keyboard.press('Enter');
      await expect(theirs.getByRole('status')).toContainText('It has started.');
    },
    /** What the child reads on every page meanwhile. */
    notice: theirs.getByText('This account becomes your own on'),
  };
};

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a child takes their account over in 7 days, and chooses how to sign in', async ({
      page,
      context,
      baseURL,
      browser,
      accounts,
      account,
    }) => {
      const fixtures = { page, context, baseURL, browser, accounts, account };
      const mia = await childOnTheirPhone(fixtures, javaScriptEnabled);
      const { own, phone, theirs, section, checked, notice } = mia;
      await checked(theirs, 'the child’s security page');
      await mia.asks();

      // Opening the link changes nothing yet, and says what will.
      await expect(theirs).toHaveTitle('Make this account your own · Householdr');
      await expect(theirs.getByRole('main')).toContainText(`with ${own} as its address`);
      await checked(theirs, 'confirming it');
      await expect(theirs.getByRole('main')).toContainText('Heads of your household can see');
      await expect(theirs.getByRole('main')).toContainText('It takes 7 days.');
      await mia.confirms();
      await checked(theirs, 'started');

      // They read it on every page, and their guardian on theirs, without the address.
      await theirs.goto('/account');
      await expect(notice).toBeVisible();
      await checked(theirs, 'a page while it takes 7 days');
      const told = await mailTo(
        account.email,
        'Your child is taking over their Householdr account',
      );
      expect(told).not.toContain(own);
      await page.goto('/children');
      await expect(page.getByText('Mia is taking over this account')).toBeVisible();
      await checked(page, 'the guardian’s page while it takes 7 days');
      await expect(page.getByRole('main')).not.toContainText(own);

      // The 7 days go by, and the new address gets a link to make a way to sign in.
      await accounts.endTakeOverWait(own);
      await theirs.goto(await takenOverLink(own));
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
      const done = await mailTo(account.email, 'Your child now runs their own Householdr account');
      expect(done).not.toContain(own);
      await page.goto('/children');
      await expect(page.getByText('You don’t manage a child’s account here now')).toBeVisible();
      await phone.close();
    });

    test('a child stops taking their account over, and so does whoever reads the new address', async ({
      page,
      context,
      baseURL,
      browser,
      accounts,
      account,
    }) => {
      const fixtures = { page, context, baseURL, browser, accounts, account };
      const mia = await childOnTheirPhone(fixtures, javaScriptEnabled);
      const { own, phone, theirs, section, checked, notice } = mia;
      await mia.asks();
      await mia.confirms();

      // The child stops it, and nothing changed. Asked again, whoever reads the address can too.
      await theirs.goto('/security');
      await expect(notice).toBeVisible();
      await checked(theirs, 'the security page while it takes 7 days');
      await section.getByRole('button', { name: 'Stop it' }).click();
      await expect(section.getByRole('status')).toContainText('It’s stopped.');
      await mailTo(own, 'Your Householdr account stays as it was');
      await mailTo(account.email, 'Your child’s Householdr account stays as it was');
      await forgetMail(own);
      await mia.asks();
      await mia.confirms();
      const elsewhere = await browser.newContext({ javaScriptEnabled, baseURL });
      const reader = await elsewhere.newPage();
      await reader.goto(await stopTakeOverLink(own));
      await expect(reader).toHaveURL('/stop-take-over');
      await checked(reader, 'the page to stop it');
      await reader.getByRole('button', { name: 'Stop it' }).click();
      await expect(reader.getByRole('status')).toHaveText(
        'It’s stopped. The account stays as it was.',
      );
      await checked(reader, 'the page after stopping it');
      await elsewhere.close();
      await theirs.goto('/account');
      await expect(notice).toHaveCount(0);
      const ended = theirs.getByText('It was stopped: this account doesn’t become your own now.');
      await expect(ended).toBeVisible();
      await checked(theirs, 'a page that says it ended');
      await theirs.getByRole('button', { name: 'Got it' }).press('Enter');
      await expect(ended).toHaveCount(0);
      await theirs.goto('/account');
      await expect(theirs.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(ended).toHaveCount(0);
      await phone.close();
    });

    test('a guardian has it checked with the child first, after which it goes ahead (ADR-0043 §3)', async ({
      page,
      context,
      baseURL,
      browser,
      accounts,
      account,
    }) => {
      const fixtures = { page, context, baseURL, browser, accounts, account };
      const mia = await childOnTheirPhone(fixtures, javaScriptEnabled);
      const { own, phone, theirs, section, checked, notice } = mia;
      await mia.asks();
      await mia.confirms();

      await page.goto('/children');
      await checked(page, 'the guardian’s page with the button');
      const report = page.getByRole('button', { name: 'I don’t think my child asked for this' });
      await report.press('Enter');
      const thanks = 'Thank you. It will be checked with your child first.';
      await expect(page.getByRole('status').filter({ hasText: thanks })).toBeVisible();
      await expect(page.getByText('It’s being checked with Mia first.')).toBeVisible();
      await expect(report).toHaveCount(0);
      await checked(page, 'the guardian’s page while it is checked');

      // The child reads that everywhere, and not who asked for it. Their address is told too.
      await theirs.goto('/account');
      await expect(theirs.getByText('once it has been checked with you')).toBeVisible();
      await theirs.getByRole('link', { name: 'See more' }).click();
      await expect(section).toContainText('Without an answer within 14 days it stops');
      await checked(theirs, 'the child’s page while it is checked');

      await accounts.foundToBeTheChild(own);
      await mailTo(own, 'Your Householdr account: the change goes ahead');
      await theirs.goto('/security');
      await expect(section).toContainText('It has been checked.');
      await expect(section.getByRole('button', { name: 'Stop it' })).toHaveCount(0);
      await checked(theirs, 'the child’s page after the check');
      await theirs.goto('/account');
      await expect(notice).toBeVisible();
      await page.goto('/children');
      await expect(page.getByText('It has been checked with Mia.')).toBeVisible();
      await expect(report).toHaveCount(0);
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
  await expect(page.getByText('You don’t manage a child’s account here now')).toBeVisible();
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
  // The same 7 days as before 18 (ADR-0044), in which they can stop it.
  await expect(theirs.getByRole('status')).toContainText('It has started.');
  await theirs.goto('/security');
  await expect(section.getByRole('button', { name: 'Stop it' })).toBeVisible();
  await expectAccessible(theirs, 'the security page while it takes 7 days at 18');
  await accounts.endTakeOverWait(own);
  await theirs.goto(await takenOverLink(own));
  await expect(theirs).toHaveURL('/reset-password');
  await phone.close();
});
