import type { BrowserContext, Page } from '@playwright/test';
import {
  expect,
  expectAccessible,
  forceFlags,
  openBarMenu,
  signIn,
  test,
  withAuthenticator,
} from './fixtures';
import { create, fillIn, openSignUpLink } from './sign-up';

// Reading the app in Dutch (ADR-0016 §1, §2): the account's language, and before signing in the one
// chosen on this browser, or else the browser's own.

const flags = {
  'sign-in': true,
  onboarding: true,
  'two-factor': true,
  'choose-language': true,
};

// The household's country comes from the browser's time zone.
test.use({ timezoneId: 'Europe/Brussels' });

/** The cookies about a language, whoever set them: there is none until someone chooses one. */
const languageCookies = async (context: BrowserContext) =>
  (await context.cookies()).filter(({ name }) => /language|locale/i.test(name));

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

/** What opens the choice of a language, or whoever is signed in's own menu, in the bar at the top. */
const barMenu = (page: Page) => page.getByRole('banner').locator('summary');

test('offers no other language while the codes of a new account show', async ({
  page,
  context,
  baseURL,
}) => {
  await forceFlags(context, baseURL, { ...flags, passkeys: true });
  await withAuthenticator(page);
  await openSignUpLink(page);
  await expect(barMenu(page)).toBeVisible();
  await fillIn(page);
  await create(page).click();
  // They show only this once (ADR-0030 §1), and another language would load the page anew.
  await expect(page.getByRole('list', { name: 'Your recovery codes' })).toBeVisible();
  await expect(barMenu(page)).toBeHidden();
});

for (const javaScriptEnabled of [true, false]) {
  test.describe(javaScriptEnabled ? 'with JavaScript' : 'without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled });

    test('a member chooses Dutch and a country, and keeps it after signing out', async ({
      page,
      accounts,
      account,
    }) => {
      const id = await accounts.addHousehold(account.email, 'Ash Lane');
      await signIn(page, account, `/households/${id}`);
      await page.goto('/account');
      await page.getByRole('link', { name: 'Language and country English, Belgium' }).click();
      await expect(page).toHaveURL('/account/language');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(page.getByLabel('Country')).toHaveValue('BE');
      if (javaScriptEnabled) await expectAccessible(page, 'choosing a language');
      const language = page.getByLabel('Your language');
      await expect(language).toHaveAccessibleDescription(
        'We remember this in a cookie for 1 year.',
      );
      await language.selectOption({ label: 'Nederlands' });
      await page.getByLabel('Country').selectOption({ label: 'Netherlands' });
      await page.getByRole('button', { name: 'Save your language and country' }).click();

      await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Taal en land');
      await expect(page.getByRole('status')).toHaveText('Je taal en land zijn bewaard.');
      await expect(page.getByLabel('Land', { exact: true })).toHaveValue('NL');
      if (javaScriptEnabled) await expectAccessible(page, 'the page in Dutch');
      // What the page's own scripts write is in Dutch too.
      await page.getByRole('link', { name: 'Je account' }).click();
      await expect(
        page.getByRole('link', { name: 'Taal en land Nederlands, Nederland' }),
      ).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', 'nl');

      await (await openBarMenu(page)).getByRole('button', { name: 'Uitloggen' }).click();
      await expect(page).toHaveURL('/sign-in');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Inloggen bij Householdr');
    });

    test('chooses a language on the sign-in page, until the account says otherwise', async ({
      page,
      context,
      accounts,
      account,
    }) => {
      await accounts.addHousehold(account.email, 'Ash Lane');
      await page.goto('/sign-in?next=/account');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      if (javaScriptEnabled) await expectAccessible(page, 'the sign-in page');
      await openBarMenu(page);
      if (javaScriptEnabled) await expectAccessible(page, 'the languages');
      await expect(page.getByText('We remember this in a cookie for 1 year.')).toBeVisible();
      expect(await languageCookies(context)).toEqual([]);
      await page.getByRole('button', { name: 'Nederlands' }).click();
      await expect(page).toHaveURL('/sign-in?next=/account');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Inloggen bij Householdr');
      await openBarMenu(page);
      await expect(page.getByRole('button', { name: 'Nederlands' })).toHaveAttribute(
        'aria-current',
        'true',
      );
      await expect(page.getByText('We onthouden dit 1 jaar in een cookie.')).toBeVisible();
      // Only the language, for a year (ADR-0012 §1).
      const kept = await languageCookies(context);
      expect(kept).toMatchObject([{ name: '__Host-householdr.language', value: 'nl' }]);
      expect(((kept[0]?.expires ?? 0) - Date.now() / 1000) / (24 * 60 * 60)).toBeCloseTo(365, 1);

      await page.getByLabel('E-mailadres').fill(account.email);
      await page.getByRole('button', { name: 'Verdergaan' }).click();
      await page.getByLabel('Wachtwoord').fill(account.password);
      await page.getByRole('button', { name: 'Inloggen', exact: true }).click();
      // The account is in English: so is every page once signed in.
      await expect(page).toHaveURL('/account');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your account');
    });

    test('offers no other language while the codes of a recovery show', async ({
      page,
      context,
      baseURL,
      accounts,
      account,
    }) => {
      await forceFlags(context, baseURL, { ...flags, 'password-reset': true });
      const code = await accounts.leaveOneRecoveryCode(account.email);
      await page.goto('/recovery-code');
      await page.getByLabel('E-mail address').fill(account.email);
      await page.getByLabel('Recovery code').fill(code);
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page).toHaveURL('/reset-password');
      await expect(barMenu(page)).toBeVisible();
      await page.getByLabel('New password').fill(`a new password for ${account.email}`);
      await page.getByRole('button', { name: 'Save the new password' }).click();
      await expect(page.getByRole('list', { name: 'Your recovery codes' })).toBeVisible();
      await expect(barMenu(page)).toBeHidden();
    });

    test('comes back to the page it was chosen on', async ({ page }) => {
      await page.goto('/sign-in/device');
      await (await openBarMenu(page)).getByRole('button', { name: 'Nederlands' }).click();
      await expect(page).toHaveURL('/sign-in/device');
      await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
    });

    test('starts a household in the language of the account, not the browser’s', async ({
      page,
      accounts,
      account,
    }) => {
      await accounts.addSecondFactor(account.email);
      await signIn(page, account, '/');
      await page.goto('/households/new');
      await expect(page.getByLabel('Household language')).toHaveValue('en');
      await page.goto('/account/language');
      await page.getByLabel('Your language').selectOption({ label: 'Nederlands' });
      await page.getByRole('button', { name: 'Save your language and country' }).click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
      await page.goto('/households/new');
      await expect(page.getByLabel('Taal van het huishouden')).toHaveValue('nl');
      // With JavaScript, the browser's time zone gives the country, and its language isn't taken.
      if (javaScriptEnabled)
        await expect(page.getByLabel('Land', { exact: true })).toHaveValue('BE');
      await expect(page.getByLabel('Taal van het huishouden')).toHaveValue('nl');
    });
  });
}

test('keeps the address and the step when another language is chosen while signing in', async ({
  page,
  context,
  accounts,
  account,
}) => {
  await accounts.addHousehold(account.email, 'Ash Lane');
  await page.goto('/sign-in?next=/account');
  await page.getByLabel('E-mail address').fill(account.email);
  await (await openBarMenu(page)).getByRole('button', { name: 'Nederlands' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  await expect(page.getByLabel('E-mailadres')).toHaveValue(account.email);
  await page.getByRole('button', { name: 'Verdergaan' }).click();
  await page.getByLabel('Wachtwoord').fill(account.password);

  await (await openBarMenu(page)).getByRole('button', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByLabel('E-mail address')).toHaveValue(account.email);
  // The password never comes along, nor does any of it stay on the device or in an address.
  await expect(page.getByLabel('Password')).toHaveValue('');
  await expect(page).toHaveURL('/sign-in?next=/account');
  const kept = () =>
    page.evaluate(() =>
      JSON.stringify([Object.entries(sessionStorage), Object.entries(localStorage)]),
    );
  expect(await kept()).not.toContain(account.email);
  expect(JSON.stringify(await context.cookies())).not.toContain(account.email);
  await expectAccessible(page, 'the password in another language');

  // The step before is still there, with the address, and so is the next.
  await page.getByRole('button', { name: 'Change the e-mail address' }).click();
  await expect(page.getByLabel('E-mail address')).toHaveValue(account.email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL('/account');
});

test('keeps the address on any page that asks for one, but not a recovery code', async ({
  page,
  context,
  baseURL,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'password-reset': true });
  await page.goto('/recovery-code');
  await page.getByLabel('E-mail address').fill('sam@example.org');
  await page.getByLabel('Recovery code').fill('not-a-real-code');
  await (await openBarMenu(page)).getByRole('button', { name: 'Nederlands' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  await expect(page.locator('#email')).toHaveValue('sam@example.org');
  await expect(page.locator('#code')).toHaveValue('');
  // Only that once: not on the page as it is opened again.
  await page.reload();
  await expect(page.locator('#email')).toHaveValue('');
});

test('keeps what a new household’s form had, in the chosen language', async ({
  page,
  context,
  baseURL,
}) => {
  await forceFlags(context, baseURL, { ...flags, passkeys: true });
  await withAuthenticator(page);
  await openSignUpLink(page);
  await fillIn(page);
  await page.getByLabel('Country').selectOption({ label: 'Spain' });
  await page.getByLabel('Time zone').selectOption('Atlantic/Canary');
  await (await openBarMenu(page)).getByRole('button', { name: 'Nederlands' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  await expect(page.getByLabel('Naam van het huishouden')).toHaveValue('Ash Lane');
  await expect(page.getByLabel('Land', { exact: true })).toHaveValue('ES');
  await expect(page.getByLabel('Tijdzone')).toHaveValue('Atlantic/Canary');
  await expect(page.getByLabel('Taal van het huishouden')).toHaveValue('nl');
  await expect(page.getByLabel('Je taal', { exact: true })).toHaveValue('nl');
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(2);
});

test('an open plan comes in the language chosen in another tab, once it loads again', async ({
  page,
  context,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Plan');

  const other = await context.newPage();
  await other.goto('/account/language');
  await other.getByLabel('Your language').selectOption({ label: 'Nederlands' });
  await other.getByRole('button', { name: 'Save your language and country' }).click();
  await expect(other.locator('html')).toHaveAttribute('lang', 'nl');

  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page
    .getByRole('checkbox', { name: /^Done: Dishes, / })
    .first()
    .click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Planning');
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(1);
});

test.describe('a browser in Dutch', () => {
  test.use({ locale: 'nl-BE' });

  test('gets the sign-in page in Dutch, and in English while the flag is off', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.goto('/sign-in');
    await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
    await forceFlags(context, baseURL, { ...flags, 'choose-language': false });
    await page.goto('/sign-in');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('banner').locator('summary')).toHaveCount(0);
  });
});
