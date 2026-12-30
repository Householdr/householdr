import { buildDataExport, type JobQueue } from '@householdr/application';
import {
  currentSession,
  makeCalendarAddress,
  restingCookie,
  signInWithPassword,
} from '@householdr/auth';
import { managedTestAccount } from '@householdr/application/testing';
import {
  createTestAccount,
  startTestQueue,
  testSessionOf,
  testSignInContext,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';
import { GET } from './export/+server';

// The account page maps the account's own details to the page and its form to the use case
// (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
vi.mock('#lib/server/auth.js', () => ({
  authContext: () => Promise.resolve({ ...test.context, queue, terms: null }),
}));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const on = { 'sign-in': true, onboarding: false };

/** A signed-in account of its own, and its address. */
const signedIn = async () => {
  const email = `robin-${crypto.randomUUID()}@example.org`;
  const password = 'correct horse battery staple';
  await createTestAccount(test.context.auth, { email, password });
  const result = await signInWithPassword(
    test.context,
    { email, password },
    { address: '192.0.2.1', userAgent: null },
  );
  if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
  const cookie = result.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`);
  const now = () => currentSession(test.context.auth, new Headers({ cookie: cookie.join('; ') }));
  const { session } = await now();
  if (!session) throw new Error('No session');
  return { session, email, keeps: async () => (await now()).session?.keepsTasks };
};

/** What the route does, or the status or redirect it ends in. */
const outcome = async <T>(work: () => Promise<T>) => {
  try {
    const result = await work();
    return isActionFailure(result) ? { status: result.status, data: result.data } : result;
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return thrown.location;
    throw thrown;
  }
};

const opened = (locals: object, search = '', kept: Record<string, string> = {}) => {
  const url = new URL(`https://householdr.example.org/account${search}`);
  const cookies = { get: (name: string) => kept[name] };
  return outcome(() => load({ cookies, locals, url } as unknown as Parameters<typeof load>[0]));
};

const named = (locals: object, fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  const request = new Request('https://householdr.example.org/account', { method: 'POST', body });
  return outcome(() =>
    actions.name({ locals, request } as unknown as Parameters<typeof actions.name>[0]),
  );
};

describe('light or dark (ADR-0011 §3)', () => {
  const name = '__Host-householdr.theme';
  const options = { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 31_536_000 };
  const choose = async (locals: object, theme: string) => {
    const body = new FormData();
    body.set('theme', theme);
    const request = new Request('https://householdr.example.org/account', { method: 'POST', body });
    const cookies = { set: vi.fn(), delete: vi.fn() };
    const event = { cookies, locals, request };
    const result = await outcome(() =>
      actions.theme(event as unknown as Parameters<typeof actions.theme>[0]),
    );
    return { result, cookies };
  };

  it('is kept for this browser, and shown on the page that comes anew', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    expect(await opened(locals)).toMatchObject({ theme: 'system', themeSaved: false });
    const dark = await choose(locals, 'dark');
    expect(dark.result).toBe('/account?theme=saved');
    expect(dark.cookies.set).toHaveBeenCalledExactlyOnceWith(name, 'dark', options);
    expect(await opened(locals, '?theme=saved', { [name]: 'dark' })).toMatchObject({
      theme: 'dark',
      themeSaved: true,
    });
    // Following the device keeps nothing.
    const system = await choose(locals, 'system');
    expect(system.result).toBe('/account?theme=saved');
    expect(system.cookies.set).not.toHaveBeenCalled();
    expect(system.cookies.delete).toHaveBeenCalledExactlyOnceWith(name, options);
  });

  it('is one of the three, for someone signed in', async () => {
    const { session } = await signedIn();
    const refused = [
      await choose({ flags: on, session }, 'pink'),
      await choose({ flags: on, session: null }, 'dark'),
    ];
    expect(refused.map(({ result }) => result)).toEqual([400, '/sign-in']);
    for (const { cookies } of refused) expect(cookies.set).not.toHaveBeenCalled();
  });
});

describe('the language and country (ADR-0016 §2)', () => {
  it('are there with their page’s flag only (CODE-20)', async () => {
    const { session } = await signedIn();
    const offered = { ...on, 'choose-language': true };
    expect(await opened({ flags: offered, session })).toMatchObject({
      culture: { language: 'en', country: 'BE' },
    });
    expect(await opened({ flags: on, session })).toMatchObject({ culture: null });
  });
});

/** What the page has of keeping tasks on this device, while that isn't released. */
const tasksOff = { keepsTasks: null, tasksDevice: { shared: false, days: 3 }, tasksSaved: false };

describe('keeping their tasks on this device (ADR-0050 §1)', () => {
  const released = { ...on, 'offline-tasks': true };
  const choose = (locals: object, keep: string, kept: Record<string, string> = {}) => {
    const body = new FormData();
    body.set('keep', keep);
    const request = new Request('https://householdr.example.org/account', { method: 'POST', body });
    const cookies = { get: (name: string) => kept[name] };
    const event = { cookies, locals, request };
    return outcome(() =>
      actions.keepTasks(event as unknown as Parameters<typeof actions.keepTasks>[0]),
    );
  };

  it('is off until they turn it on, and is for this session', async () => {
    const { session, keeps } = await signedIn();
    const locals = { flags: released, session };
    expect(await opened(locals)).toMatchObject({ keepsTasks: false });
    expect(await choose(locals, 'on')).toBe('/account?tasks=saved');
    expect(await keeps()).toBe(true);
    expect(await choose(locals, 'off')).toBe('/account?tasks=saved');
    expect(await keeps()).toBe(false);
  });

  it('can’t be turned on where several children use the device, before its release or signed out', async () => {
    const { session, keeps } = await signedIn();
    const shared = { [restingCookie]: 'children' };
    const locals = { flags: released, session };
    expect(await opened(locals, '', shared)).toMatchObject({ tasksDevice: { shared: true } });
    expect([
      await choose(locals, 'on', shared),
      await choose({ flags: on, session }, 'on'),
      await choose({ flags: released, session: null }, 'on'),
    ]).toEqual([403, 404, '/sign-in']);
    expect(await keeps()).toBe(false);
  });
});

describe('the account page (ADR-0012 §6)', () => {
  it('shows the name and e-mail address, saves a corrected name, and shows it', async () => {
    const { session, email } = await signedIn();
    const locals = { flags: on, session };
    expect(await opened(locals)).toEqual({
      details: { name: 'Robin', email, version: 1 },
      culture: null,
      nameSaved: false,
      theme: 'system',
      themeSaved: false,
      ...tasksOff,
      dataExport: { state: 'none', confirm: false },
      dataOpen: false,
      calendar: null,
      waitDays: null,
      formerHouseholds: 0,
      mayStart: false,
      privacy: null,
      accessibility: null,
    });
    expect(await named(locals, { name: 'Robin Peeters', version: '1' })).toBe(
      '/account?name=saved',
    );
    expect(await opened(locals, '?name=saved')).toMatchObject({ nameSaved: true });
    expect(await opened(locals)).toEqual({
      details: { name: 'Robin Peeters', email, version: 2 },
      culture: null,
      nameSaved: false,
      theme: 'system',
      themeSaved: false,
      ...tasksOff,
      dataExport: { state: 'none', confirm: false },
      dataOpen: false,
      calendar: null,
      waitDays: null,
      formerHouseholds: 0,
      mayStart: false,
      privacy: null,
      accessibility: null,
    });
  });

  it('links to the instance’s privacy policy and accessibility statement, where it has them (ADR-0011 §9, ADR-0021 §5, clarification)', async () => {
    const { session } = await signedIn();
    vi.stubEnv('PRIVACY_URL', 'https://householdr.example.org/privacy');
    vi.stubEnv('ACCESSIBILITY_URL', 'https://householdr.example.org/accessibility');
    expect(await opened({ flags: on, session })).toMatchObject({
      privacy: 'https://householdr.example.org/privacy',
      accessibility: 'https://householdr.example.org/accessibility',
    });
    vi.unstubAllEnvs();
  });

  it('links to starting a household, not for a child, nor while the flag is off (ADR-0010 §1, CODE-20)', async () => {
    const { db, auth } = test.context;
    const { session } = await signedIn();
    const flags = { ...on, onboarding: true };
    expect(await opened({ flags, session })).toMatchObject({ mayStart: true });
    expect(await opened({ flags: on, session })).toMatchObject({ mayStart: false });
    const child = await testSessionOf(auth, await managedTestAccount(db));
    expect(await opened({ flags, session: child.session })).toMatchObject({ mayStart: false });
  });

  it('keeps what was typed when the name is refused', async () => {
    const { session } = await signedIn();
    expect(await named({ flags: on, session }, { name: ' ', version: '1' })).toEqual({
      status: 400,
      data: { values: { name: ' ', version: 1 }, invalid: true },
    });
  });

  it('keeps the name typed at the current version, and shows the name now, after a conflict', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    await named(locals, { name: 'Rob', version: '1' });
    expect(await named(locals, { name: 'Robbie', version: '1' })).toEqual({
      status: 409,
      data: { values: { name: 'Robbie', version: 2 }, conflict: 'Rob' },
    });
  });

  it('sends whoever isn’t signed in to sign in', async () => {
    expect(await opened({ flags: on, session: null })).toBe('/sign-in');
    expect(await named({ flags: on, session: null }, { name: 'Rob', version: '1' })).toBe(
      '/sign-in',
    );
  });

  it('doesn’t exist without sign-in (CODE-20)', async () => {
    const flags = { 'sign-in': false };
    const { session } = await signedIn();
    expect(await opened({ flags, session })).toBe(404);
    expect(await named({ flags, session }, { name: 'Rob', version: '1' })).toBe(404);
  });
});

describe('Download my data on the account page (ADR-0012 §6, clarification)', () => {
  const asked = (locals: object) =>
    outcome(() => actions.export({ locals } as unknown as Parameters<typeof actions.export>[0]));
  const download = (locals: object, site?: string) => {
    const request = new Request('https://householdr.example.org/account/export', {
      headers: site === undefined ? {} : { 'sec-fetch-site': site },
    });
    return outcome(async () => GET({ locals, request } as unknown as Parameters<typeof GET>[0]));
  };
  /** Builds the export the account asked for, as the worker does. */
  const built = async (account: string) => {
    const { rows } = await test.context.db.$client.query<{ id: string }>(
      'select id from auth.data_exports where account_id = $1',
      [account],
    );
    const [row] = rows;
    if (!row) throw new Error('No export');
    await buildDataExport({ ...test.context, queue, templateName: (key) => key }, row.id);
  };

  it('is asked for, prepared, downloaded as a file no cache keeps, and can be asked for again', async () => {
    const { session, email } = await signedIn();
    const locals = { flags: on, session };
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'none' } });
    expect(await download(locals)).toBe('/account?data');
    expect(await asked(locals)).toEqual({ exportLater: false });
    // Again, as from another device: there is one already.
    expect(await asked(locals)).toEqual({ exportLater: false });
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'preparing' } });
    expect(await download(locals)).toBe('/account?data');

    await built(session.accountId);
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'ready' } });
    const response = await download(locals);
    if (!(response instanceof Response)) throw new Error('No file');
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="householdr-data.json"',
    );
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({ account: { name: 'Robin', email } });
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'downloaded' } });
  });

  it('asks to confirm it’s them after an old sign-in, to ask for it and to download it (ADR-0010 §6)', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    /** Moves the session's sign-in to `minutes` ago, by the context's clock. */
    const signedInAgo = async (minutes: number) => {
      const at = new Date(test.context.clock.now().subtract({ minutes }).epochMilliseconds);
      await test.context.db.$client.query(
        'update auth.sessions set created_at = $1 where id = $2',
        [at, session.id],
      );
    };
    await signedInAgo(11);
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'none', confirm: true } });
    expect(await asked(locals)).toBe('/account?data');
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'none' } });

    await signedInAgo(9);
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'none', confirm: false } });
    expect(await asked(locals)).toEqual({ exportLater: false });
    await built(session.accountId);

    await signedInAgo(11);
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'ready', confirm: true } });
    expect(await download(locals)).toBe('/account?data');
    // It doesn't count as downloaded.
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'ready' } });
    await signedInAgo(9);
    expect(await download(locals)).toBeInstanceOf(Response);
  });

  it('is downloaded by same-origin requests only (ADR-0017 §4)', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    await asked(locals);
    await built(session.accountId);
    for (const site of ['cross-site', 'same-site']) {
      expect(await download(locals, site)).toBe(403);
    }
    // Refused before it counts as downloaded.
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'ready' } });
    for (const site of ['same-origin', 'none', undefined]) {
      expect(await download(locals, site)).toBeInstanceOf(Response);
    }
  });

  it('gives nobody another account’s', async () => {
    const { session } = await signedIn();
    await asked({ flags: on, session });
    await built(session.accountId);
    const other = await signedIn();
    expect(await download({ flags: on, session: other.session })).toBe('/account?data');
    expect(await opened({ flags: on, session: other.session })).toMatchObject({
      dataExport: { state: 'none' },
    });
  });

  it('says to try later once the account has asked too often (ADR-0017 §5)', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    for (let time = 0; time < 3; time++) {
      await asked(locals);
      await built(session.accountId);
      await download(locals);
    }
    expect(await asked(locals)).toEqual({ status: 429, data: { exportLater: true } });
  });

  it('sends whoever isn’t signed in to sign in', async () => {
    const locals = { flags: on, session: null };
    expect(await asked(locals)).toBe('/sign-in');
    expect(await download(locals)).toBe('/sign-in');
  });

  it('doesn’t exist without sign-in (CODE-20)', async () => {
    const { session } = await signedIn();
    const locals = { flags: { 'sign-in': false }, session };
    expect(await asked(locals)).toBe(404);
    expect(await download(locals)).toBe(404);
  });
});

describe('the address of the member’s own calendar (ADR-0041)', () => {
  it('is there with its page’s flag only (CODE-20), not for a child', async () => {
    const { db, auth } = test.context;
    const flags = { ...on, 'calendar-address': true };
    const { session } = await signedIn();
    expect(await opened({ flags, session })).toMatchObject({ calendar: { madeOn: null } });
    await makeCalendarAddress(test.context, session);
    expect(await opened({ flags, session })).toMatchObject({ calendar: { madeOn: '2026-10-08' } });
    expect(await opened({ flags: on, session })).toMatchObject({ calendar: null });
    const child = await testSessionOf(auth, await managedTestAccount(db));
    expect(await opened({ flags, session: child.session })).toMatchObject({ calendar: null });
  });
});
