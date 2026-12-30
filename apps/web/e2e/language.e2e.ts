import type { BrowserContext, Page } from '@playwright/test';
import {
  addOn,
  expect,
  expectAccessible,
  forceFlags,
  openBarMenu,
  signIn,
  test,
  withAuthenticator,
} from './fixtures';
import { forgetMail, signUpLink } from './mail';
import { create, fillIn, openSignUpLink } from './sign-up';

// Reading the app in Dutch (ADR-0016 §1, §2): the account's language, and before signing in the one
// chosen on this browser, or else the browser's own.

const flags = { 'choose-language': true };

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

test('offers no other language while the codes of a new account show', async ({ page }) => {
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

    test('chooses a language on the sign-up page, and keeps the way back', async ({ page }) => {
      await page.goto('/sign-up?next=invitation');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      if (javaScriptEnabled) await expectAccessible(page, 'the sign-up page');
      await openBarMenu(page);
      await expect(page.getByText('We remember this in a cookie for 1 year.')).toBeVisible();
      await page.getByRole('button', { name: 'Nederlands' }).click();
      await expect(page).toHaveURL('/sign-up?next=invitation');
      await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
      await openBarMenu(page);
      await expect(page.getByRole('button', { name: 'Nederlands' })).toHaveAttribute(
        'aria-current',
        'true',
      );
      // Every page before signing in is in it.
      await page.goto('/sign-in');
      await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
    });

    test('offers no other language while the codes of a recovery show', async ({
      page,
      accounts,
      account,
    }) => {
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
  await expect(page.getByRole('main')).toContainText(/1 van \d gedaan/);
});

test('an open plan stays as it is while the browser translates it', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  // As a browser's own translation does. Only a page that didn't load anew keeps it.
  await page.evaluate(() => {
    document.documentElement.lang = 'fr';
  });
  const done = page.getByRole('checkbox', { checked: true });
  await page
    .getByRole('checkbox', { name: /^Done: Dishes, / })
    .first()
    .click();
  await expect(done).toHaveCount(1);
  // By the second answer, a page that loaded anew at the first is there.
  await done.click();
  await expect(done).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
});

test('a form says in which language its page was written, whatever the browser translates it to', async ({
  page,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await page.evaluate(() => {
    document.documentElement.lang = 'nl';
  });
  await addOn(page, 'A child');
  await expect(page.getByLabel('Birth date')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  await expect(page.locator('input[name="shown-in"]')).toHaveValue('en');
});

test('a browser in French gets French only while its own flag is on', async ({
  browser,
  baseURL,
}) => {
  for (const [french, language] of [
    [true, 'fr'],
    [false, 'en'],
  ] as const) {
    const context = await browser.newContext({ locale: 'fr-BE', baseURL });
    await forceFlags(context, baseURL, { ...flags, french });
    const page = await context.newPage();
    await page.goto('/sign-in');
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await openBarMenu(page);
    await expect(page.getByRole('button', { name: 'Français' })).toHaveCount(french ? 1 : 0);
    await context.close();
  }
});

for (const [locale, language, own, ...others] of [
  ['nl-BE', 'nl', 'E-mailadres', 'E-mail address', 'Adresse e-mail'],
  ['en-GB', 'en', 'E-mail address', 'E-mailadres', 'Adresse e-mail'],
  ['fr-BE', 'fr', 'Adresse e-mail', 'E-mail address', 'E-mailadres'],
] as const) {
  test.describe(`the scripts of a browser in ${language}`, () => {
    test.use({ locale });

    test('are those of its language alone, also on the next page (ADR-0054)', async ({
      page,
      context,
      baseURL,
    }) => {
      await forceFlags(context, baseURL, { ...flags, french: true });
      const scripts = new Map<string, Promise<string>>();
      page.on('response', (response) => {
        const { pathname } = new URL(response.url());
        // The service worker has no texts.
        if (pathname.endsWith('.js') && pathname !== '/service-worker.js') {
          scripts.set(pathname, response.text());
        }
      });
      await page.goto('/sign-in');
      const first = scripts.size;
      await page.getByRole('main').locator('a[href^="/sign-in/device"]').click();
      await expect(page).toHaveURL(/\/sign-in\/device/);
      expect(scripts.size).toBeGreaterThan(first);
      expect(
        [...scripts.keys()].filter((at) => !at.startsWith(`/_app/immutable/${language}/`)),
      ).toEqual([]);
      const texts = (await Promise.all(scripts.values())).join('\n');
      expect(texts).toContain(own);
      for (const other of others) expect(texts).not.toContain(other);
    });
  });
}

test.describe('a browser in Dutch', () => {
  // The household's country comes from the browser's time zone.
  test.use({ locale: 'nl-BE', timezoneId: 'Europe/Brussels' });

  test('gets the sign-in page in Dutch, and in English while the flag is off', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.goto('/sign-in');
    await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
    await forceFlags(context, baseURL, { 'choose-language': false });
    await page.goto('/sign-in');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('banner').locator('summary')).toHaveCount(0);
    await page.goto('/sign-up');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('banner').locator('summary')).toHaveCount(0);
  });

  test('signs up in Dutch, for a household and an account in Dutch', async ({ page }, testInfo) => {
    const email = `${testInfo.testId}-head@example.org`;
    await forgetMail(email);
    await withAuthenticator(page);
    await page.goto('/sign-up');
    await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
    await page.getByLabel('E-mailadres').fill(email);
    await page.getByRole('button', { name: 'De link sturen' }).click();
    await expect(page.getByRole('status')).toContainText(email);
    await page.goto(await signUpLink(email));
    await expect(page).toHaveURL('/sign-up/household');
    await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
    await expect(page.getByLabel('Taal van het huishouden')).toHaveValue('nl');
    await expect(page.getByLabel('Je taal')).toHaveValue('nl');
    await expectAccessible(page, 'setting up a household in Dutch');
    await page.getByLabel('Naam van het huishouden').fill('Essenlaan');
    await page.getByLabel('Je naam').fill('Robin');
    await page.getByRole('checkbox', { name: 'Ik ben 18 jaar of ouder' }).check();
    await page.getByRole('checkbox', { name: 'Ik ga akkoord met de voorwaarden' }).check();
    await page.getByRole('button', { name: 'Het huishouden aanmaken met een passkey' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Je herstelcodes');
    // The account has the language, so it is there on every device.
    await page.goto('/account/language');
    await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
    await expect(page.getByLabel('Je taal', { exact: true })).toHaveValue('nl');
  });
});

test('starts a household in the language chosen on the sign-up page, not the browser’s', async ({
  page,
}, testInfo) => {
  const email = `${testInfo.testId}-chose@example.org`;
  await forgetMail(email);
  await page.goto('/sign-up');
  await openBarMenu(page);
  await page.getByRole('button', { name: 'Nederlands' }).click();
  await page.getByLabel('E-mailadres').fill(email);
  await page.getByRole('button', { name: 'De link sturen' }).click();
  await expect(page.getByRole('status')).toContainText(email);
  await page.goto(await signUpLink(email));
  await expect(page).toHaveURL('/sign-up/household');
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  // The browser's time zone gives the country, and its language isn't taken.
  await expect(page.getByLabel('Land', { exact: true })).toHaveValue('BE');
  await expect(page.getByLabel('Taal van het huishouden')).toHaveValue('nl');
  await expect(page.getByLabel('Je taal')).toHaveValue('nl');
});
