import { AxeBuilder } from '@axe-core/playwright';
import type { FlagKey } from '@householdr/application';
import { testAccounts, type TestAccount } from '@householdr/auth/testing';
import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
  type Response,
} from '@playwright/test';
import { testFlagsCookie } from '../src/lib/server/forced-flags';
import { likeOldestBrowser } from './oldest-browser';
import { ownNetwork } from './proxy';

/** WCAG 2.2 AA, which is the target (ADR-0011 §1). */
const wcag = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** The worker's `accounts`, for signing in to one with two-factor on. */
let workersAccounts: Awaited<ReturnType<typeof testAccounts>> | undefined;

/** A recovery code of its own for signing in to the account at `email` with two-factor on. */
async function codeFor(email: string) {
  if (!workersAccounts) throw new Error('No accounts: the test uses none.');
  return workersAccounts.oneMoreRecoveryCode(email);
}

/**
 * Playwright's `test`, failing any test during which the browser reports a Content Security Policy
 * violation (ADR-0017 §4, §10), with an account of the test's own to sign in to, and with pages
 * that run their scripts before a test acts on them (`waitsForHydration`), in a browser without what
 * our oldest supported one lacks (`likeOldestBrowser`).
 */
export const test = base.extend<
  { cspViolations: string[]; account: TestAccount },
  { accounts: Awaited<ReturnType<typeof testAccounts>> }
>({
  accounts: [
    // eslint-disable-next-line no-empty-pattern -- Playwright reads a fixture's dependencies from this pattern, and this one has none.
    async ({}, use) => {
      const url = process.env.E2E_DATABASE_URL;
      if (!url) throw new Error('No E2E_DATABASE_URL: the global setup sets it.');
      const accounts = await testAccounts(url, process.env.E2E_TOTP_KEY);
      workersAccounts = accounts;
      await use(accounts);
      await accounts.close();
    },
    { scope: 'worker' },
  ],
  // Invented, as all test data (TEST-8), and the test's own, so tests running side by side never
  // see each other's sessions or failed sign-ins.
  account: async ({ accounts }, use, testInfo) => {
    const account = {
      email: `${testInfo.testId}@example.org`,
      password: 'correct horse battery staple',
    };
    await accounts.add(account);
    await use(account);
  },
  context: async ({ context, javaScriptEnabled }, use) => {
    await likeOldestBrowser(context);
    if (javaScriptEnabled) waitsForHydration(context);
    await use(context);
  },
  // Every test comes from a network of its own (`proxy.ts`).
  // eslint-disable-next-line no-empty-pattern -- Playwright reads a fixture's dependencies from this pattern, and this one has none.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    await use(ownNetwork(testInfo.testId));
  },
  cspViolations: [
    async ({ page }, use) => {
      const violations: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error' && message.text().includes('Content Security Policy')) {
          violations.push(message.text());
        }
      });
      await use(violations);
      expect(violations, 'Content Security Policy violations').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/**
 * Makes `goto` and `reload` on every page of `context` wait, once they load one of the app's pages,
 * until the app runs its scripts on it (`useHydrationMark`), as a person would see it working.
 * Until then, Svelte taking over a field the server rendered drops the text a test just selected in
 * it, and `fill` adds to the field's text instead of replacing it (TEST-7). For the test's own
 * context and every device a test sets up (`deviceOf`), and only for a context with JavaScript:
 * without it, every page would fail its wait.
 */
function waitsForHydration(context: BrowserContext) {
  const hydrating = (page: Page) => {
    const goto = page.goto.bind(page);
    const reload = page.reload.bind(page);
    page.goto = async (...args) => hydrated(page, await goto(...args));
    page.reload = async (...args) => hydrated(page, await reload(...args));
  };
  for (const page of context.pages()) hydrating(page);
  context.on('page', hydrating);
}

/**
 * How long a page may take to run its scripts once it has loaded: a tenth of a second on a quiet
 * machine, so this leaves a loaded test runner room while failing well before the test's timeout.
 */
const hydrationLimit = 10_000;

/**
 * Waits until the app runs its scripts on the page `response` loaded, if it loaded one of the app's
 * pages as HTML. It doesn't wait after any error response, since some of them run no scripts: an
 * error that `handle` answers, such as a household's page for anyone outside it, is the
 * static `src/error.html`. The wait ends as soon as the mark is set, where a locator would look again
 * only every half second after its first few tries, on every page every test opens. A page that
 * isn't marked within `hydrationLimit` fails the test, saying so. That limit is kept here, outside
 * the page, as the page's own timers don't run without JavaScript.
 */
async function hydrated(page: Page, response: Response | null) {
  if (response?.ok() && response.headers()['content-type']?.startsWith('text/html')) {
    const marked = page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const root = document.documentElement;
          const isMarked = () => root.hasAttribute('data-hydrated');
          if (isMarked()) {
            resolve();
            return;
          }
          const observer = new MutationObserver(() => {
            if (!isMarked()) return;
            observer.disconnect();
            resolve();
          });
          observer.observe(root, { attributeFilter: ['data-hydrated'] });
        }),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new Error(
            `${page.url()} wasn't marked data-hydrated (useHydrationMark) within ` +
              `${String(hydrationLimit / 1000)} s: did the app's scripts run on it?`,
          ),
        );
      }, hydrationLimit);
    });
    try {
      await Promise.race([marked, limit]);
    } finally {
      clearTimeout(timer);
    }
  }
  return response;
}

/**
 * Checks the page as it is now with axe against WCAG 2.2 AA, in the light theme the tests run in
 * and in the dark theme, then switches back to light (ADR-0011 §8). `state` names what is on
 * screen, such as "dialog open", in the report.
 *
 * Meanwhile a menu at the bottom of the window is at the end of the page, where axe checks it too.
 * Otherwise it finds that whatever is half under the menu is too small a target, though it scrolls
 * clear of it. That the menu never covers what has the focus is a test of its own (menu.e2e.ts).
 */
export async function expectAccessible(page: Page, state = 'page') {
  await menuAtEnd(page, true);
  for (const colorScheme of ['light', 'dark'] as const) {
    await withColorScheme(page, colorScheme);
    const { violations } = await new AxeBuilder({ page }).withTags(wcag).analyze();
    await test.info().attach(`axe: ${state}, ${colorScheme}`, {
      body: JSON.stringify(violations, null, 2),
      contentType: 'application/json',
    });
    const found = violations.map((violation) => ({
      rule: violation.id,
      // axe-core leaves `impact` out at times; JSON keeps null, not a missing key.
      impact: violation.impact ?? null,
      elements: violation.nodes.map((node) => node.target.join(' ')),
    }));
    // For the run summary's violations by page (ADR-0009 §9), as a property of the JUnit report.
    if (found.length > 0) {
      const path = new URL(page.url()).pathname;
      test.info().annotations.push({
        type: 'axe',
        description: JSON.stringify({ page: path, state, colorScheme, violations: found }),
      });
    }
    expect(found, `Accessibility problems (${state}, ${colorScheme})`).toEqual([]);
  }
  await withColorScheme(page, 'light');
  await menuAtEnd(page, false);
}

/** Lets a menu that sticks to the bottom of the window scroll with `page`, or stick again. */
const menuAtEnd = (page: Page, atEnd: boolean) =>
  page.locator('[data-menu]').evaluateAll((menus, end) => {
    for (const menu of menus as HTMLElement[]) {
      if (!end) menu.style.removeProperty('position');
      else if (getComputedStyle(menu).position === 'sticky') menu.style.position = 'static';
    }
  }, atEnd);

/**
 * The links on `page` that are lower than 44 px (UI-8). One within a sentence is left out, as it is
 * as high as its line (WCAG 2.5.8). One that covers a row with its `::after` is as high as that.
 */
export const lowLinks = (page: Page) =>
  page.locator('a').evaluateAll((all) =>
    all
      .filter((link) => {
        const beside = [...(link.parentNode?.childNodes ?? [])];
        const inSentence = beside.some((node) => node instanceof Text && node.data.trim() !== '');
        const cover = getComputedStyle(link, '::after');
        const height = Math.max(
          link.getBoundingClientRect().height,
          cover.position === 'absolute' ? parseFloat(cover.height) || 0 : 0,
        );
        return !inSentence && link.checkVisibility() && height < 44;
      })
      .map((link) => link.textContent.trim()),
  );

/**
 * Switches `page` to `colorScheme`, and ends the colour transitions this starts, so axe never
 * measures the contrast of a colour halfway.
 */
async function withColorScheme(page: Page, colorScheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme });
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      if (animation instanceof CSSTransition) animation.finish();
    }
  });
}

/** The row of a list on `page` that opens in place, by its heading, opened if it wasn't. */
export async function openRow(page: Page, name: string) {
  const row = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
  const details = row.locator('details');
  if ((await details.getAttribute('open')) === null) await row.locator('summary').click();
  await expect(details).toHaveAttribute('open');
  return row;
}

/** Forces flags on or off for the requests of `context`, as only the test build allows (ADR-0015 §10). */
export async function forceFlags(
  context: BrowserContext,
  url: string | undefined,
  flags: Partial<Record<FlagKey, boolean>>,
) {
  const forced = Object.entries(flags).map(([flag, on]) => [flag, on ? 'on' : 'off']);
  await context.addCookies([
    { name: testFlagsCookie, value: new URLSearchParams(forced).toString(), url },
  ]);
}

/** Where a right password leads with two-factor on. */
const codeStep = '/sign-in/two-factor';

/**
 * Signs in on `page`, landing on `landing`: its household, or the list of them (ADR-0005 §1). It
 * sends what the sign-in page's form sends without loading the page, for tests about something
 * else; tests about signing in use `signInWithForm`. With two-factor on, it uses a recovery code.
 */
export async function signIn(page: Page, { email, password }: TestAccount, landing: string) {
  const send = (path: string, form: Record<string, string>) =>
    page.request.post(path, {
      form,
      // As the browser sends it: from the server's own page, for a page in return.
      headers: {
        origin: new URL(test.info().project.use.baseURL ?? '').origin,
        accept: 'text/html',
      },
      maxRedirects: 0,
    });
  let response = await send('/sign-in', { email, password });
  if (response.headers().location === codeStep) {
    response = await send(`${codeStep}?/recoveryCode`, { recoveryCode: await codeFor(email) });
  }
  expect(response.status(), 'Signed in').toBe(303);
  await page.goto(response.headers().location ?? '');
  await expect(page).toHaveURL(landing);
}

/** Types the e-mail address and the password on the sign-in page, each at its own step (ADR-0048). */
export async function typeSignIn(page: Page, { email, password }: TestAccount) {
  await page.getByLabel('E-mail address').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Password').fill(password);
}

/**
 * Signs in on `page` with the sign-in page's form, and a recovery code with two-factor on, landing on
 * `landing`: the start page for an account without a household.
 */
export async function signInWithForm(page: Page, { email, password }: TestAccount, landing = '/') {
  await page.goto('/sign-in');
  await typeSignIn(page, { email, password });
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).not.toHaveURL('/sign-in');
  if (new URL(page.url()).pathname === codeStep) {
    await page.getByText('Use a recovery code instead').click();
    await page.getByLabel('Recovery code').fill(await codeFor(email));
    await page.getByRole('button', { name: 'Sign in with the recovery code' }).click();
  }
  await expect(page).toHaveURL(landing);
}

/** Signs an account without a household in on `page` with the form, then opens the security page. */
export async function signInToSecurity(page: Page, account: TestAccount) {
  await signInWithForm(page, account);
  await page.goto('/security');
}

/** Opens the page of member `name` from the household's page, which `page` shows (ADR-0049 §6). */
export async function openMember(page: Page, name: string) {
  const members = page.getByRole('list', { name: 'Members', exact: true });
  await members.getByRole('link', { name: new RegExp(`^${name}( |$)`) }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(new RegExp(`^${name}( |$)`));
}

/** Opens the menu at the end of the bar at the top (ADR-0048 §2): the account's, or the language's. */
export async function openBarMenu(page: Page) {
  const bar = page.getByRole('banner');
  await bar.locator('summary').click();
  return bar;
}

/** Opens the setting `name` of a task's page, unless it is open (ADR-0049 §4). */
export async function openSetting(page: Page, name: string) {
  const setting = page.locator('details').filter({ has: page.getByText(name, { exact: true }) });
  if (!(await setting.evaluate((row: HTMLDetailsElement) => row.open))) {
    await setting.locator('summary').click();
  }
}

/** Follows the breadcrumb's link `name`, to a page above this one. */
export const stepUp = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name }).click();

/** Opens Add beside the page's title, and follows its link `name`. */
export async function addOn(page: Page, name: string) {
  const main = page.getByRole('main');
  await main.locator('summary').filter({ hasText: 'Add' }).first().click();
  await main.getByRole('link', { name }).click();
}

/**
 * Adds an adult called `name` from the household's page, which `page` shows, and goes back there
 * (ADR-0049 §6).
 */
export async function addAdult(page: Page, name: string) {
  await addOn(page, 'An adult');
  await page.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: `${name} is added.` })).toBeVisible();
  await stepUp(page, 'Household');
}

/** As `addAdult`, for a child born on `birthDate`, with the consent of the parent who adds them. */
export async function addChild(page: Page, name: string, birthDate: string) {
  await addOn(page, 'A child');
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Birth date').fill(birthDate);
  await page.getByRole('checkbox', { name: 'I have parental responsibility' }).check();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: `${name} is added.` })).toBeVisible();
  await stepUp(page, 'Household');
}

/** The sign-in page, also with a way back. */
const signInPage = /^[^?]*\/sign-in/;

/** Signs out in the bar at the top, which leads to the sign-in page. */
export async function signOut(page: Page) {
  const bar = await openBarMenu(page);
  await bar.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(signInPage);
}

/**
 * `who`'s device, another person's or another of the account's own: a browser context of its own,
 * set up as the test sets devices up, from a network of its own (`ownNetwork`) and without what our
 * oldest supported browser lacks (`likeOldestBrowser`). It runs JavaScript unless
 * `javaScriptEnabled` is false. With JavaScript, `goto` and `reload` on its pages wait until the app
 * has run its scripts on the page (`waitsForHydration`). `userAgent` makes it another browser, and
 * `flags` are forced on it.
 *
 * Playwright gives a context a test makes every option of the test's own that it doesn't set, such
 * as the project's viewport and `javaScriptEnabled`, so this always sets `javaScriptEnabled` and
 * the wait goes with it.
 */
export async function deviceOf(
  browser: Browser,
  who: string,
  {
    flags,
    javaScriptEnabled = true,
    userAgent,
  }: {
    flags?: Partial<Record<FlagKey, boolean>>;
    javaScriptEnabled?: boolean;
    userAgent?: string;
  } = {},
) {
  const { testId, project } = test.info();
  const context = await browser.newContext({
    extraHTTPHeaders: ownNetwork(`${testId}-${who}`),
    javaScriptEnabled,
    // Left out rather than undefined: Playwright fills in only the options a context doesn't name.
    ...(userAgent === undefined ? {} : { userAgent }),
  });
  await likeOldestBrowser(context);
  if (javaScriptEnabled) waitsForHydration(context);
  if (flags) await forceFlags(context, project.use.baseURL, flags);
  return context;
}

/** A factor's code field, whose label goes on to name recovery codes. */
const appCodeLabel = /^Code from your authenticator app/;

/**
 * Adds a passkey on the security page `page` shows, as a person does (ADR-0028 §3): "Add a passkey"
 * asks for the account's password, with a code from the app while two-factor is on, and then the
 * browser makes the passkey on a click of its own. The page needs an authenticator first.
 */
export async function addPasskeyOnPage(page: Page, password: string, code?: string) {
  const section = page.getByRole('region', { name: 'Passkeys' });
  await section.getByRole('button', { name: 'Add a passkey' }).click();
  const confirming = section.getByRole('form', { name: 'Add a passkey' });
  await confirming.getByLabel('Your current password').fill(password);
  if (code !== undefined) await confirming.getByLabel(appCodeLabel).fill(code);
  await confirming.getByRole('button', { name: 'Continue' }).click();
  await section.getByRole('button', { name: 'Add the passkey' }).click();
  await expect(section.getByRole('status')).toHaveText('The passkey is added.');
}

/**
 * Gives `page` a built-in authenticator, like a phone's or a laptop's, that says yes to every
 * fingerprint: Chromium's own WebAuthn emulation. Returns what lists the passkeys it holds.
 */
export async function withAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return {
    passkeys: async () =>
      (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials,
  };
}
