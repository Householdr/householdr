import { restingCookie } from '@householdr/auth';
import type { BrowserContext, Page } from '@playwright/test';
import {
  deviceOf,
  expect,
  expectAccessible,
  forceFlags,
  openBarMenu,
  openSetting,
  signIn,
  signOut,
  test,
} from './fixtures';
import { toggleChoices, unfold } from './plan';

// A device keeps someone's own tasks for when it has no connection, once they chose that (ADR-0050).

const flags = { 'sign-in': true, onboarding: true, 'offline-tasks': true };

test.beforeEach(async ({ context, baseURL }) => {
  await forceFlags(context, baseURL, flags);
});

type Accounts = Parameters<Parameters<typeof test>[2]>[0]['accounts'];

const setting = 'Keep my tasks on this device';
const offline = 'You’re not connected';
const offer = /You can keep your own tasks on this device/;
const old = /Your tasks aren’t shown now\. The app shows them here for 3 days after/;
const notSent = 'Not sent yet';
/** A name that would be markup, were it not shown as text only. */
const markup = '<img src=x onerror=alert(1)>Dishes';

/** Everything this browser stores for the app, by key. */
const stored = (page: Page) =>
  page.evaluate((): Record<string, string> => Object.fromEntries(Object.entries(localStorage)));
const keys = async (page: Page) => Object.keys(await stored(page)).toSorted();
const ticked = ['householdr.tasks', 'householdr.ticked'];

/** A household in which Dishes and Vacuum are the account's own and Laundry is Alex's. */
async function household(accounts: Accounts, email: string, alex: string, dishes = 'Dishes') {
  await accounts.addSecondFactor(email);
  const id = await accounts.addHousehold(email, 'Ash Lane');
  await accounts.add({ email: alex, password: 'correct horse battery staple' });
  await accounts.addMember(alex, id, 'Alex');
  await accounts.setShare(id, alex, 0);
  for (const name of [dishes, 'Vacuum']) {
    await accounts.addTask(id, { name, duration: 20, frequency: 'weekly' });
  }
  await accounts.publishThisWeek(id);
  return id;
}

/** Turns it on, and waits until the browser has a copy and what shows it. */
async function turnOn(page: Page) {
  await page.goto('/account');
  await openSetting(page, setting);
  await page.getByRole('button', { name: 'Keep my tasks here' }).click();
  await expect(page.getByText('This device keeps your tasks now.')).toBeVisible();
  await copied(page);
  await page.evaluate(async () => {
    const { active } = await navigator.serviceWorker.ready;
    if (active?.state !== 'activated') {
      await new Promise((resolve) => active?.addEventListener('statechange', resolve));
    }
  });
}

/** Waits until there is a copy with tasks. */
const copied = (page: Page) =>
  expect
    .poll(async () => (await stored(page))['householdr.tasks'] ?? '')
    .toContain('"households":[{');

/**
 * Opens `path` from the page itself: `goto` waits until the app runs its scripts, and the page for
 * when there is no connection has none of those.
 */
const open = (page: Page, url?: string) =>
  page.evaluate((to) => {
    location.assign(to ?? location.href);
  }, url);

/** Opens the app without a connection. */
async function lose(page: Page, context: BrowserContext) {
  await context.setOffline(true);
  await open(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(offline);
}

const items = (page: Page) => page.locator('#tasks').getByRole('listitem');
const box = (page: Page, name: string) => page.getByRole('checkbox', { name });

test('own tasks show without a connection, and what is ticked is sent after the app was closed', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}, testInfo) => {
  const alex = `${testInfo.testId}-alex@example.org`;
  const id = await household(accounts, account.email, alex, markup);
  await signIn(page, account, `/households/${id}`);
  await page.goto('/account');
  await openSetting(page, setting);
  await expectAccessible(page, 'before turning it on');
  await turnOn(page);

  await lose(page, context);
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(/^Your tasks as they were on /);
  await expect(items(page)).toHaveCount(2);
  await expect(box(page, markup)).toBeVisible();
  await expect(page.getByText('Laundry')).toHaveCount(0);
  await expect(page.getByText(offer)).toBeHidden();
  await box(page, markup).focus();
  await page.keyboard.press('Space');
  await expect(items(page).filter({ hasText: 'Dishes' })).toContainText(notSent);
  await box(page, 'Vacuum').check();
  await box(page, 'Vacuum').uncheck();
  await expect(items(page).filter({ hasText: 'Vacuum' })).not.toContainText(notSent);
  await expectAccessible(page, 'own tasks without a connection');
  await page.setViewportSize({ width: 320, height: 640 });
  for (const size of ['200%', '100%']) {
    const width = await page.evaluate((fontSize) => {
      document.documentElement.style.fontSize = fontSize;
      return document.documentElement.scrollWidth;
    }, size);
    expect(width, size).toBeLessThanOrEqual(320);
  }
  // Ids only, and no time of the tick.
  const waiting = JSON.parse((await stored(page))['householdr.ticked'] ?? '') as object;
  expect(waiting).toEqual({
    form: 1,
    account: expect.any(String) as unknown,
    ticked: [
      {
        household: id,
        occurrence: expect.any(String) as unknown,
        ends: expect.any(Number) as unknown,
      },
    ],
  });

  // Closed and opened again, still without a connection.
  await page.close();
  const again = await context.newPage();
  await open(again, `${baseURL ?? ''}/households/${id}`);
  await expect(box(again, markup)).toBeChecked();
  await expect(box(again, 'Vacuum')).not.toBeChecked();

  await context.setOffline(false);
  // Also in view in a low window, where the message stands after the page.
  const size = again.viewportSize();
  await again.setViewportSize({ width: 640, height: 360 });
  await again.getByRole('link', { name: 'Try again' }).click();
  await expect(again.getByText(`Sent and marked done: ${markup}.`)).toBeInViewport();
  if (size) await again.setViewportSize(size);
  expect(await keys(again)).toEqual(['householdr.tasks']);
  await lose(again, context);
  await expect(items(again).filter({ hasText: 'Dishes' })).toContainText('Done');
  await expect(box(again, markup)).toHaveCount(0);
});

test('the page and its script have our security policy when the service worker gives them', async ({
  page,
  context,
}) => {
  await page.goto('/sign-in');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  const policies = () =>
    page.evaluate(async () => {
      const found: Record<string, string | null> = {};
      for (const name of await caches.keys()) {
        for (const request of await (await caches.open(name)).keys()) {
          const response = await caches.match(request);
          const { pathname } = new URL(request.url);
          found[pathname] = response?.headers.get('content-security-policy') ?? null;
        }
      }
      return found;
    });
  await expect.poll(async () => Object.keys(await policies()).length).toBe(4);
  for (const [file, policy] of Object.entries(await policies())) {
    expect(policy, file).toContain("script-src 'self'");
    expect(policy, file).not.toContain('unsafe-inline');
  }
  await context.setOffline(true);
  await open(page);
  await expect(page.getByText(offer)).toBeVisible();
});

test('nothing is stored while the choice or the flag is off', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}, testInfo) => {
  const id = await household(accounts, account.email, `${testInfo.testId}-alex@example.org`);
  await signIn(page, account, `/households/${id}`);
  const plan = `/households/${id}/plan`;
  await page.goto(plan);
  expect(await keys(page)).toEqual([]);
  await turnOn(page);

  // Turned off again, at once.
  await page.getByRole('button', { name: 'Stop keeping them' }).click();
  await expect(page.getByText('This device doesn’t keep your tasks any more.')).toBeVisible();
  await expect.poll(() => keys(page)).toEqual([]);

  // Not released any more: the next page removes it, and the choice is gone.
  await turnOn(page);
  await forceFlags(context, baseURL, { ...flags, 'offline-tasks': false });
  await page.goto(plan);
  await expect.poll(() => keys(page)).toEqual([]);
  await page.goto('/account');
  await expect(page.getByText(setting)).toHaveCount(0);
});

test('what became of a tick never moves a page that was scrolled meanwhile', async ({
  page,
  context,
  accounts,
  account,
}, testInfo) => {
  const id = await household(accounts, account.email, `${testInfo.testId}-alex@example.org`);
  await signIn(page, account, `/households/${id}`);
  await turnOn(page);
  await lose(page, context);
  await box(page, 'Dishes').check();
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/kept-tasks', async (route) => {
    await held;
    await route.continue();
  });
  await context.setOffline(false);
  const asked = page.waitForRequest('**/kept-tasks');
  await page.goto('/account');
  await asked;
  const last = page.getByRole('link', { name: 'Delete your account' });
  await last.focus();
  await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
  await expect(last).not.toBeInViewport();
  answer();
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('the tasks are in the order of the plan, on a later day in the order of that day', async ({
  page,
  context,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  // The plan has these any day, after the ones for today, whatever their names.
  await accounts.addTask(id, { name: 'Bathroom', duration: 20, frequency: 'weekly' });
  await accounts.addTask(id, { name: 'Table', duration: 20, frequency: 'daily' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  const own = page.getByRole('checkbox', { name: /^Done: / });
  await expect(own.first()).toBeVisible();
  const labels = await own.evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')));
  const names = labels.map((label) => /Bathroom|Table/.exec(label ?? '')?.[0]);
  expect(names[0]).toBe('Table');

  await turnOn(page);
  await lose(page, context);
  await expect(items(page)).toHaveCount(names.length);
  const shown = async () =>
    (await items(page).allTextContents()).map((text) => /Bathroom|Table/.exec(text)?.[0]);
  expect(await shown()).toEqual(names);

  // Two hours on it is another day, on which they come the other way round.
  await page.evaluate(() => {
    const copy = JSON.parse(localStorage.getItem('householdr.tasks') ?? '') as {
      at: number;
      copy: { households: { lasts: number; days: { from: number; order: number[] }[] }[] };
    };
    const hour = 60 * 60 * 1000;
    copy.at -= 2 * hour;
    for (const one of copy.copy.households) {
      one.lasts += 24 * hour;
      const [first] = one.days;
      one.days = first
        ? [first, { from: hour, order: first.order.toReversed() }, { ...first, from: 3 * hour }]
        : [];
    }
    localStorage.setItem('householdr.tasks', JSON.stringify(copy));
  });
  await open(page);
  await expect(items(page).first()).toContainText(names.at(-1) ?? '');
  expect(await shown()).toEqual(names.toReversed());
});

test('a chore counted from when it was last done says from when it is due', async ({
  page,
  context,
  accounts,
  account,
}) => {
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const daily = { frequency: 'since-last-done', everyCount: 1, everyUnit: 'days' };
  await accounts.addTask(id, { name: 'Laundry', duration: 20, ...daily });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/plan`);
  await page.getByRole('checkbox', { name: /^Done: Laundry/ }).click();
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(1);
  await turnOn(page);
  await lose(page, context);
  // Due tomorrow, which on a Sunday is next week.
  const tomorrow = Temporal.Now.plainDateISO('Europe/Brussels').add({ days: 1 });
  const inThisWeek = tomorrow.dayOfWeek !== 1;
  await expect(items(page)).toHaveCount(inThisWeek ? 2 : 1);
  if (inThisWeek) {
    const from = `Due from ${tomorrow.toLocaleString('en-BE', { weekday: 'long' })}`;
    await expect(items(page).first()).toContainText(from);
    await expect(page.getByText(/^Any day until/)).toHaveCount(0);
  }
  await expect(items(page).last()).toContainText('Done');
});

test('after another language was chosen, the whole page is in it', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}, testInfo) => {
  await forceFlags(context, baseURL, { ...flags, 'choose-language': true });
  const id = await household(accounts, account.email, `${testInfo.testId}-alex@example.org`);
  await signIn(page, account, `/households/${id}`);
  await turnOn(page);
  await page.goto('/account/language');
  await page.getByLabel('Your language').selectOption({ label: 'Nederlands' });
  await page.getByRole('button', { name: 'Save your language and country' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  // Old enough for a new one, now in Dutch. The page kept in Dutch waits until the app is closed.
  await page.evaluate(() => {
    const copy = JSON.parse(localStorage.getItem('householdr.tasks') ?? '') as object;
    localStorage.setItem('householdr.tasks', JSON.stringify({ ...copy, at: 1 }));
  });
  await page.goto('/account');
  await expect
    .poll(async () => (await stored(page))['householdr.tasks'] ?? '')
    .toContain('"language":"nl"');
  await expect
    .poll(() => page.evaluate(async () => Boolean(await caches.match('/not-connected.nl.html'))))
    .toBe(true);
  await context.setOffline(true);
  await open(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Je hebt geen verbinding');
  await expect(page).toHaveTitle('Je hebt geen verbinding · Householdr');
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(/^Je taken zoals ze waren op /);
  await expect(page.getByRole('link', { name: 'Opnieuw proberen' })).toBeVisible();
  await expect(items(page)).toHaveCount(2);
});

test('without the flag, the page without a connection doesn’t offer it', async ({
  page,
  context,
  baseURL,
}) => {
  await forceFlags(context, baseURL, { ...flags, 'offline-tasks': false });
  await page.goto('/sign-in');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await context.setOffline(true);
  await open(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(offline);
  await expect(page.getByRole('link', { name: 'Try again' })).toBeVisible();
  await expect(page.getByText(offer)).toBeHidden();
});

test('signing out removes it, and asks first while something isn’t sent', async ({
  page,
  context,
  accounts,
  account,
}, testInfo) => {
  const id = await household(accounts, account.email, `${testInfo.testId}-alex@example.org`);
  await signIn(page, account, `/households/${id}`);
  await turnOn(page);
  await lose(page, context);
  await box(page, 'Dishes').check();
  // The app can be opened, but what was ticked can't be sent.
  await page.route('**/kept-tasks', (route) => route.abort());
  await context.setOffline(false);
  const questions: string[] = [];
  page.once('dialog', async (dialog) => {
    questions.push(dialog.message());
    await dialog.dismiss();
  });
  const leave = async () => {
    await page.goto('/account');
    const bar = await openBarMenu(page);
    await bar.getByRole('button', { name: 'Sign out', exact: true }).click();
  };
  await leave();
  await expect.poll(() => questions.length).toBe(1);
  expect(questions[0]).toContain('that aren’t sent yet');
  expect(await keys(page)).toEqual(ticked);
  await expect(page).toHaveURL('/account');

  page.once('dialog', (dialog) => dialog.accept());
  await leave();
  await expect(page).toHaveURL(/\/sign-in/);
  expect(await keys(page)).toEqual([]);
});

test('signing out without a connection removes it, and says so to whoever is still signed in', async ({
  page,
  context,
  accounts,
  account,
}, testInfo) => {
  const id = await household(accounts, account.email, `${testInfo.testId}-alex@example.org`);
  await signIn(page, account, `/households/${id}`);
  await turnOn(page);
  await context.setOffline(true);
  const bar = await openBarMenu(page);
  await bar.getByRole('button', { name: 'Sign out', exact: true }).click();
  const said = bar.getByRole('alert');
  await expect(said).toContainText('There was no connection, so you’re still signed in here.');
  await expect(said).toContainText('Your tasks are gone from this device until you open the app');
  await expect(said).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
  expect(await keys(page)).toEqual([]);
  await open(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(offline);
  await expect(items(page)).toHaveCount(0);

  // Still signed in, so they are kept again.
  await context.setOffline(false);
  await page.goto('/account');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your account');
  await copied(page);
});

test('once the session ended, names go and ids wait for the same person only', async ({
  page,
  context,
  accounts,
  account,
}, testInfo) => {
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  const id = await household(accounts, account.email, alex.email);
  const tickAndEnd = async () => {
    await turnOn(page);
    await lose(page, context);
    await box(page, 'Dishes').check();
    await context.setOffline(false);
    // As when it was signed out from another device.
    await context.clearCookies({ name: /session/ });
    await page.goto('/sign-in');
    await expect.poll(() => keys(page)).toEqual(['householdr.ticked']);
    const left = (await stored(page))['householdr.ticked'] ?? '';
    for (const name of ['Dishes', 'Ash Lane', 'Robin']) expect(left).not.toContain(name);
  };
  await signIn(page, account, `/households/${id}`);
  await tickAndEnd();

  // Someone else signs in: nothing of it is left, and nothing is marked done.
  await signIn(page, alex, `/households/${id}`);
  await expect.poll(() => keys(page)).toEqual([]);
  await signOut(page);

  await signIn(page, account, `/households/${id}`);
  await tickAndEnd();
  await signIn(page, account, `/households/${id}`);
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
  // Signed in anew, they choose anew.
  await expect.poll(() => keys(page)).toEqual([]);
});

test('it shows for three days, whatever the clock says, and what was ticked still goes', async ({
  page,
  context,
  accounts,
  account,
}, testInfo) => {
  const id = await household(accounts, account.email, `${testInfo.testId}-alex@example.org`);
  await signIn(page, account, `/households/${id}`);
  await turnOn(page);
  await lose(page, context);
  await box(page, 'Dishes').check();

  /** Has the copy be made `hours` ago, by the device's clock, in a week with days left. */
  const madeAgo = (hours: number, weekEnds = 24 * 7) =>
    page.evaluate(
      ([ago = 0, ends = 0]) => {
        const hour = 60 * 60 * 1000;
        const copy = JSON.parse(localStorage.getItem('householdr.tasks') ?? '') as {
          at: number;
          copy: { households: { lasts: number }[] };
        };
        copy.at = Date.now() - ago * hour;
        for (const household of copy.copy.households) household.lasts = ends * hour;
        localStorage.setItem('householdr.tasks', JSON.stringify(copy));
        location.reload();
      },
      [hours, weekEnds],
    );
  await madeAgo(71);
  await expect(items(page)).toHaveCount(2);
  // Set back to before it was made: not shown, and back once the clock is right.
  await madeAgo(-1);
  await expect(page.getByText(old)).toBeVisible();
  await expect(items(page)).toHaveCount(0);
  await madeAgo(1);
  await expect(items(page)).toHaveCount(2);
  // The week ended before the three days did.
  await madeAgo(5, 4);
  await expect(page.getByText(old)).toBeVisible();
  await expect(page.getByText(offer)).toBeHidden();
  await expect(page.getByText('Marked done here and not sent yet: 1.')).toBeVisible();
  await expectAccessible(page, 'a copy that is too old');
  await expect(items(page)).toHaveCount(0);
  // The names are gone, not only out of sight; the ids are still there.
  expect((await stored(page))['householdr.tasks']).not.toContain('Dishes');
  expect(await keys(page)).toEqual(ticked);

  await context.setOffline(false);
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect(page.getByText('Sent and marked done: Dishes.')).toBeVisible();
  await copied(page);
  await lose(page, context);
  await madeAgo(73);
  await expect(page.getByText(old)).toBeVisible();
  await expect(page.getByText(/not sent yet/)).toBeHidden();
  expect((await stored(page))['householdr.tasks']).not.toContain('Vacuum');
});

test('a copy of another release, or storage that is full or refused, does no harm', async ({
  page,
  context,
  accounts,
  account,
}, testInfo) => {
  const id = await household(accounts, account.email, `${testInfo.testId}-alex@example.org`);
  await signIn(page, account, `/households/${id}`);
  await turnOn(page);
  await lose(page, context);
  // Full: the box goes back, and says so.
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
  await box(page, 'Dishes').click();
  await expect(box(page, 'Dishes')).not.toBeChecked();
  await expect(items(page).filter({ hasText: 'Dishes' })).toContainText('couldn’t keep that');

  // Of another form: nothing shows, until the app replaces it.
  await open(page);
  for (const other of ['{"form":2,"copy":{"tasks":[]}}', 'not even JSON']) {
    await expect(page.getByText(other === 'not even JSON' ? offer : /Your tasks as/)).toBeVisible();
    await page.evaluate((value) => {
      localStorage.setItem('householdr.tasks', value);
      setTimeout(() => {
        location.reload();
      });
    }, other);
    await expect(page.getByText(offer)).toBeVisible();
    await expect(items(page)).toHaveCount(0);
  }
  await context.setOffline(false);
  await page.goto(`/households/${id}/plan`);
  await copied(page);

  // Refused altogether, as in some private windows: the app works as if nothing was chosen.
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  await context.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('refused', 'SecurityError');
      },
    });
  });
  await page.goto(`/households/${id}/plan`);
  await expect(page.getByRole('checkbox', { name: /^Done: Dishes, / })).toBeVisible();
  await lose(page, context);
  await expect(page.getByText(offer)).toBeVisible();
  expect(errors).toEqual([]);
});

test('what is ticked on an open plan stays when it is closed, and two tabs send it once', async ({
  page,
  context,
  accounts,
  account,
}, testInfo) => {
  const id = await household(accounts, account.email, `${testInfo.testId}-alex@example.org`);
  await signIn(page, account, `/households/${id}`);
  await turnOn(page);
  const plan = `/households/${id}/plan`;
  await page.goto(plan);
  const second = await context.newPage();
  await second.goto('/account');
  await context.setOffline(true);
  await page.getByRole('checkbox', { name: /^Done: Dishes, / }).click();
  await expect(page.getByText('It’s kept on this device until it is.')).toBeVisible();
  expect(await keys(page)).toEqual(ticked);
  // Taken back and ticked again.
  await page.getByRole('checkbox', { name: /^Done: Dishes, / }).click();
  await expect.poll(() => keys(page)).toEqual(['householdr.tasks']);
  await page.getByRole('checkbox', { name: /^Done: Dishes, / }).click();
  await expect.poll(() => keys(page)).toEqual(ticked);

  // Leaving asks nothing: a question would stop it here.
  const asked: string[] = [];
  page.on('dialog', (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await open(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(offline);
  await expect(box(page, 'Dishes')).toBeChecked();
  expect(asked).toEqual([]);

  await context.setOffline(false);
  await page.goto(plan);
  // When the other tab sent it first, it is folded under "Done" already.
  const sent = page.getByRole('checkbox', { name: /^Done: Dishes, /, includeHidden: true });
  await expect(sent).toBeChecked();
  await expect.poll(() => keys(second)).toEqual(['householdr.tasks']);
  // Neither says that it went wrong.
  for (const tab of [page, second]) {
    await expect(tab.getByText(/is done already|isn’t yours|isn’t there/)).toHaveCount(0);
  }
});

test('a task that someone else did meanwhile stays theirs, and the app says so', async ({
  page,
  context,
  browser,
  accounts,
  account,
}, testInfo) => {
  const alex = { email: `${testInfo.testId}-alex@example.org`, password: account.password };
  const id = await household(accounts, account.email, alex.email);
  await signIn(page, account, `/households/${id}`);
  await turnOn(page);
  await lose(page, context);
  await box(page, 'Dishes').check();
  const device = await deviceOf(browser, 'alex', flags);
  try {
    const other = await device.newPage();
    await signIn(other, alex, `/households/${id}`);
    await other.goto(`/households/${id}/plan`);
    const week = other.getByRole('region', { name: /^This week: / });
    await unfold(week.getByRole('region', { name: 'Robin' }));
    const item = week.getByRole('listitem').filter({ hasText: 'Dishes' });
    await toggleChoices(item);
    await item.getByText('Someone did it?').click();
    await item.getByRole('checkbox', { name: 'Robin' }).uncheck();
    await item.getByRole('checkbox', { name: 'Alex (you)' }).check();
    await item.getByRole('button', { name: /^Mark as done: Dishes, / }).click();
    await expect(other.getByText(/Done today .*by you/)).toHaveCount(1);
  } finally {
    await device.close();
  }
  await context.setOffline(false);
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect(page.getByText('Dishes is done already, by Alex.')).toBeVisible();
  await lose(page, context);
  await expect(items(page)).toHaveCount(1);
});

test('signing out to use another account does the same as elsewhere', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}, testInfo) => {
  await forceFlags(context, baseURL, { ...flags, 'access-keys': true, 'allow-assistants': true });
  const id = await household(accounts, account.email, `${testInfo.testId}-alex@example.org`);
  await signIn(page, account, `/households/${id}`);
  await turnOn(page);
  await context.route('**/kept-tasks', (route) => route.abort());
  await lose(page, context);
  await box(page, 'Dishes').check();
  await context.setOffline(false);
  const asks = {
    response_type: 'code',
    client_id: 'https://chatgpt.com/oauth/client.json',
    redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
    code_challenge: 'a'.repeat(43),
    code_challenge_method: 'S256',
    state: 'theirs',
  };
  await page.goto(`/allow?${new URLSearchParams(asks).toString()}`);
  const other = page.getByRole('button', { name: 'Sign out and use another account' });

  // It asks about what isn't sent yet, and staying keeps it.
  const questions: string[] = [];
  page.once('dialog', async (dialog) => {
    questions.push(dialog.message());
    await dialog.dismiss();
  });
  await other.click();
  await expect.poll(() => questions).toEqual([expect.stringContaining('aren’t sent yet')]);
  await expect(page).toHaveURL(/\/allow\?/);
  expect(await keys(page)).toEqual(ticked);

  // Going on removes everything at once, also when the signing out has to be done again.
  await context.setOffline(true);
  page.once('dialog', (dialog) => dialog.accept());
  await other.click();
  await expect(page.getByRole('alert')).toContainText('you’re still signed in here');
  expect(await keys(page)).toEqual([]);
  await context.setOffline(false);
  await other.click();
  await expect(page).toHaveURL('/sign-in?next=allow');
});

test('an answer still on its way when someone signs out stores nothing', async ({
  page,
  context,
  accounts,
  account,
}, testInfo) => {
  const id = await household(accounts, account.email, `${testInfo.testId}-alex@example.org`);
  await signIn(page, account, `/households/${id}`);
  await turnOn(page);
  // Another tab asks for a new copy, and its answer waits.
  const second = await context.newPage();
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  let answered = false;
  await second.route('**/kept-tasks', async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
    answered = true;
  });
  await second.addInitScript(() => {
    // Old enough for a new one.
    const copy = JSON.parse(localStorage.getItem('householdr.tasks') ?? 'null') as object | null;
    if (copy) localStorage.setItem('householdr.tasks', JSON.stringify({ ...copy, at: 1 }));
  });
  const asked = second.waitForRequest('**/kept-tasks');
  await second.goto('/account');
  await asked;
  await signOut(page);
  expect(await keys(page)).toEqual([]);
  answer();
  await expect.poll(() => answered).toBe(true);
  await second.waitForTimeout(200);
  expect(await keys(second)).toEqual([]);
});

test('a child in two households has each folded under its name, until a second child is on the device', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}, testInfo) => {
  const kim = { email: `${testInfo.testId}-kim@example.org`, password: account.password };
  await accounts.addSecondFactor(account.email);
  await accounts.add(kim);
  for (const [name, task] of [
    ['Ash Lane', 'Dishes'],
    ['Birch Road', 'Vacuum'],
  ] as const) {
    const id = await accounts.addHousehold(account.email, name);
    await accounts.addMember(kim.email, id, 'Kim', 'child');
    await accounts.setShare(id, account.email, 0);
    await accounts.addTask(id, { name: task, duration: 20, frequency: 'weekly' });
    await accounts.publishThisWeek(id);
  }
  await signIn(page, kim, '/');
  await turnOn(page);
  await lose(page, context);
  await expect(page.getByText('Birch Road')).toBeVisible();
  for (const task of ['Dishes', 'Vacuum']) await expect(box(page, task)).toBeHidden();
  // With the keyboard, as any disclosure.
  await page.locator('summary').filter({ hasText: 'Ash Lane' }).press('Enter');
  await expect(box(page, 'Dishes')).toBeVisible();
  // Another tab ticks something: what is open stays open, with the focus.
  await box(page, 'Dishes').focus();
  await page.evaluate(() => dispatchEvent(new StorageEvent('storage')));
  await expect(box(page, 'Dishes')).toBeFocused();
  await expect(box(page, 'Vacuum')).toBeHidden();
  await expectAccessible(page, 'two households');

  // The week of one of them is over while the page stays open: its name leaves the page too.
  await page.evaluate(() => {
    const kept = JSON.parse(localStorage.getItem('householdr.tasks') ?? '') as {
      copy: { households: { name: string; lasts: number }[] };
    };
    for (const one of kept.copy.households) if (one.name === 'Birch Road') one.lasts = 1;
    localStorage.setItem('householdr.tasks', JSON.stringify(kept));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByText('Birch Road')).toHaveCount(0);
  await expect(page.getByText('Ash Lane')).toBeVisible();
  expect((await stored(page))['householdr.tasks']).not.toContain('Birch Road');

  await context.setOffline(false);
  // Any child left on the device: whose it is, only the server can read.
  const url = (baseURL ?? '').replace(/^http:/, 'https:');
  await context.addCookies([{ name: restingCookie, value: 'another-child', url, secure: true }]);
  await page.goto('/account');
  await expect.poll(() => keys(page)).toEqual([]);
  await openSetting(page, setting);
  await expect(page.getByText(/^Several children use this device/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Keep my tasks here' })).toHaveCount(0);
});

test('a child’s task that a head approves says so, once sent and on the page without a connection', async ({
  page,
  context,
  baseURL,
  browser,
  accounts,
  account,
}, testInfo) => {
  const approving = { ...flags, 'child-approval': true };
  await forceFlags(context, baseURL, approving);
  await accounts.addSecondFactor(account.email);
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  const kim = { email: `${testInfo.testId}-kim@example.org`, password: account.password };
  await accounts.add(kim);
  await accounts.addMember(kim.email, id, 'Kim', 'child');
  await accounts.setShare(id, account.email, 0);
  await accounts.addTask(id, { name: 'Dishes', duration: 20, frequency: 'weekly' });
  await accounts.publishThisWeek(id);
  await signIn(page, account, `/households/${id}`);
  await page.goto(`/households/${id}/approvals`);
  await page.getByRole('button', { name: 'Turn on approval for Kim' }).click();
  await expect(page.getByRole('status')).toHaveText('Approval is on for Kim.');
  const device = await deviceOf(browser, 'kim', approving);
  try {
    const child = await device.newPage();
    await signIn(child, kim, `/households/${id}`);
    await turnOn(child);
    await lose(child, device);
    await box(child, 'Dishes').check();
    await device.setOffline(false);
    await child.getByRole('link', { name: 'Try again' }).click();
    const waits = 'This counts once a head approves it.';
    await expect(child.getByText(`Sent and marked done: Dishes. ${waits}`)).toBeVisible();
    await lose(child, device);
    await expect(items(child)).toContainText(waits);
  } finally {
    await device.close();
  }
});

test('without a plan this week it says that there is nothing', async ({
  page,
  context,
  accounts,
  account,
}) => {
  const id = await accounts.addHousehold(account.email, 'Ash Lane');
  await signIn(page, account, `/households/${id}`);
  await turnOn(page);
  await lose(page, context);
  // In the household's own time, and with no year (ADR-0049 §9).
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(
    /^Your tasks as they were on \w+,? \d+ \w+ at \d\d:\d\d$/,
  );
  await expect(page.getByText('There are no tasks for you this week.')).toBeVisible();
  await expect(page.getByText(/What you tick here/)).toHaveCount(0);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the account page says that it can’t keep tasks, with nothing to turn on', async ({
    page,
    account,
  }) => {
    await signIn(page, account, '/');
    await page.goto('/account');
    await page.locator('summary').filter({ hasText: setting }).click();
    // Playwright's text locators skip what is inside <noscript> (TEST-3 exception).
    await expect(
      page.locator('noscript p', { hasText: 'Keeping your tasks needs JavaScript' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Keep my tasks here' })).toHaveCount(0);
  });
});
