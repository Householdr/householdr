import type { Page } from '@playwright/test';
import { expect, forceFlags, lowLinks, signIn, test } from './fixtures';
import { forgetMail, resetLink } from './mail';
import { openSignUpLink } from './sign-up';

// Pages reflow in every language: Dutch and French have longer words than English, so they show what
// English doesn't (UI-16, ADR-0016 §3). As this comes past every kind of page, it also measures their links.

/** Every release flag: add a new one here, so its pages are checked too. */
const flags = {
  'sign-in': true,
  'password-reset': true,
  onboarding: true,
  passkeys: true,
  'two-factor': true,
  walkthrough: true,
  'push-notifications': true,
  'child-approval': true,
  'children-accounts': true,
  'calendar-address': true,
  'access-keys': true,
  'choose-language': true,
  french: true,
  insights: true,
  'operator-figures': true,
};

/** The pages of no household, and those that need no account's own state to show. */
const pages = ['/', '/account', '/security', '/notification-settings', '/how-it-works'];

/**
 * A page whichever household, member or task it is of. What a member's own page has differs by member
 * (ADR-0049 §6), so each is opened.
 */
const kindOf = (path: string) =>
  /\/members\/[^/]+$/.test(path) ? path : path.replaceAll(/[0-9a-f-]{36}/g, '…');

/** What is on the page now, `name`, doesn't scroll sideways, and its links are easy to tap. */
async function expectFits(page: Page, name: string) {
  for (const size of ['100%', '200%']) {
    const { scrollWidth, clientWidth } = await page.evaluate((fontSize) => {
      for (const details of document.querySelectorAll('details')) details.open = true;
      const root = document.documentElement;
      root.style.fontSize = fontSize;
      return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
    }, size);
    expect.soft(scrollWidth, `${name}, text at ${size}`).toBe(clientWidth);
    expect.soft(await lowLinks(page), `${name}, links at ${size}`).toEqual([]);
  }
}

/**
 * Opens every kind of page that `from` and the pages they link to lead to, once each, at 320 px and
 * in `locale`, where their links are easy to tap too, and returns which.
 */
async function expectAllFit(page: Page, locale: string, from: string[]) {
  await page.setViewportSize({ width: 320, height: 800 });
  const seen = new Set<string>();
  const paths = [...from];
  for (const path of paths) {
    if (seen.has(kindOf(path))) continue;
    seen.add(kindOf(path));
    const response = await page.goto(path);
    // An error page would fit too.
    expect.soft(response?.status(), kindOf(path)).toBe(200);
    // Where a link by e-mail leads, once its token is out of the address.
    seen.add(kindOf(new URL(page.url()).pathname));
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expectFits(page, kindOf(path));
    const links = await page
      .locator('a[href^="/"]:not([download])')
      .evaluateAll((all) => all.map((link) => (link as HTMLAnchorElement).pathname));
    paths.push(...links);
  }
  return seen;
}

for (const [language, locale] of [
  ['English', 'en'],
  ['Dutch', 'nl'],
  ['French', 'fr'],
] as const) {
  test(`no page in ${language} scrolls sideways at 320 px, also with text at 200% (UI-16)`, async ({
    page,
    context,
    baseURL,
    accounts,
    account,
  }) => {
    // Some forty pages.
    test.slow();
    await forceFlags(context, baseURL, flags);
    await context.addCookies([{ name: 'PARAGLIDE_LOCALE', value: locale, url: baseURL }]);
    await accounts.addSecondFactor(account.email);
    const setup = await accounts.addHousehold(account.email, 'Ash Lane');
    const started = await accounts.addHousehold(account.email, 'Elm Street');
    const other = { ...account, email: `other-${account.email}` };
    await accounts.add(other);
    // A name that can't wrap between words, wherever the pages show it.
    await accounts.addMember(other.email, started, 'Vandenbrouckevanhoutte');
    for (const id of [setup, started]) await accounts.addProfile(id, 'Alex');
    await accounts.addTask(started, {
      name: 'Vuilnisbakken buitenzetten',
      duration: 5,
      frequency: 'daily',
      window: { from: '18:00', to: '21:00' },
    });
    await accounts.publishThisWeek(started);
    // A second task to compare the first with, by a child on the head's device too (ADR-0007 §4).
    await accounts.addTasks(account.email, started, 'Badkamer schoonmaken');
    await accounts.addChild(started, 'Vandenbrouckevanhoutte', '2018-05-01', account.email);
    // A child with a device, for the pages of a guardian (ADR-0010 §7).
    await accounts.addChildAccount(account.email, ['Firefox']);
    await signIn(page, account, '/');

    // Each household leads to pages the other doesn't have, or has with something else on them.
    const inStarted = await expectAllFit(page, locale, [`/households/${started}`, ...pages]);
    const inSetup = await expectAllFit(page, locale, [`/households/${setup}`]);
    // The links did lead somewhere: to the published week, to a task's page and on, to the first
    // comparisons, to approval of what a child does, to a child's notifications and to deleting
    // their account, and to the steps of setting up.
    expect([...inStarted]).toContain('/households/…/plan');
    expect([...inStarted]).toContain('/households/…/tasks/…/remove');
    expect([...inStarted]).toContain('/households/…/comparisons/first');
    expect([...inStarted]).toContain('/households/…/members/…/comparisons/play');
    expect([...inStarted]).toContain('/households/…/approvals');
    expect([...inStarted]).toContain('/households/…/plan/ahead');
    expect([...inStarted]).toContain('/households/…/plan/extra');
    expect([...inStarted]).toContain('/children/…/notifications');
    expect([...inStarted]).toContain('/children/…/delete');
    expect([...inStarted]).toContain('/children/…/birth-date');
    expect([...inStarted]).toContain('/children/…/guardians');
    expect([...inSetup]).toContain('/households/…/tasks/catalogue');
  });

  test(`no page before signing in scrolls sideways in ${language} (UI-16)`, async ({
    page,
    context,
    baseURL,
    accounts,
    account,
  }) => {
    test.slow();
    await forceFlags(context, baseURL, flags);
    // The links by e-mail, for a new password and a new household, and a head's for an invitation.
    await forgetMail(account.email);
    await page.goto('/forgot-password');
    await page.getByLabel('E-mail address').fill(account.email);
    await page.getByRole('button', { name: 'Send the link' }).click();
    const reset = await resetLink(account.email);
    const { link: signUp } = await openSignUpLink(page);
    await accounts.addSecondFactor(account.email);
    const id = await accounts.addHousehold(account.email, 'Ash Lane');
    await accounts.addProfile(id, 'Kim');
    await signIn(page, account, `/households/${id}`);
    await page.getByRole('button', { name: 'Invite Kim' }).click();
    const invitation = await page
      .getByLabel('Invitation link for Kim', { exact: true })
      .inputValue();
    await context.clearCookies();
    await forceFlags(context, baseURL, flags);
    await context.addCookies([{ name: 'PARAGLIDE_LOCALE', value: locale, url: baseURL }]);

    const links = [reset, signUp, invitation].map((link) => new URL(link).pathname);
    const seen = await expectAllFit(page, locale, [...links, '/sign-in']);
    for (const path of ['/reset-password', '/sign-up/household', '/invitation', '/sign-up'])
      expect([...seen]).toContain(path);
    for (const path of ['/sign-in/device', '/forgot-password', '/recovery-code'])
      expect([...seen]).toContain(path);

    // No link leads to the second step of signing in (ADR-0048).
    await page.goto('/sign-in');
    await page.getByRole('textbox').fill(account.email);
    await page.keyboard.press('Enter');
    await expect(page.locator('input[type=password]')).toBeFocused();
    await expectFits(page, '/sign-in, the password');
  });
}
