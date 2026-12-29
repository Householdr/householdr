import type { JobQueue } from '@householdr/application';
import { managedTestAccount } from '@householdr/application/testing';
import { currentSession, signInWithPassword } from '@householdr/auth';
import {
  createTestAccount,
  startTestQueue,
  testSessionOf,
  testSignInContext,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page maps the address of the account's own calendar to its forms and back (TEST-4),
// against a real database (TEST-11).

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

const on = { 'sign-in': true, 'calendar-address': true };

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
  return { session };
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

const opened = (locals: object) => {
  return outcome(() => load({ locals } as unknown as Parameters<typeof load>[0]));
};

describe('the address of the member’s own calendar (ADR-0041)', () => {
  const url = new URL('https://householdr.example.org/account/calendar');
  const post = (action: 'make' | 'end', locals: object) =>
    outcome(async () =>
      actions[action]({ locals, url } as unknown as Parameters<typeof actions.make>[0]),
    );

  it('is shown when it is made, never again, and ends', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    expect(await opened(locals)).toMatchObject({ calendar: { madeOn: null, confirm: false } });
    expect(await post('make', locals)).toEqual({
      address: expect.stringMatching(
        /^https:\/\/householdr\.example\.org\/calendar\/[\w-]{43}\.ics$/,
      ) as string,
    });
    const page = await opened(locals);
    expect(page).toMatchObject({ calendar: { madeOn: '2026-10-08', confirm: false } });
    expect(JSON.stringify(page)).not.toContain('.ics');
    expect(await post('end', locals)).toEqual({ ended: true });
    expect(await opened(locals)).toMatchObject({ calendar: { madeOn: null } });
  });

  it('asks to confirm it’s them after an old sign-in, and to wait after too many', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    for (let time = 0; time < 3; time++) await post('make', locals);
    expect(await post('make', locals)).toEqual({
      status: 429,
      data: { later: true },
    });
    await test.context.db.$client.query(
      "update auth.sessions set created_at = '2026-10-08T07:49:00Z' where id = $1",
      [session.id],
    );
    expect(await opened(locals)).toMatchObject({ calendar: { confirm: true } });
    expect(await post('make', locals)).toBe('/account/calendar');
  });

  it('is only for whoever is signed in, and not there while its flag is off (CODE-20)', async () => {
    const { session } = await signedIn();
    const off = { ...on, 'calendar-address': false };
    expect(await opened({ flags: on, session: null })).toBe('/sign-in');
    expect(await opened({ flags: off, session })).toBe(404);
    for (const action of ['make', 'end'] as const) {
      expect(await post(action, { flags: on, session: null })).toBe('/sign-in');
      expect(await post(action, { flags: off, session })).toBe(404);
    }
  });

  it('is not for a child', async () => {
    const { db, auth } = test.context;
    const child = await testSessionOf(auth, await managedTestAccount(db));
    expect(await opened({ flags: on, session: child.session })).toBe(404);
  });
});
