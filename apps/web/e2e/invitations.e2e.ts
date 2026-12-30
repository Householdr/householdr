import type { Browser, Page } from '@playwright/test';
import {
  addAdult,
  addChild,
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  openBarMenu,
  openMember,
  signIn,
  test,
  typeSignIn,
  withAuthenticator,
} from './fixtures';
import { privacyUrl, termsUrl } from './global-setup';
import { forgetMail, mailTo, signUpLink } from './mail';
import { goToNewHousehold, passRecoveryCodes } from './sign-up';

// Invitation links (ADR-0010 §5): a head makes one for a profile, someone with an account accepts
// it and joins as that profile, and the head sees who did.

const password = 'correct horse battery staple';

/** The members as the list shows them. */
const membersOf = (page: Page) => page.getByRole('list', { name: 'Members' }).getByRole('listitem');

/** A page in another person's browser, with or without JavaScript. */
async function someoneElse(browser: Browser, javaScriptEnabled = true) {
  const context = await deviceOf(browser, 'invitee', { javaScriptEnabled });
  return context.newPage();
}

/** Signs the head in to Ash Lane, adds Kim's profile, and makes Kim's link; returns it. */
async function inviteKim(
  page: Page,
  accounts: {
    addSecondFactor: (email: string) => Promise<void>;
    addHousehold: (email: string, name: string) => Promise<string>;
  },
  account: { email: string; password: string },
) {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await addAdult(page, 'Kim');
  await expect(membersOf(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'Invite Kim' }).click();
  const link = page.getByLabel('Invitation link for Kim', { exact: true });
  await expect(link).toHaveAccessibleDescription(/It works once, for 7 days\./);
  return { id, link: await link.inputValue() };
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('someone signs in from the link, joins as the profile, and the head sees who did', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { id, link } = await inviteKim(page, accounts, account);
      expect(link).toMatch(/\/invitations\/[\w-]{43}$/);
      // For when both are in the same room (ADR-0010 §5), with or without JavaScript.
      await expect(
        page.getByRole('img', { name: 'QR code of the invitation link for Kim' }),
      ).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(page, 'link made');

      const sam = { email: `${testInfo.testId}-sam@example.org`, password };
      await accounts.add(sam);
      const invitee = await someoneElse(browser, javaScriptEnabled);
      // The token leaves the address bar at once (ADR-0017 §4).
      const response = await invitee.goto(link);
      await expect(invitee).toHaveURL('/invitation');
      expect(response?.headers()['referrer-policy']).toBe('same-origin');
      await expect(invitee).toHaveTitle('Invitation · Householdr');
      await expect(invitee.getByRole('heading', { level: 1 })).toHaveText('Join Ash Lane');
      await expect(
        invitee.getByText('You’re invited to join Ash Lane on Householdr as Kim.'),
      ).toBeVisible();
      if (javaScriptEnabled) await expectAccessible(invitee, 'invitation, signed out');
      await invitee.getByRole('link', { name: 'Sign in' }).click();
      await typeSignIn(invitee, sam);
      await invitee.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(invitee).toHaveURL('/invitation');
      if (javaScriptEnabled) await expectAccessible(invitee, 'invitation, signed in');
      await invitee.getByRole('button', { name: 'Join the household' }).click();
      await expect(invitee).toHaveURL(`/households/${id}`);
      await expect(membersOf(invitee)).toHaveText([/Robin\s*Head/, /Kim \(you\)\s*Adult/]);

      // The head sees who accepted (ADR-0010 §5); the link is used up.
      await page.goto(`/households/${id}`);
      await expect(membersOf(page).nth(1)).toContainText(sam.email);
      await expect(page.getByRole('button', { name: 'Invite Kim' })).toHaveCount(0);
      await invitee.goto(link);
      await expect(
        invitee.getByText('This invitation has expired or was used already.'),
      ).toBeVisible();
      await invitee.context().close();
    });

    test('leads back from signing up, for someone who has an account after all', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { id, link } = await inviteKim(page, accounts, account);
      const sam = { email: `${testInfo.testId}-sam@example.org`, password };
      await accounts.add(sam);
      await accounts.addSecondFactor(sam.email);
      const invitee = await someoneElse(browser, javaScriptEnabled);
      await invitee.goto(link);
      await invitee.getByRole('link', { name: 'New here? Create an account' }).click();
      // The page's name only: the invitation's token stays in its cookie (ADR-0017 §4).
      await expect(invitee).toHaveURL('/sign-up?next=invitation');

      // An address that is refused, and one that isn't.
      await invitee.locator('form').evaluate((form: HTMLFormElement) => {
        form.noValidate = true;
      });
      await invitee.getByLabel('E-mail address').fill('sam');
      await invitee.getByRole('button', { name: 'Send the link' }).click();
      await expect(
        invitee.getByRole('region', { name: 'Sending the link didn’t work' }),
      ).toBeVisible();
      await expect(invitee).toHaveURL('/sign-up?next=invitation');
      await invitee.getByLabel('E-mail address').fill(sam.email);
      await invitee.getByRole('button', { name: 'Send the link' }).click();
      await expect(invitee.getByRole('status')).toContainText(sam.email);

      // Signing in with a password and a code leads back to the invitation too (ADR-0010 §5).
      await invitee.getByRole('link', { name: 'Already have an account? Sign in' }).click();
      await expect(invitee).toHaveURL('/sign-in?next=invitation');
      await typeSignIn(invitee, sam);
      await invitee.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(invitee).toHaveURL('/sign-in/two-factor?next=invitation');
      await invitee.getByLabel('Code from your authenticator app').fill(await accounts.appCode());
      await invitee.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(invitee).toHaveURL('/invitation');
      await invitee.getByRole('button', { name: 'Join the household' }).click();
      await expect(invitee).toHaveURL(`/households/${id}`);
      await invitee.context().close();
    });

    test('a revoked or replaced link no longer works', async ({
      page,
      browser,
      accounts,
      account,
    }) => {
      const first = await inviteKim(page, accounts, account);
      await page.getByRole('button', { name: 'Make a new link for Kim' }).click();
      const field = page.getByLabel('Invitation link for Kim', { exact: true });
      await expect(field).not.toHaveValue(first.link);
      const second = await field.inputValue();
      await page.goto(`/households/${first.id}`);
      await expect(membersOf(page).nth(1)).toContainText('invitation works 7 more days');
      await openMember(page, 'Kim');
      await expect(
        page.getByText('An invitation link is out. It works for 7 more days.'),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Revoke Kim’s link' }).click();
      await expect(page.getByRole('status').first()).toHaveText(
        'Kim’s link is revoked: it no longer works.',
      );
      const invitee = await someoneElse(browser, javaScriptEnabled);
      for (const link of [first.link, second]) {
        await invitee.goto(link);
        await expect(
          invitee.getByText('This invitation has expired or was used already.'),
        ).toBeVisible();
      }
      if (javaScriptEnabled) await expectAccessible(invitee, 'expired');
      await invitee.context().close();
    });

    test('a new link takes the focus, also when it replaces one', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await accounts.addProfile(id, 'Kim');
      await signIn(page, account, `/households/${id}`);
      const field = page.getByLabel('Invitation link for Kim', { exact: true });
      await page.getByRole('button', { name: 'Invite Kim' }).press('Enter');
      await expect(field).toBeFocused();
      const first = await field.inputValue();

      const again = page.getByRole('button', { name: 'Make a new link for Kim' });
      await again.press('Enter');
      await expect(field).not.toHaveValue(first);
      await expect(field).toBeFocused();
      const second = await field.inputValue();
      await again.click();
      await expect(field).not.toHaveValue(second);
      await expect(field).toBeFocused();

      await page.getByRole('button', { name: 'Revoke Kim’s link' }).click();
      await expect(page.getByRole('status').first()).toHaveText(
        'Kim’s link is revoked: it no longer works.',
      );
      await expect(field).toHaveCount(0);
      await page.getByRole('button', { name: 'Invite Kim' }).click();
      await expect(field).toBeFocused();
    });

    test('a link revoked while the invitation is open says so once it is accepted', async ({
      page,
      browser,
      accounts,
      account,
    }, testInfo) => {
      const { link } = await inviteKim(page, accounts, account);
      const sam = { email: `${testInfo.testId}-sam@example.org`, password };
      await accounts.add(sam);
      const invitee = await someoneElse(browser, javaScriptEnabled);
      await signIn(invitee, sam, '/');
      await invitee.goto(link);
      const join = invitee.getByRole('button', { name: 'Join the household' });
      await expect(join).toBeVisible();
      await page.reload();
      await page.getByRole('button', { name: 'Revoke Kim’s link' }).click();
      await expect(page.getByRole('status').first()).toHaveText(
        'Kim’s link is revoked: it no longer works.',
      );

      await join.click();
      await expect(
        invitee.getByText('This invitation has expired or was used already.'),
      ).toBeVisible();
      await expect(join).toHaveCount(0);
      if (javaScriptEnabled) {
        await expect(invitee.getByRole('heading', { level: 1 })).toBeFocused();
      }
      await invitee.context().close();
    });

    test('a member who joined in the meantime can’t be invited, and the page says so', async ({
      page,
      context,
      browser,
      baseURL,
      accounts,
      account,
    }, testInfo) => {
      const { id, link } = await inviteKim(page, accounts, account);
      // Live updates are off, so nothing loads the page in between and shows who joined (ADR-0019 §1).
      await forceFlags(context, baseURL, { 'live-updates': false });
      await page.goto(`/households/${id}`);
      await openMember(page, 'Kim');
      const sam = { email: `${testInfo.testId}-sam@example.org`, password };
      await accounts.add(sam);
      const invitee = await someoneElse(browser, javaScriptEnabled);
      await signIn(invitee, sam, '/');
      await invitee.goto(link);
      await invitee.getByRole('button', { name: 'Join the household' }).click();
      await expect(invitee).toHaveURL(`/households/${id}`);

      const again = page.getByRole('button', { name: 'Make a new link for Kim' });
      await again.click();
      const refused = page.getByRole('region', { name: 'No link was made' });
      await expect(refused).toContainText(
        'That profile can’t be invited any more. It may have joined already.',
      );
      await expect(refused).toBeFocused();
      await expect(again).toHaveCount(0);
      // Who joined, so that the head notices the wrong person (ADR-0010 §5).
      await expect(page.getByText(`Joined as Robin, ${sam.email}`)).toBeVisible();
      await invitee.context().close();
    });

    test('says when the account is already a member', async ({ page, accounts, account }) => {
      const { link } = await inviteKim(page, accounts, account);
      await page.goto(link);
      await page.getByRole('button', { name: 'Join the household' }).click();
      const summary = page.getByRole('region', { name: 'Joining didn’t work' });
      await expect(summary).toHaveText(/You’re already a member of Ash Lane\./);
      await expect(summary).toBeFocused();
      if (javaScriptEnabled) await expectAccessible(page, 'already a member');
    });
  });
}

test('copies the link where the browser can', async ({ page, context, accounts, account }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { link } = await inviteKim(page, accounts, account);
  await page.getByRole('button', { name: 'Copy the link' }).click();
  await expect(page.getByRole('status').first()).toHaveText('The link is copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
});

/** Opens `link` in `invitee`'s browser, and confirms a new address from there (ADR-0010 §1). */
async function confirmNewAddress(invitee: Page, link: string, email: string) {
  await forgetMail(email);
  await invitee.goto(link);
  const newHere = invitee.getByRole('link', { name: 'New here? Create an account' });
  // What most who are invited need, so as easy to tap as anything else (UI-8).
  expect((await newHere.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await newHere.click();
  await expect(invitee).toHaveURL('/sign-up?next=invitation');
  await invitee.getByLabel('E-mail address').fill(email);
  await invitee.getByRole('button', { name: 'Send the link' }).click();
  await expect(invitee.getByRole('status')).toContainText(email);
  // The link in the e-mail comes back to the invitation, in the browser that opened it.
  await invitee.goto(await signUpLink(email));
  await expect(invitee).toHaveURL('/invitation');
}

test('someone new creates an account with a passkey from the link, and joins', async ({
  page,
  browser,
  accounts,
  account,
}, testInfo) => {
  const { id, link } = await inviteKim(page, accounts, account);
  const invitee = await someoneElse(browser);
  await withAuthenticator(invitee);
  const email = `${testInfo.testId}-sam@example.org`;
  await confirmNewAddress(invitee, link, email);
  await expect(
    invitee.getByText(`Your e-mail address ${email} is confirmed. Create your account to join.`),
  ).toBeVisible();
  // The profile's name to start with, which is theirs to change (ADR-0010 §1, clarification).
  await expect(invitee.getByLabel('Your name')).toHaveValue('Kim');
  await expect(invitee.getByLabel('Your name')).toHaveAttribute('autocomplete', 'name');
  // The instance's terms, as the founding head accepts them, in a new tab so the form stays
  // (ADR-0010 §1, clarification).
  const terms = invitee.getByRole('link', { name: 'Read the terms (opens in a new tab)' });
  await expect(terms).toHaveAttribute('href', termsUrl);
  await expect(terms).toHaveAttribute('target', '_blank');
  // The instance's privacy policy (ADR-0012 §9), in a new tab so the form stays.
  const privacy = invitee.getByRole('link', {
    name: 'Read the privacy policy (opens in a new tab)',
  });
  await expect(privacy).toHaveAttribute('href', privacyUrl);
  await expect(privacy).toHaveAttribute('target', '_blank');
  await expectAccessible(invitee, 'creating an account');
  await invitee.getByLabel('Your name').fill('Sam');
  await invitee.getByRole('checkbox', { name: 'I accept the terms' }).check();
  await invitee.getByRole('button', { name: 'Create my account with a passkey and join' }).click();
  await expect(invitee.getByRole('list', { name: 'Your recovery codes' })).toBeVisible();
  await expectAccessible(invitee, 'recovery codes');
  // Loading the page again would lead on without them, to the household.
  const again = await invitee.context().newPage();
  await again.goto('/invitation');
  await expect(again).toHaveURL(`/households/${id}`);
  await again.close();
  await passRecoveryCodes(invitee);
  // How the app works comes first (ADR-0007 §5).
  await expect(invitee).toHaveURL('/how-it-works');
  await invitee.getByRole('link', { name: 'To your household' }).first().click();
  await expect(invitee).toHaveURL(`/households/${id}`);
  await expect(membersOf(invitee)).toHaveText([/Robin\s*Head/, /Kim \(you\)\s*Adult/]);
  await expectAccessible(invitee, 'joined');

  await page.goto(`/households/${id}`);
  await expect(membersOf(page).nth(1)).toContainText(email);
  await invitee.context().close();
});

test('a child from the consent age joins with an account of their own, and their parent doesn’t', async ({
  page,
  browser,
  context,
  accounts,
  account,
  baseURL,
}, testInfo) => {
  const withChildren = { 'children-accounts': true };
  await forceFlags(context, baseURL, withChildren);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  const birthDate = Temporal.Now.plainDateISO().subtract({ years: 16, days: 1 }).toString();
  await addChild(page, 'Mia', birthDate);
  await expect(membersOf(page)).toHaveCount(2);
  // The profile says how the child gets in (ADR-0010 §5, §9).
  await openMember(page, 'Mia');
  await expect(page.getByText('Invite Mia: with that link')).toBeVisible();
  await page.getByRole('button', { name: 'Invite Mia' }).click();
  const link = await page.getByLabel('Invitation link for Mia', { exact: true }).inputValue();

  // Trying it on the parent's own phone changes nothing. They are a member there already, so
  // another adult does.
  const other = { email: `${testInfo.testId}-other@example.org`, password };
  await accounts.add(other);
  const theirs = await someoneElse(browser);
  await forceFlags(theirs.context(), baseURL, withChildren);
  await signIn(theirs, other, '/');
  await theirs.goto(link);
  await theirs.getByRole('button', { name: 'Join the household' }).click();
  const summary = theirs.getByRole('region', { name: 'Joining didn’t work' });
  await expect(summary).toContainText('Open the link on Mia’s own device.');
  await expectAccessible(theirs, 'an adult, for a child');
  await theirs.context().close();

  await forgetMail(account.email);
  const invitee = await someoneElse(browser);
  await forceFlags(invitee.context(), baseURL, withChildren);
  await withAuthenticator(invitee);
  const email = `${testInfo.testId}-mia@example.org`;
  await confirmNewAddress(invitee, link, email);
  await invitee.getByRole('checkbox', { name: 'I accept the terms' }).check();
  await invitee.getByRole('button', { name: 'Create my account with a passkey and join' }).click();
  await passRecoveryCodes(invitee);
  // How the app works comes first, in a child's words, with nothing about a guardian: the account
  // is their own (ADR-0007 §5).
  await expect(invitee).toHaveURL('/how-it-works');
  await expect(invitee.getByText('Your parent or guardian looks after your account.')).toHaveCount(
    0,
  );
  await expectAccessible(invitee, 'how it works, for a child');
  await invitee.getByRole('link', { name: 'To your household' }).first().click();
  await expect(invitee).toHaveURL(`/households/${id}`);
  await expect(membersOf(invitee)).toHaveText([/Robin\s*Head/, /Mia \(you\)\s*Child/]);
  const notice = await mailTo(account.email, 'Your child now runs their own Householdr account');
  expect(notice).not.toContain(email);
  await invitee.context().close();
});

test('someone new starts with the household’s language, and reads the app in it (ADR-0016 §2)', async ({
  page,
  browser,
  accounts,
  account,
  baseURL,
  context,
}, testInfo) => {
  const inDutch = { 'choose-language': true };
  await forceFlags(context, baseURL, inDutch);
  const { id, link } = await inviteKim(page, accounts, account);
  await page.goto(`/households/${id}/settings`);
  await page.getByLabel('Household language').selectOption({ label: 'Nederlands' });
  await page.getByRole('button', { name: 'Save the settings' }).click();
  await expect(page.getByRole('status')).toHaveText('The settings are saved.');
  // The head keeps reading in their own language.
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  const invitee = await someoneElse(browser);
  await forceFlags(invitee.context(), baseURL, inDutch);
  await withAuthenticator(invitee);
  await confirmNewAddress(invitee, link, `${testInfo.testId}-sam@example.org`);
  // Their browser is in English, so the page is until they have an account.
  await expect(invitee.locator('html')).toHaveAttribute('lang', 'en');
  await expect(invitee.getByLabel('Your language')).toHaveValue('nl');
  await invitee.getByRole('checkbox', { name: 'I accept the terms' }).check();
  await invitee.getByRole('button', { name: 'Create my account with a passkey and join' }).click();
  await passRecoveryCodes(invitee);
  // How the app works comes first (ADR-0007 §5), in it already.
  await expect(invitee).toHaveURL('/how-it-works');
  await expect(invitee.locator('html')).toHaveAttribute('lang', 'nl');
  await invitee.getByRole('link', { name: 'Naar je huishouden' }).first().click();
  await expect(invitee).toHaveURL(`/households/${id}`);
  await expect(invitee.locator('html')).toHaveAttribute('lang', 'nl');
  await expect(invitee.getByRole('list', { name: 'Leden' })).toBeVisible();
  await expectAccessible(invitee, 'the household in Dutch');
  await invitee.context().close();
});

test('someone new who chose a language on the page starts with that one (ADR-0016 §2)', async ({
  page,
  browser,
  accounts,
  account,
  baseURL,
  context,
}, testInfo) => {
  const withLanguages = { 'choose-language': true };
  await forceFlags(context, baseURL, withLanguages);
  const { id, link } = await inviteKim(page, accounts, account);
  const invitee = await someoneElse(browser);
  await forceFlags(invitee.context(), baseURL, withLanguages);
  await withAuthenticator(invitee);
  await confirmNewAddress(invitee, link, `${testInfo.testId}-sam@example.org`);
  // The household's, as nothing was chosen yet.
  await expect(invitee.getByLabel('Your language')).toHaveValue('en');
  await (await openBarMenu(invitee)).getByRole('button', { name: 'Nederlands' }).click();
  await expect(invitee.locator('html')).toHaveAttribute('lang', 'nl');
  await expect(invitee.getByLabel('Je taal')).toHaveValue('nl');
  // And so is all that follows signing up, though the household's own language is English.
  await invitee.getByRole('checkbox').check();
  await invitee.getByRole('button', { name: /passkey/ }).click();
  await expect(invitee.getByRole('link', { name: 'Verdergaan' })).toBeVisible();
  await invitee.getByRole('link', { name: 'Verdergaan' }).click();
  // How the app works comes first (ADR-0007 §5).
  await expect(invitee).toHaveURL('/how-it-works');
  await expect(invitee.locator('html')).toHaveAttribute('lang', 'nl');
  await invitee.getByRole('link', { name: 'Naar je huishouden' }).first().click();
  await expect(invitee).toHaveURL(`/households/${id}`);
  await expect(invitee.locator('html')).toHaveAttribute('lang', 'nl');
  await invitee.context().close();
});

test('a new link stays while the language was changed in another tab', async ({
  page,
  accounts,
  account,
  baseURL,
  context,
}) => {
  await forceFlags(context, baseURL, { 'choose-language': true });
  const first = await inviteKim(page, accounts, account);
  const other = await context.newPage();
  await other.goto('/account/language');
  await other.getByLabel('Your language').selectOption({ label: 'Nederlands' });
  await other.getByRole('button', { name: 'Save your language and country' }).click();
  await expect(other.locator('html')).toHaveAttribute('lang', 'nl');
  // It shows only this once, so the page doesn't load itself anew.
  await page.getByRole('button', { name: 'Make a new link for Kim' }).click();
  const link = page.getByLabel('Invitation link for Kim', { exact: true });
  await expect(link).not.toHaveValue(first.link);
  await expect(link).toBeFocused();
  // The next page is in the new language.
  await page.getByRole('banner').getByRole('link').first().click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
});

test('says what a new account needs before a passkey is made', async ({
  page,
  browser,
  accounts,
  account,
}, testInfo) => {
  const { link } = await inviteKim(page, accounts, account);
  const invitee = await someoneElse(browser);
  const authenticator = await withAuthenticator(invitee);
  await confirmNewAddress(invitee, link, `${testInfo.testId}-sam@example.org`);
  // The browser's own checks come first (UI-2); the server's are what a browser without them sees.
  await invitee.locator('form').evaluate((form: HTMLFormElement) => {
    form.noValidate = true;
  });
  await invitee.getByLabel('Your name').fill(' ');
  await invitee.getByRole('button', { name: 'Create my account with a passkey and join' }).click();
  const summary = invitee.getByRole('region', { name: 'Joining didn’t work' });
  await expect(summary).toBeFocused();
  await expect(summary.getByRole('link')).toHaveText([
    'Enter your name, up to 100 characters.',
    'Accept the terms to create an account.',
  ]);
  await expect(invitee.getByLabel('Your name')).toHaveAttribute('aria-invalid', 'true');
  const terms = invitee.getByRole('checkbox', { name: 'I accept the terms' });
  await expect(terms).toHaveAttribute('aria-invalid', 'true');
  await expect(terms).toHaveAccessibleDescription('Accept the terms to create an account.');
  await expectAccessible(invitee, 'fields refused');
  expect(await authenticator.passkeys()).toEqual([]);
  await invitee.context().close();
});

/** Checks that nothing scrolls sideways at 320 px, also with text at 200% (UI-16). */
async function expectFits(page: Page) {
  const before = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 800 });
  for (const size of ['200%', '100%']) {
    const [scroll, client] = await page.evaluate((fontSize) => {
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      return [root.scrollWidth, root.clientWidth];
    }, size);
    expect(scroll, `text at ${size}`).toBe(client);
  }
  if (before) await page.setViewportSize(before);
}

/** Opens Kim's link in another browser, with a new address confirmed there. */
async function newAtKims(
  browser: Browser,
  link: string,
  { javaScriptEnabled = true, passkeys = true } = {},
) {
  const invitee = await someoneElse(browser, javaScriptEnabled);
  if (!passkeys) {
    await invitee.addInitScript(() => {
      Object.defineProperty(window, 'PublicKeyCredential', { value: undefined });
    });
  }
  const email = `${test.info().testId}-sam@example.org`;
  await confirmNewAddress(invitee, link, email);
  return { invitee, email };
}
const joinWithPassword = 'Create my account with a password and join';

test('someone new can use a password instead, and signs in with it (ADR-0010 §1)', async ({
  page,
  browser,
  accounts,
  account,
}) => {
  const { id, link } = await inviteKim(page, accounts, account);
  const { invitee, email } = await newAtKims(browser, link);
  // The passkey comes first; the password is one press away, and the way back too (UI-7).
  await expect(invitee.getByLabel('Choose a password')).toHaveCount(0);
  await invitee.getByRole('button', { name: 'Use a password instead' }).press('Enter');
  const field = invitee.getByLabel('Choose a password');
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('autocomplete', 'new-password');
  await invitee.getByRole('button', { name: 'Use a passkey instead' }).press('Enter');
  await expect(invitee.getByRole('button', { name: 'Use a password instead' })).toBeFocused();
  await invitee.keyboard.press('Enter');
  await expectAccessible(invitee, 'a password instead');
  await expectFits(invitee);

  // Refused, it says why, and everything typed is still there.
  await invitee.getByLabel('Your name').fill('Sam');
  await invitee.getByRole('checkbox', { name: 'I accept the terms' }).check();
  await field.fill('password1234');
  await invitee.getByRole('button', { name: joinWithPassword }).click();
  const summary = invitee.getByRole('region', { name: 'Joining didn’t work' });
  await expect(summary).toBeFocused();
  await expect(summary.getByRole('link')).toHaveCount(1);
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(invitee.getByLabel('Your name')).toHaveValue('Sam');
  await expectAccessible(invitee, 'password refused');
  await expectFits(invitee);

  await field.fill(password);
  await invitee.getByRole('button', { name: joinWithPassword }).click();
  await expect(
    invitee.getByRole('list', { name: 'Your recovery codes' }).getByRole('listitem'),
  ).toHaveCount(10);
  await goToNewHousehold(invitee);
  await expect(invitee).toHaveURL(`/households/${id}`);
  await expect(membersOf(invitee)).toHaveText([/Robin\s*Head/, /Kim \(you\)\s*Adult/]);
  await invitee.context().close();

  const later = await someoneElse(browser);
  await signIn(later, { email, password }, `/households/${id}`);
  await later.context().close();
});

test('a browser that can’t make a passkey starts with the password', async ({
  page,
  browser,
  accounts,
  account,
}) => {
  const { id, link } = await inviteKim(page, accounts, account);
  const { invitee } = await newAtKims(browser, link, { passkeys: false });
  await expect(
    invitee.getByText('This browser can’t make a passkey. Choose a password instead.'),
  ).toBeVisible();
  await expect(invitee.getByRole('button', { name: 'Use a passkey instead' })).toHaveCount(0);
  await invitee.getByRole('checkbox', { name: 'I accept the terms' }).check();
  await invitee.getByLabel('Choose a password').fill(password);
  await invitee.getByRole('button', { name: joinWithPassword }).click();
  await goToNewHousehold(invitee);
  await expect(invitee).toHaveURL(`/households/${id}`);
  await invitee.context().close();
});

test('without JavaScript a password is the way in, and works (CODE-13)', async ({
  page,
  browser,
  accounts,
  account,
}) => {
  const { id, link } = await inviteKim(page, accounts, account);
  const { invitee } = await newAtKims(browser, link, { javaScriptEnabled: false });
  // Playwright's text locators skip what is inside <noscript> (TEST-3 exception).
  const why = invitee.locator('noscript p', { hasText: 'This browser has JavaScript turned off' });
  await expect(why).toBeVisible();
  await expect(invitee.getByRole('button', { name: /passkey/ })).toHaveCount(0);
  await expect(invitee.getByRole('button', { name: 'Use a password instead' })).toHaveCount(0);
  await invitee.getByLabel('Your name').fill('Sam');
  await invitee.getByRole('checkbox', { name: 'I accept the terms' }).check();
  await invitee.getByLabel('Choose a password').fill('password1234');
  await invitee.getByRole('button', { name: joinWithPassword }).click();
  // What was entered is still there, except the password.
  await expect(invitee.getByRole('region', { name: 'Joining didn’t work' })).toBeVisible();
  await expect(invitee.getByLabel('Your name')).toHaveValue('Sam');
  await expect(invitee.getByRole('checkbox', { name: 'I accept the terms' })).toBeChecked();
  await expect(invitee.getByLabel('Choose a password')).toHaveValue('');
  await expect(why).toBeVisible();

  await invitee.getByLabel('Choose a password').fill(password);
  await invitee.getByRole('button', { name: joinWithPassword }).click();
  await goToNewHousehold(invitee);
  await expect(invitee).toHaveURL(`/households/${id}`);
  await invitee.context().close();
});

test('the password fits in Dutch too', async ({ page, browser, accounts, account, baseURL }) => {
  const { link } = await inviteKim(page, accounts, account);
  const { invitee } = await newAtKims(browser, link);
  const inDutch = { 'choose-language': true };
  await forceFlags(invitee.context(), baseURL, inDutch);
  await invitee.goto('/sign-in');
  await (await openBarMenu(invitee)).getByRole('button', { name: 'Nederlands' }).click();
  await expect(invitee.locator('html')).toHaveAttribute('lang', 'nl');
  await invitee.goto('/invitation');
  await invitee.getByRole('button', { name: 'Liever een wachtwoord gebruiken' }).click();
  await expect(invitee.getByLabel('Kies een wachtwoord')).toBeFocused();
  await expectAccessible(invitee, 'a password instead, in Dutch');
  await expectFits(invitee);
  await invitee.context().close();
});

test('shares the link through the device’s share sheet where it has one', async ({
  page,
  accounts,
  account,
}) => {
  // A share sheet that keeps what it was given, as a phone's would pass it on.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', {
      value: (data: ShareData) => {
        Object.assign(window, { shared: data });
        return Promise.resolve();
      },
    });
  });
  const { link } = await inviteKim(page, accounts, account);
  await page.getByRole('button', { name: 'Share the link' }).click();
  const shared = await page.evaluate(() => (window as unknown as { shared: ShareData }).shared);
  expect(shared).toEqual({
    title: 'Join Ash Lane on Householdr',
    text: 'Here’s your invitation to join Ash Lane on Householdr, where we share the chores fairly.',
    url: link,
  });
});

test('offers no share button where the browser has no share sheet', async ({
  page,
  accounts,
  account,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value: undefined });
  });
  await inviteKim(page, accounts, account);
  await expect(page.getByRole('button', { name: 'Copy the link' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Share the link' })).toHaveCount(0);
});
