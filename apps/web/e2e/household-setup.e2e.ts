import { text } from 'node:stream/consumers';
import { expect, expectAccessible, forceFlags, test, withAuthenticator } from './fixtures';
import { privacyUrl, termsUrl, withoutTwoFactorUrl } from './global-setup';
import { subjectsTo } from './mail';
import { totpCode } from '@householdr/auth/testing';
import type { Page } from '@playwright/test';
import { create, fillIn, goToNewHousehold, household, openSignUpLink } from './sign-up';

// The first step of setting up a household: its settings, the head's name and language, and the
// account secured with a passkey, all created at once (ADR-0007 §2; ADR-0010 §1, §3,
// clarifications).

/** The page on the server that offers no two-factor. The sign-up link's cookie is there too: cookies are the host's, whatever the port. */
const withoutTwoFactor = new URL('/sign-up/household', withoutTwoFactorUrl).href;

test.describe('with JavaScript and passkeys', () => {
  // A browser in Brussels: its time zone is all the page uses to fill in the country.
  test.use({ timezoneId: 'Europe/Brussels' });

  test('creates the household and signs in with its new passkey', async ({ page }) => {
    await withAuthenticator(page);
    const { email, link } = await openSignUpLink(page);
    await expect(page).toHaveTitle('Set up your household · Householdr');
    // Filled in from the browser, for the head to confirm (ADR-0007 §2).
    await expect(page.getByLabel('Country')).toHaveValue('BE');
    await expect(page.getByLabel('Country').locator('option:checked')).toHaveText('Belgium');
    await expect(page.getByLabel('Time zone')).toHaveValue('Europe/Brussels');
    await expect(page.getByLabel('Time zone').locator('option:checked')).toHaveText(
      'Brussels (Central European Time)',
    );
    await expect(page.getByLabel('Household language')).toHaveValue('en');
    await expect(page.getByLabel('Your language')).toHaveValue('en');
    await expect(page.getByLabel('Weeks start on').locator('option:checked')).toHaveText('Monday');
    await expect(page.getByLabel('Household language')).toHaveAccessibleDescription(
      'Whoever you invite starts with this language, and can choose their own.',
    );
    // What browsers fill in for a name (UI-14), and nothing for the household's.
    await expect(page.getByLabel('Your name')).toHaveAttribute('autocomplete', 'name');
    await expect(page.getByLabel('Household name')).toHaveAttribute('autocomplete', 'off');
    // The instance's terms, in a new tab so the form stays (ADR-0007 §2, clarification).
    const terms = page.getByRole('link', { name: 'Read the terms (opens in a new tab)' });
    await expect(terms).toHaveAttribute('href', termsUrl);
    await expect(terms).toHaveAttribute('target', '_blank');
    // The instance's privacy policy (ADR-0012 §9), in a new tab so the form stays.
    const privacy = page.getByRole('link', {
      name: 'Read the privacy policy (opens in a new tab)',
    });
    await expect(privacy).toHaveAttribute('href', privacyUrl);
    await expect(privacy).toHaveAttribute('target', '_blank');
    await expectAccessible(page, 'step 1');

    await fillIn(page);
    await create(page).click();
    // Its ten recovery codes, to copy, download or print, or to pass (ADR-0030 §1).
    await expect(page.getByRole('heading', { name: 'Your recovery codes' })).toBeFocused();
    const codes = page.getByRole('list', { name: 'Your recovery codes' }).getByRole('listitem');
    await expect(codes).toHaveCount(10);
    await expect(page.getByRole('button', { name: 'Copy the codes' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Print the codes' })).toBeVisible();
    const downloading = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download the codes' }).click();
    const file = await (await downloading).createReadStream();
    expect(await text(file)).toBe(
      [
        'If you lose your device, your password or your authenticator app, one of these codes gets you back into your Householdr account. Each works once.',
        '',
        ...(await codes.allTextContents()),
        '',
      ].join('\n'),
    );
    await expectAccessible(page, 'recovery codes');
    await expect(page.getByText('make ten new ones on the security page')).toBeVisible();
    // Loading the page again leaves them behind, and leads on to the household.
    await page.reload();
    await expect(page).toHaveURL(household);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ash Lane');
    await expect(page.getByRole('list', { name: 'Members' }).getByRole('listitem')).toHaveText([
      /Robin \(you\)\s*Head/,
    ]);
    await page.getByRole('link', { name: 'Security', exact: true }).click();
    await expect(
      page.getByRole('list', { name: 'Signed-in devices' }).getByRole('listitem'),
    ).toContainText('This device');
    const passkeys = page.getByRole('list', { name: 'Passkeys' }).getByRole('listitem');
    await expect(passkeys).toHaveCount(1);
    await expect(passkeys).toContainText(/Chrome on (Windows|Android)/);
    await expectAccessible(page, 'signed in');
    // The passkey is part of creating the account, so no e-mail says one was added.
    expect(await subjectsTo(email)).toEqual(['Confirm your e-mail address for Householdr']);

    // Signed out, the passkey signs in again.
    await page.getByRole('contentinfo').getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL('/sign-in');
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await expect(page).toHaveURL(household);

    // The link is used up (ADR-0010 §1, clarification): it leads on while they are signed in.
    await page.goto(link);
    await expect(page).toHaveURL(household);
    await page.context().clearCookies({ name: /session/ });
    await page.goto(link);
    await expect(page.getByText('This link has expired or was used already.')).toBeVisible();
  });

  test('says what needs changing before a passkey is made', async ({ page }) => {
    const authenticator = await withAuthenticator(page);
    await openSignUpLink(page);
    // The browser's own checks come first (UI-2); the server's are what a browser without them
    // sees.
    await page.locator('form').evaluate((form: HTMLFormElement) => {
      form.noValidate = true;
    });
    await page.getByLabel('Your name').fill('Robin');
    await create(page).click();

    const summary = page.getByRole('region', { name: 'Creating the household didn’t work' });
    await expect(summary).toBeFocused();
    const problems = summary.getByRole('link');
    await expect(problems).toHaveText([
      'Enter the household’s name, up to 100 characters.',
      'Only someone 18 or older can create a household.',
      'Accept the terms to create a household.',
    ]);
    const name = page.getByLabel('Household name');
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await expect(name).toHaveAccessibleDescription(
      'Enter the household’s name, up to 100 characters.',
    );
    await expect(page.getByLabel('Your name')).not.toHaveAttribute('aria-invalid');
    await expect(page.getByLabel('Your name')).toHaveValue('Robin');
    await expectAccessible(page, 'fields refused');
    // No passkey was made for a form that couldn't be sent.
    expect(await authenticator.passkeys()).toEqual([]);

    // Each problem leads to its field.
    await problems.first().click();
    await expect(name).toBeFocused();

    // Another country brings its own time zones, its main one chosen.
    await page.getByLabel('Country').selectOption({ label: 'Spain' });
    await expect(page.getByLabel('Time zone')).toHaveValue('Europe/Madrid');
    // By their cities and names, the main one first.
    await expect(page.getByLabel('Time zone').locator('option')).toHaveText([
      'Madrid (Central European Time)',
      'Ceuta (Central European Time)',
      'Canary (Western European Time)',
    ]);

    await fillIn(page);
    await create(page).click();
    await goToNewHousehold(page);
    expect(await authenticator.passkeys()).toHaveLength(1);
  });
});

test('says so where the browser can’t make a passkey and there is no two-factor', async ({
  page,
}) => {
  // A browser without WebAuthn.
  await page.addInitScript(() => {
    Reflect.deleteProperty(globalThis, 'PublicKeyCredential');
  });
  await openSignUpLink(page);
  await page.goto(withoutTwoFactor);
  await expect(
    page.getByText('Creating a household needs a passkey, which this browser can’t make.', {
      exact: false,
    }),
  ).toBeVisible();
  // Nor is there a password without two-factor, which a head needs with it (ADR-0010 §3).
  await expect(page.getByText('A password isn’t possible here.')).toBeVisible();
  await expect(create(page)).toHaveCount(0);
  await expectAccessible(page, 'no passkeys');
});

test.describe('without JavaScript (PRIN-5)', () => {
  test.use({ javaScriptEnabled: false });

  test('says the household needs JavaScript and a passkey without two-factor, with no button', async ({
    page,
  }) => {
    await openSignUpLink(page);
    await page.goto(withoutTwoFactor);
    await expect(page.getByRole('group', { name: 'Your household' })).toBeVisible();
    // What `<noscript>` holds shows, but Playwright's text and role locators skip it, so this one
    // is found by its element.
    const unsupported = page.locator('noscript p');
    await expect(unsupported).toBeVisible();
    await expect(unsupported).toHaveText(
      'Creating a household needs a passkey, which this browser can’t make. Open the link from the e-mail in an up-to-date browser, with JavaScript on.',
    );
    await expect(create(page)).toHaveCount(0);
  });
});

test.describe('with a password and an authenticator app instead (ADR-0007 §2, ADR-0010 §3)', () => {
  const password = 'correct horse battery staple';
  const submit = (page: Page) =>
    page.getByRole('button', { name: 'Create the household with a password' });
  /** The key the page shows for the app, as someone types it over. */
  const keyOf = async (page: Page) =>
    ((await page.locator('ol code').textContent()) ?? '').replaceAll(' ', '');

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

  test.describe('with JavaScript', () => {
    test.use({ timezoneId: 'Europe/Brussels' });

    test('creates the household, whose head can do what heads do at once', async ({ page }) => {
      const { email } = await openSignUpLink(page);
      await page.getByRole('button', { name: 'Use a password instead' }).press('Enter');
      const field = page.getByLabel('Choose a password');
      await expect(field).toBeFocused();
      await expect(
        page.getByRole('img', { name: 'QR code to set up your authenticator app' }),
      ).toBeVisible();
      const key = await keyOf(page);
      await expectAccessible(page, 'a password instead');
      await expectFits(page);

      // A wrong code keeps everything, the app's setup too.
      await fillIn(page);
      await field.fill(password);
      const code = page.getByLabel('Code from the app');
      await code.fill('12345');
      await submit(page).click();
      const summary = page.getByRole('region', { name: 'Creating the household didn’t work' });
      await expect(summary).toBeFocused();
      await expect(summary.getByRole('link')).toHaveText([/The code is incorrect\./]);
      await summary.getByRole('link').click();
      await expect(code).toBeFocused();
      await expect(field).toHaveValue(password);
      await expect(page.getByLabel('Household name')).toHaveValue('Ash Lane');
      expect(await keyOf(page)).toBe(key);
      await expectAccessible(page, 'code refused');
      await expectFits(page);

      await code.fill(totpCode(key));
      await submit(page).click();
      await expect(
        page.getByRole('list', { name: 'Your recovery codes' }).getByRole('listitem'),
      ).toHaveCount(10);
      await goToNewHousehold(page);
      // Nothing waits for a second factor: they can add someone right away.
      await expect(page.getByRole('region', { name: 'Add an adult' })).toBeVisible();

      // Signed out, the password asks for a code from the app.
      await page.getByRole('contentinfo').getByRole('button', { name: 'Sign out' }).click();
      await expect(page).toHaveURL('/sign-in');
      await page.getByLabel('E-mail address').fill(email);
      await page.getByLabel('Password').fill(password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page).toHaveURL('/sign-in/two-factor');
    });

    test('fits and works in Dutch too', async ({ page, context, baseURL }) => {
      await openSignUpLink(page);
      await forceFlags(context, baseURL, { 'choose-language': true });
      await page.goto('/sign-in');
      await page.getByRole('button', { name: 'Nederlands' }).click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
      await page.goto('/sign-up/household');
      await page.getByRole('button', { name: 'Liever een wachtwoord gebruiken' }).click();
      await expect(page.getByLabel('Kies een wachtwoord')).toBeFocused();
      await expectAccessible(page, 'a password instead, in Dutch');
      await expectFits(page);

      // The household and its head start in the language chosen (ADR-0016 §1, §2).
      await expect(page.getByLabel('Taal van het huishouden')).toHaveValue('nl');
      await expect(page.getByLabel('Je taal')).toHaveValue('nl');
      await page.getByLabel('Naam van het huishouden').fill('Essenlaan');
      await page.getByLabel('Je naam').fill('Robin');
      await page.getByRole('checkbox', { name: 'Ik ben 18 jaar of ouder' }).check();
      await page.getByRole('checkbox', { name: 'Ik ga akkoord met de voorwaarden' }).check();
      await page.getByLabel('Kies een wachtwoord').fill(password);
      await page.getByLabel('Code uit de app').fill(totpCode(await keyOf(page)));
      await page
        .getByRole('button', { name: 'Het huishouden aanmaken met een wachtwoord' })
        .click();
      await expect(page.getByRole('list', { name: 'Je herstelcodes' })).toBeVisible();
      await page.getByRole('link', { name: 'Verdergaan' }).click();
      await expect(page).toHaveURL('/how-it-works');
      await page.getByRole('link', { name: 'Naar je huishouden' }).first().click();
      await expect(page).toHaveURL(household);
      await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Essenlaan');
    });
  });

  test.describe('without JavaScript (CODE-13)', () => {
    test.use({ javaScriptEnabled: false });

    test('creates the household all the same', async ({ page }) => {
      await openSignUpLink(page);
      // Playwright's text locators skip what is inside <noscript> (TEST-3 exception).
      await expect(
        page.locator('noscript p', { hasText: 'This browser has JavaScript turned off' }),
      ).toBeVisible();
      await expect(create(page)).toHaveCount(0);
      await fillIn(page);
      await page.getByLabel('Country').selectOption({ label: 'Belgium' });
      const key = await keyOf(page);
      await page.getByLabel('Choose a password').fill(password);
      await page.getByLabel('Code from the app').fill(totpCode(key));
      await submit(page).click();
      // The country's time zones come with the page that comes back, which kept the rest.
      const summary = page.getByRole('region', { name: 'Creating the household didn’t work' });
      await expect(summary.getByRole('link')).toHaveCount(1);
      await expect(page.getByLabel('Time zone')).toHaveValue('Europe/Brussels');
      await expect(page.getByLabel('Household name')).toHaveValue('Ash Lane');
      await expect(page.getByRole('checkbox', { name: 'I accept the terms' })).toBeChecked();
      await expect(page.getByLabel('Choose a password')).toHaveValue('');
      expect(await keyOf(page)).toBe(key);

      await page.getByLabel('Choose a password').fill(password);
      await page.getByLabel('Code from the app').fill(totpCode(key));
      await submit(page).click();
      await goToNewHousehold(page);
    });
  });
});
