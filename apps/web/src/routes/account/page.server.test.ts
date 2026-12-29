import { buildDataExport, createHousehold, type JobQueue } from '@householdr/application';
import { currentSession, signInWithPassword } from '@householdr/auth';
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
  const { session } = await currentSession(
    test.context.auth,
    new Headers({ cookie: cookie.join('; ') }),
  );
  if (!session) throw new Error('No session');
  return { session, email };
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
  const offered = { ...on, 'choose-language': true };
  const choose = async (locals: object, fields: Record<string, string>) => {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.set(key, value);
    const request = new Request('https://householdr.example.org/account', { method: 'POST', body });
    const set = vi.fn();
    const event = { cookies: { set }, locals, request };
    const result = await outcome(() =>
      actions.culture(event as unknown as Parameters<typeof actions.culture>[0]),
    );
    return { result, set };
  };

  it('are saved, kept for this browser, and shown on the page that comes anew', async () => {
    const { session } = await signedIn();
    const locals = { flags: offered, session };
    expect(await opened(locals)).toMatchObject({
      culture: { language: 'en', country: 'BE' },
      cultureSaved: false,
      nameSaved: false,
    });
    const { result, set } = await choose(locals, { language: 'nl', country: 'NL', version: '1' });
    expect(result).toBe('/account?language=saved');
    expect(set).toHaveBeenCalledExactlyOnceWith('__Host-householdr.language', 'nl', {
      ...{ path: '/', httpOnly: true, secure: true, sameSite: 'lax' },
      maxAge: 31_536_000,
    });
    expect(await opened(locals, '?language=saved')).toMatchObject({
      culture: { language: 'nl', country: 'NL' },
      cultureSaved: true,
    });
  });

  it('stay chosen when they aren’t saved, with what they are now after a conflict', async () => {
    const { session } = await signedIn();
    const locals = { flags: offered, session };
    const wrong = await choose(locals, { language: 'fr', country: 'BE', version: '1' });
    expect(wrong.result).toEqual({
      status: 400,
      data: { culture: { language: 'fr', country: 'BE', now: null } },
    });
    await choose(locals, { language: 'nl', country: 'BE', version: '1' });
    const late = await choose(locals, { language: 'en', country: 'NL', version: '1' });
    expect(late.result).toEqual({
      status: 409,
      data: {
        culture: { language: 'en', country: 'NL', now: { language: 'nl', country: 'BE' } },
      },
    });
    for (const { set } of [wrong, late]) expect(set).not.toHaveBeenCalled();
  });

  it('can’t be chosen while the flag is off (CODE-20), nor without signing in', async () => {
    const { session } = await signedIn();
    const fields = { language: 'nl', country: 'BE', version: '1' };
    expect((await choose({ flags: on, session }, fields)).result).toBe(404);
    expect((await choose({ flags: offered, session: null }, fields)).result).toBe('/sign-in');
  });
});

describe('the account page (ADR-0012 §6)', () => {
  it('shows the name and e-mail address, saves a corrected name, and shows it', async () => {
    const { session, email } = await signedIn();
    const locals = { flags: on, session };
    expect(await opened(locals)).toEqual({
      details: { name: 'Robin', email, version: 1 },
      culture: null,
      cultureSaved: false,
      nameSaved: false,
      theme: 'system',
      themeSaved: false,
      dataExport: { state: 'none', confirm: false },
      calendar: null,
      waitDays: null,
      formerHouseholds: [],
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
      cultureSaved: false,
      nameSaved: false,
      theme: 'system',
      themeSaved: false,
      dataExport: { state: 'none', confirm: false },
      calendar: null,
      waitDays: null,
      formerHouseholds: [],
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
    expect(await download(locals)).toBe('/account');
    expect(await asked(locals)).toEqual({ exportLater: false });
    // Again, as from another device: there is one already.
    expect(await asked(locals)).toEqual({ exportLater: false });
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'preparing' } });
    expect(await download(locals)).toBe('/account');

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
    expect(await asked(locals)).toBe('/account');
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'none' } });

    await signedInAgo(9);
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'none', confirm: false } });
    expect(await asked(locals)).toEqual({ exportLater: false });
    await built(session.accountId);

    await signedInAgo(11);
    expect(await opened(locals)).toMatchObject({ dataExport: { state: 'ready', confirm: true } });
    expect(await download(locals)).toBe('/account');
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
    expect(await download({ flags: on, session: other.session })).toBe('/account');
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
  const flags = { ...on, 'calendar-address': true };
  const url = new URL('https://householdr.example.org/account');
  const post = (action: 'makeCalendar' | 'endCalendar', locals: object) =>
    outcome(async () =>
      actions[action]({ locals, url } as unknown as Parameters<typeof actions.makeCalendar>[0]),
    );

  it('is shown when it is made, never again, and ends', async () => {
    const { session } = await signedIn();
    const locals = { flags, session };
    expect(await opened(locals)).toMatchObject({ calendar: { madeOn: null, confirm: false } });
    expect(await post('makeCalendar', locals)).toEqual({
      calendar: {
        address: expect.stringMatching(
          /^https:\/\/householdr\.example\.org\/calendar\/[\w-]{43}\.ics$/,
        ) as string,
      },
    });
    const page = await opened(locals);
    expect(page).toMatchObject({ calendar: { madeOn: '2026-10-08', confirm: false } });
    expect(JSON.stringify(page)).not.toContain('.ics');
    expect(await post('endCalendar', locals)).toEqual({ calendar: { ended: true } });
    expect(await opened(locals)).toMatchObject({ calendar: { madeOn: null } });
  });

  it('asks to confirm it’s them after an old sign-in, and to wait after too many', async () => {
    const { session } = await signedIn();
    const locals = { flags, session };
    for (let time = 0; time < 3; time++) await post('makeCalendar', locals);
    expect(await post('makeCalendar', locals)).toEqual({
      status: 429,
      data: { calendar: { later: true } },
    });
    await test.context.db.$client.query(
      "update auth.sessions set created_at = '2026-10-08T07:49:00Z' where id = $1",
      [session.id],
    );
    expect(await opened(locals)).toMatchObject({ calendar: { confirm: true } });
    expect(await post('makeCalendar', locals)).toBe('/account');
  });

  it('is only for whoever is signed in, and not there while its flag is off (CODE-20)', async () => {
    const { session } = await signedIn();
    for (const action of ['makeCalendar', 'endCalendar'] as const) {
      expect(await post(action, { flags, session: null })).toBe('/sign-in');
      expect(await post(action, { flags: on, session })).toBe(404);
    }
  });
});

describe('the households the account has left (ADR-0018 §2, clarifications)', () => {
  const chosen = (locals: object, fields: Record<string, string>) => {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.set(key, value);
    const request = new Request('https://householdr.example.org/account', { method: 'POST', body });
    return outcome(() =>
      actions.shown({ locals, request } as unknown as Parameters<typeof actions.shown>[0]),
    );
  };
  /** An account that has left Ash Lane, where it was Robin, and what its form sends. */
  const withLeft = async () => {
    const { session } = await signedIn();
    const { db } = test.context;
    const { accountId } = session;
    const created = await createHousehold(
      {
        db,
        actor: { account: accountId, twoFactor: true },
        account: { id: accountId, managed: false, guardians: [] },
      },
      {
        ...{ name: 'Ash Lane', headName: 'Robin', country: 'BE', timeZone: 'Europe/Brussels' },
        ...{ language: 'en', weekStartDay: 1, adult: true },
      },
    );
    if (!created.ok) throw new Error('No household');
    const household = created.householdId;
    const client = await db.$client.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('householdr.household_id', $1, true)", [household]);
      const { rows } = await client.query<{ id: string }>(
        `update members set account_id = null, former_account_id = account_id,
           left_at = '2026-10-08T09:00:00Z' returning id`,
      );
      await client.query('commit');
      const [row] = rows;
      if (!row) throw new Error('No member');
      return { session, sent: { household, member: row.id, shownAs: 'name', version: '1' } };
    } finally {
      client.release();
    }
  };

  it('are listed, and show the person as they choose', async () => {
    const { session, sent } = await withLeft();
    const locals = { flags: on, session };
    expect(await opened(locals)).toMatchObject({
      formerHouseholds: [{ household: 'Ash Lane', name: 'Robin', shownAs: 'former member' }],
    });
    expect(await chosen(locals, sent)).toEqual({
      shown: { member: sent.member, shownAs: 'name', problem: null, now: null },
    });
    expect(await opened(locals)).toMatchObject({ formerHouseholds: [{ shownAs: 'name' }] });
  });

  it('keep the choice sent when it is refused, with why', async () => {
    const { session, sent } = await withLeft();
    const locals = { flags: on, session };
    const refused = (status: number, problem: string, shownAs = 'name', now?: string) => ({
      status,
      data: { shown: { member: sent.member, shownAs, problem, now: now ?? null } },
    });
    expect(await chosen(locals, { ...sent, shownAs: 'x' })).toEqual(refused(400, 'invalid', 'x'));
    expect(await chosen(locals, { ...sent, version: '9' })).toEqual(
      refused(409, 'conflict', 'name', 'former member'),
    );
    const other = await signedIn();
    expect(await chosen({ flags: on, session: other.session }, sent)).toEqual(
      refused(404, 'not-found'),
    );
  });

  it('can’t be changed by whoever isn’t signed in', async () => {
    const { sent } = await withLeft();
    expect(await chosen({ flags: on, session: null }, sent)).toBe('/sign-in');
  });
});
