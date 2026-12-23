import { type JobQueue } from '@householdr/application';
import { recordingLogger } from '@householdr/application/testing';
import {
  currentSession,
  prepareAccountEmail,
  requestEmailChange,
  signInWithPassword,
} from '@householdr/auth';
import {
  createTestAccount,
  testPasswordFactor,
  testSignInContext,
  startTestQueue,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page a link to a new address opens maps the results of `auth` to what it shows (TEST-4),
// against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
const context = () => ({ ...test.context, queue, logger: recordingLogger() });
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(context()) }));

beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const cookie = '__Host-householdr.email-change';
const password = 'correct horse battery staple';
const client = { address: '192.0.2.1', userAgent: null };
const on = { 'email-change': true };
let next = 0;

/** A new account, signed in: its ID and session. */
const signedIn = async () => {
  const email = `person-${String(++next)}@example.org`;
  const id = await createTestAccount(test.context.auth, { email, password });
  const result = await signInWithPassword(test.context, { email, password }, client);
  const [sessionCookie] = result.ok ? result.cookies : [];
  if (!sessionCookie) throw new Error('Not signed in');
  const headers = new Headers({
    cookie: `${sessionCookie.name}=${encodeURIComponent(sessionCookie.value)}`,
  });
  const { session } = await currentSession(test.context.auth, headers);
  if (!session) throw new Error('No session');
  return { id, session };
};

type Session = Awaited<ReturnType<typeof signedIn>>['session'];

/** An account that asked for a new address, its session, and the token of the link sent to it. */
const linked = async () => {
  const { id, session } = await signedIn();
  const to = `new-${String(next)}@example.org`;
  await requestEmailChange(context(), session, { email: to }, testPasswordFactor(password));
  const { rows } = await test.context.db.$client.query<{ id: string }>(
    "select id from auth.account_emails where account_id = $1 and kind = 'email-change'",
    [id],
  );
  const prepared = await prepareAccountEmail(test.context, rows[0]?.id ?? '');
  if (prepared?.kind !== 'email-change') throw new Error('No link');
  return { id, session, to, token: prepared.link.split('/').at(-1) ?? '' };
};

/** The address of the account `id` now. */
const addressOf = async (id: string) =>
  (
    await test.context.db.$client.query<{ email: string }>(
      'select email from auth.accounts where id = $1',
      [id],
    )
  ).rows[0]?.email;

const cookiesWith = (token: string | undefined, remove = vi.fn()) => ({
  get: (name: string) => (name === cookie ? token : undefined),
  delete: remove,
});

const opened = async (token: string | undefined, session: Session | null, flags = on) => {
  try {
    return {
      returned: await load({
        locals: { flags, session },
        cookies: cookiesWith(token),
      } as unknown as Parameters<typeof load>[0]),
    };
  } catch (thrown) {
    return { thrown };
  }
};

const confirmed = async (token: string | undefined, session: Session | null, flags = on) => {
  const remove = vi.fn();
  const event = {
    locals: { flags, session },
    cookies: cookiesWith(token, remove),
  } as unknown as Parameters<typeof actions.default>[0];
  try {
    return { returned: await actions.default(event), remove };
  } catch (thrown) {
    return { thrown, remove };
  }
};

describe('the page that confirms a new address (ADR-0010 §1, §2)', () => {
  it('shows the new address while the link works, and changes nothing just by opening', async () => {
    const { id, session, to, token } = await linked();
    expect((await opened(token, session)).returned).toEqual({ address: to, otherAccount: false });
    expect(await addressOf(id)).not.toBe(to);
  });

  it('makes the change once, and forgets the token', async () => {
    const { id, session, to, token } = await linked();
    const { returned, remove } = await confirmed(token, session);
    expect(returned).toEqual({ changed: to });
    expect(remove).toHaveBeenCalledWith(cookie, expect.objectContaining({ path: '/' }));
    expect(await addressOf(id)).toBe(to);
    const again = (await confirmed(token, session)).returned;
    expect(isActionFailure(again) && again.data).toEqual({ error: 'expired' });
    expect((await opened(token, session)).returned).toEqual({ address: null, otherAccount: false });
  });

  it('says a link that isn’t one no longer works', async () => {
    const { session } = await signedIn();
    expect((await opened(undefined, session)).returned).toEqual({
      address: null,
      otherAccount: false,
    });
    const { returned } = await confirmed('not-a-token', session);
    expect(isActionFailure(returned) && [returned.status, returned.data]).toEqual([
      400,
      { error: 'expired' },
    ]);
  });

  it('changes nothing for another account, and still works for its own (ADR-0017 §2, ADR-0018 §2)', async () => {
    const { id, session, to, token } = await linked();
    const other = await signedIn();
    const otherAddress = await addressOf(other.id);
    expect((await opened(token, other.session)).returned).toEqual({
      address: null,
      otherAccount: true,
    });
    const { returned } = await confirmed(token, other.session);
    expect(isActionFailure(returned) && returned.data).toEqual({ error: 'other-account' });
    expect(await addressOf(other.id)).toBe(otherAddress);
    expect(await addressOf(id)).not.toBe(to);
    expect((await confirmed(token, session)).returned).toEqual({ changed: to });
    expect(await addressOf(id)).toBe(to);
  });

  it('refuses a request without a session, which the guard sends to sign in first', async () => {
    const { token } = await linked();
    expect(isHttpError((await opened(token, null)).thrown, 401)).toBe(true);
    expect(isHttpError((await confirmed(token, null)).thrown, 401)).toBe(true);
  });

  it('isn’t there while its flag is off (CODE-20)', async () => {
    const { session, token } = await linked();
    const off = { 'email-change': false };
    expect(isHttpError((await opened(token, session, off)).thrown, 404)).toBe(true);
    expect(isHttpError((await confirmed(token, session, off)).thrown, 404)).toBe(true);
  });
});
