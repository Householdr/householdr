import { managedTestAccount } from '@householdr/application/testing';
import {
  currentSession,
  restingCookie,
  sessionCookie,
  type Cookie,
  type Session,
} from '@householdr/auth';
import { createTestAccount, testSessionOf, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mayChangeChild } from '#lib/server/children-on-device.js';
import { startSession } from '#lib/server/client.js';
import { load as notificationSettings } from '../notification-settings/+page.server';
import { load as security } from '../security/+page.server';
import { load as signedIn } from '../signed-in/+page.server';
import { load as signInPage } from '../sign-in/+page.server';
import { actions, load } from './+page.server';

// Changing to another child on a device (ADR-0010 §7, clarification): the page and its action map
// what `auth` answers to cookies, redirects and errors (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const released = { 'sign-in': true, 'children-accounts': true };

/** A browser with its cookies, which signs in as the app does. */
class Browser {
  readonly jar = new Map<string, string>();
  session: Session | null = null;

  locals(flags: object = released) {
    return { flags, session: this.session } as App.Locals;
  }

  event(path: string, fields: Record<string, string> = {}, flags: object = released) {
    const url = new URL(path, 'https://householdr.example.org');
    const body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.set(name, value);
    return {
      ...{ locals: this.locals(flags), url },
      request: new Request(url, { method: 'POST', body }),
      cookies: {
        get: (name: string) => this.jar.get(name),
        set: (name: string, value: string) => this.jar.set(name, value),
      },
      // Each route's own event type names its route; these take what any of them reads.
    } as never;
  }

  async signIn(accountId: string) {
    const { headers } = await testSessionOf(test.context.auth, accountId);
    const [, value = ''] = (headers.get('cookie') ?? '').split('=');
    const started: Cookie[] = [
      { name: sessionCookie, value: decodeURIComponent(value), options: { path: '/' } },
    ];
    await startSession(this.event('/'), test.context, started, { browser: 'a-browser' });
    await this.request();
  }

  /** As if whoever is signed in signed out. */
  nobody() {
    this.jar.delete(sessionCookie);
    this.session = null;
  }

  account = () => this.session?.accountId;

  /** What the next request finds: who its cookie signs in. */
  async request() {
    const cookie = `${sessionCookie}=${encodeURIComponent(this.jar.get(sessionCookie) ?? '')}`;
    const { session } = await currentSession(test.context.auth, new Headers({ cookie }));
    this.session = session;
  }
}

const outcome = async (answer: () => unknown): Promise<unknown> => {
  try {
    const result = await answer();
    return isActionFailure(result) ? result.status : result;
  } catch (thrown) {
    if (isRedirect(thrown)) return thrown.location;
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** A browser two children use: the second one now. */
const shared = async () => {
  const browser = new Browser();
  const [mia, kim] = [
    await managedTestAccount(test.context.db),
    await managedTestAccount(test.context.db),
  ];
  await browser.signIn(mia);
  await browser.signIn(kim);
  return { browser, mia, kim };
};

/** The children the page or the sign-in page offers. */
const offered = async (browser: Browser, page: 'change' | 'sign-in') => {
  const data = await outcome(() =>
    page === 'change'
      ? load(browser.event('/change-child'))
      : signInPage(browser.event('/sign-in')),
  );
  const { resting, children } = data as Record<string, { id: string; name: string }[] | undefined>;
  return resting ?? children ?? [];
};

describe('the page to change to another child (ADR-0010 §7, clarification)', () => {
  it('names who uses the device and who rests, and a tap changes them', async () => {
    const { browser, mia, kim } = await shared();
    expect(await outcome(() => load(browser.event('/change-child')))).toMatchObject({
      using: { name: 'Mia' },
      resting: [{ name: 'Mia' }],
    });
    const [other] = await offered(browser, 'change');
    // Nothing about whose account it is but the name.
    expect(Object.keys(other ?? {})).toEqual(['id', 'name']);
    const tap = browser.event('/change-child', { child: other?.id ?? '' });
    expect(await outcome(() => actions.default(tap))).toBe('/');
    await browser.request();
    expect(browser.account()).toBe(mia);
    const [back] = await offered(browser, 'change');
    await outcome(() => actions.default(browser.event('/change-child', { child: back?.id ?? '' })));
    await browser.request();
    expect(browser.account()).toBe(kim);
  });

  it('says so when the child isn’t signed in here any more', async () => {
    const { browser } = await shared();
    const gone = { child: crypto.randomUUID() };
    expect(await outcome(() => actions.default(browser.event('/change-child', gone)))).toBe(404);
    browser.nobody();
    expect(await outcome(() => actions.default(browser.event('/change-child', gone)))).toBe(
      '/sign-in?child=gone',
    );
    const page = await outcome(() => signInPage(browser.event('/sign-in?child=gone')));
    expect(page).toMatchObject({ childGone: true });
  });

  it('is offered on the sign-in page once nobody is signed in, and not before', async () => {
    const { browser, kim } = await shared();
    expect(await offered(browser, 'sign-in')).toEqual([]);
    // Kim signs out, which leaves Mia.
    browser.nobody();
    const [mia] = await offered(browser, 'sign-in');
    expect(await outcome(() => load(browser.event('/change-child')))).toBe('/sign-in');
    const tap = browser.event('/change-child', { child: mia?.id ?? '' });
    expect(await outcome(() => actions.default(tap))).toBe('/');
    await browser.request();
    expect(browser.account()).not.toBe(kim);
  });

  it('isn’t for an adult on the device, whose sign-in leaves the children there', async () => {
    const { browser } = await shared();
    expect(mayChangeChild(browser.locals())).toBe(true);
    const robin = await createTestAccount(test.context.auth, {
      email: `robin-${crypto.randomUUID()}@example.org`,
      password: 'correct horse battery staple',
    });
    await browser.signIn(robin);
    expect(await outcome(() => load(browser.event('/change-child')))).toBe(404);
    const tap = browser.event('/change-child', { child: crypto.randomUUID() });
    expect(await outcome(() => actions.default(tap))).toBe(403);
    expect(mayChangeChild(browser.locals())).toBe(false);
    browser.nobody();
    expect(await offered(browser, 'sign-in')).toHaveLength(2);
  });

  it('is said on the pages of a child’s own settings only when others use the device', async () => {
    const { browser } = await shared();
    const said = async (flags: object = released) =>
      Promise.all(
        [security, notificationSettings, signedIn].map(async (page) => {
          const data = await outcome(() => page(browser.event('/security', {}, flags)));
          return (data as { shares: boolean }).shares;
        }),
      );
    expect(await said()).toEqual([true, true, true]);
    expect(await said({ 'sign-in': true })).toEqual([false, false, false]);
    const resting = browser.jar.get(restingCookie) ?? '';
    browser.jar.delete(restingCookie);
    expect(await said()).toEqual([false, false, false]);
    // Nor to an adult who signed in there: nobody opens their account with a tap.
    browser.jar.set(restingCookie, resting);
    const robin = await createTestAccount(test.context.auth, {
      email: `robin-${crypto.randomUUID()}@example.org`,
      password: 'correct horse battery staple',
    });
    await browser.signIn(robin);
    expect(await said()).toEqual([false, false, false]);
  });

  it('doesn’t exist while children’s accounts aren’t released (CODE-20)', async () => {
    const { browser, kim } = await shared();
    const [mia] = await offered(browser, 'change');
    const off = { 'sign-in': true, 'children-accounts': false };
    const at = (fields = {}) => browser.event('/change-child', fields, off);
    expect(await outcome(() => load(at()))).toBe(404);
    expect(await outcome(() => actions.default(at({ child: mia?.id ?? '' })))).toBe(404);
    await browser.request();
    expect(browser.account()).toBe(kim);
    expect(mayChangeChild(browser.locals(off))).toBe(false);
    browser.nobody();
    expect(await outcome(() => signInPage(at()))).toMatchObject({ children: [] });
    expect(browser.jar.has(restingCookie)).toBe(true);
  });
});
