import { expect, forceFlags, signIn, test } from './fixtures';

// Pages reflow in every language: Dutch has longer words than English, so it shows what English
// doesn't (UI-16, ADR-0016 §3).

/** The pages of no household, and those that need no account's own state to show. */
const pages = ['/', '/account', '/security', '/notification-settings', '/how-it-works'];

/** A page whichever household, member or task it is of. */
const kindOf = (path: string) => path.replaceAll(/[0-9a-f-]{36}/g, '…');

for (const [language, locale] of [
  ['English', 'en'],
  ['Dutch', 'nl'],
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
    // Add a new release flag here, so its pages are checked too.
    await forceFlags(context, baseURL, {
      'sign-in': true,
      onboarding: true,
      passkeys: true,
      'two-factor': true,
      walkthrough: true,
      'push-notifications': true,
      'household-deletion': true,
      'completion-feedback': true,
      'child-approval': true,
    });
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
    await signIn(page, account, '/');
    await page.setViewportSize({ width: 320, height: 800 });

    /** Opens every kind of page that `from` and the pages they link to lead to, once each. */
    const expectAllFit = async (from: string[]) => {
      const seen = new Set<string>();
      const paths = [...from];
      for (const path of paths) {
        if (seen.has(kindOf(path))) continue;
        seen.add(kindOf(path));
        await page.goto(path);
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        for (const size of ['100%', '200%']) {
          const { scrollWidth, clientWidth } = await page.evaluate((fontSize) => {
            for (const details of document.querySelectorAll('details')) details.open = true;
            const root = document.documentElement;
            root.style.fontSize = fontSize;
            return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
          }, size);
          expect.soft(scrollWidth, `${kindOf(path)}, text at ${size}`).toBe(clientWidth);
        }
        const links = await page
          .locator('a[href^="/"]:not([download])')
          .evaluateAll((all) => all.map((link) => (link as HTMLAnchorElement).pathname));
        paths.push(...links);
      }
      return seen;
    };
    // Each household leads to pages the other doesn't have, or has with something else on them.
    const inStarted = await expectAllFit([`/households/${started}`, ...pages]);
    const inSetup = await expectAllFit([`/households/${setup}`]);
    // The links did lead somewhere: to the published week, to a task's page and on, to the first
    // comparisons, to approval of what a child does, and to the steps of setting up.
    expect([...inStarted]).toContain('/households/…/plan');
    expect([...inStarted]).toContain('/households/…/tasks/…/remove');
    expect([...inStarted]).toContain('/households/…/comparisons/first');
    expect([...inStarted]).toContain('/households/…/members/…/comparisons/play');
    expect([...inStarted]).toContain('/households/…/approvals');
    expect([...inSetup]).toContain('/households/…/tasks/catalogue');
  });
}
