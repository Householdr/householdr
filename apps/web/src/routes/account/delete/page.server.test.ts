import { askDataExport, createHousehold, type JobQueue } from '@householdr/application';
import { settableClock } from '@householdr/application/testing';
import { currentSession, signInWithPassword, signOut, type Session } from '@householdr/auth';
import { createTestAccount, startTestQueue, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page to delete the account maps the use cases to its data, and its form to the deletion
// (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
const clock = settableClock(Temporal.Now.instant());
vi.mock('#lib/server/auth.js', () => ({
  authContext: () => Promise.resolve({ ...test.context, clock, queue }),
}));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const on = { 'sign-in': true, 'account-deletion': true };
const password = 'correct horse battery staple';

/** A new account, signed in, and the headers of its requests. */
const signedIn = async () => {
  const email = `robin-${crypto.randomUUID()}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  const client = { address: '192.0.2.1', userAgent: null };
  const result = await signInWithPassword(test.context, { email, password }, client);
  if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
  const cookie = result.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`);
  const headers = new Headers({ cookie: cookie.join('; ') });
  const { session } = await currentSession(test.context.auth, headers);
  if (!session) throw new Error('No session');
  return { session, headers };
};

/** Ash Lane, whose head and only member is `account`. */
const household = async (account: Session['accountId']) => {
  const created = await createHousehold(
    {
      db: test.context.db,
      actor: { account, twoFactor: true },
      account: { id: account, managed: false, guardians: [] },
    },
    {
      ...{ name: 'Ash Lane', headName: 'Robin', country: 'BE', timeZone: 'Europe/Brussels' },
      ...{ language: 'en', weekStartDay: 1, adult: true },
    },
  );
  if (!created.ok) throw new Error('No household');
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

const opened = (locals: object) =>
  outcome(() => load({ locals } as unknown as Parameters<typeof load>[0]));

const cookies = { set: vi.fn() };
const sent = (locals: object, fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  const request = new Request('https://householdr.example.org/account/delete', {
    method: 'POST',
    body,
  });
  type Event = Parameters<typeof actions.default>[0];
  return outcome(() => actions.default({ locals, request, cookies } as unknown as Event));
};

describe('the page to delete the account (ADR-0010 §10, clarification)', () => {
  it('says what it does, deletes the account, and signs out', async () => {
    const { session, headers } = await signedIn();
    await household(session.accountId);
    const locals = { flags: on, session };
    const page = await opened(locals);
    expect(page).toMatchObject({
      households: [{ household: 'Ash Lane', closes: true, nextHead: null }],
      children: [],
      confirm: false,
      leftBefore: false,
      exportWaits: false,
    });
    const { expected } = page as { expected: string };
    expect(await sent(locals, { shownAs: 'former member', expected })).toBe(
      '/sign-in?account=deleted',
    );
    expect(cookies.set).toHaveBeenCalledWith(
      expect.any(String),
      '',
      expect.objectContaining({ path: '/', maxAge: 0 }),
    );
    expect((await currentSession(test.context.auth, headers)).session).toBeNull();
  });

  it('says that a copy of the data which waits goes too, while copies are released', async () => {
    const { session } = await signedIn();
    const asked = await askDataExport({
      ...test.context,
      queue,
      clock,
      account: session.accountId,
      recentSignIn: true,
      counterKey: (kind, id) => `${kind}:${id}`,
    });
    expect(asked).toMatchObject({ ok: true });
    expect(await opened({ flags: { ...on, 'data-export': true }, session })).toMatchObject({
      exportWaits: true,
    });
    expect(await opened({ flags: on, session })).toMatchObject({ exportWaits: false });
  });

  it('keeps the choice when what it does has changed, or when none was sent', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    const { expected } = (await opened(locals)) as { expected: string };
    await household(session.accountId);
    expect(await sent(locals, { shownAs: 'name', expected })).toEqual({
      status: 409,
      data: { problem: 'changed', shownAs: 'name', shownAgain: 1, last: false },
    });
    expect(await sent(locals, { expected })).toEqual({
      status: 400,
      data: { problem: 'invalid', shownAs: null, shownAgain: 0, last: false },
    });
    // The second time it says that the next goes through, which it does.
    expect(await sent(locals, { shownAs: 'name', expected, shownAgain: '1' })).toMatchObject({
      data: { shownAgain: 2, last: true },
    });
    expect(await sent(locals, { shownAs: 'name', expected, shownAgain: '2' })).toBe(
      '/sign-in?account=deleted',
    );
  });

  it('asks to confirm it’s you after an old sign-in (ADR-0010 §6)', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    const { expected } = (await opened(locals)) as { expected: string };
    clock.advance({ minutes: 11 });
    expect(await opened(locals)).toMatchObject({ confirm: true });
    expect(await sent(locals, { shownAs: 'name', expected })).toBe('/account/delete');
    clock.advance({ minutes: -11 });
    expect(await opened(locals)).toMatchObject({ confirm: false });
  });

  it('deletes nothing once this device is signed out, and asks to sign in', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    const { expected } = (await opened(locals)) as { expected: string };
    await signOut(test.context, session);
    // Signed out, no sign-in of it is recent either: back to the page, which asks to sign in.
    expect(await sent(locals, { shownAs: 'name', expected })).toBe('/account/delete');
  });

  it('sends whoever isn’t signed in to sign in', async () => {
    expect(await opened({ flags: on, session: null })).toBe('/sign-in');
    expect(await sent({ flags: on, session: null }, {})).toBe('/sign-in');
  });

  it('doesn’t exist without its flag, or without sign-in (CODE-20)', async () => {
    const { session } = await signedIn();
    for (const off of ['sign-in', 'account-deletion']) {
      const locals = { flags: { ...on, [off]: false }, session };
      expect(await opened(locals)).toBe(404);
      expect(await sent(locals, { shownAs: 'name', expected: '' })).toBe(404);
    }
  });
});
