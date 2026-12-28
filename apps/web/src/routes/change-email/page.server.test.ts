import { type JobQueue } from '@householdr/application';
import { managedTestAccount, recordingLogger } from '@householdr/application/testing';
import {
  currentSession,
  prepareAccountEmail,
  requestEmailChange,
  requestTakeOver,
  signInWithPassword,
} from '@householdr/auth';
import {
  createTestAccount,
  testPasswordFactor,
  testSessionOf,
  testSignInContext,
  startTestQueue,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page a link to a new address opens maps the results of `auth` to what it shows (TEST-4),
// against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let terms: { url: string; version: string } | null = null;
const context = () => ({ ...test.context, queue, logger: recordingLogger(), terms });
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

const cookiesWith = (token: string | undefined, remove = vi.fn(), set = vi.fn()) => ({
  get: (name: string) => (name === cookie ? token : undefined),
  delete: remove,
  set,
});

const on = { 'children-accounts': true, 'password-reset': true };

const opened = async (token: string | undefined, session: Session | null, flags = on) => {
  try {
    return {
      returned: await load({
        locals: { session, flags },
        cookies: cookiesWith(token),
      } as unknown as Parameters<typeof load>[0]),
    };
  } catch (thrown) {
    return { thrown };
  }
};

const confirmed = async (
  token: string | undefined,
  session: Session | null,
  flags = on,
  sent: Record<string, string> = {},
) => {
  const remove = vi.fn();
  const set = vi.fn();
  const event = {
    locals: { session, flags },
    request: { formData: () => Promise.resolve(new Map(Object.entries(sent))) },
    cookies: cookiesWith(token, remove, set),
  } as unknown as Parameters<typeof actions.default>[0];
  try {
    return { returned: await actions.default(event), remove, set };
  } catch (thrown) {
    return { thrown, remove, set };
  }
};

describe('the page that confirms a new address (ADR-0010 §1, §2)', () => {
  it('shows the new address while the link works, and changes nothing just by opening', async () => {
    const { id, session, to, token } = await linked();
    expect((await opened(token, session)).returned).toEqual({
      address: to,
      otherAccount: false,
      managed: false,
      guarded: false,
      terms: null,
      contact: null,
    });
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
    expect((await opened(token, session)).returned).toEqual({
      address: null,
      otherAccount: false,
      managed: false,
      guarded: false,
      terms: null,
      contact: null,
    });
  });

  it('says a link that isn’t one no longer works', async () => {
    const { session } = await signedIn();
    expect((await opened(undefined, session)).returned).toEqual({
      address: null,
      otherAccount: false,
      managed: false,
      guarded: false,
      terms: null,
      contact: null,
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
      managed: false,
      guarded: false,
      terms: null,
      contact: null,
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
});

describe('the page that has a child take over their account (ADR-0010 §7)', () => {
  /** A child of the consent age who asked for it: their session, and the token of their link. */
  const asked = async () => {
    const id = await managedTestAccount(test.context.db, { birthDate: '2008-01-01' });
    const { session } = await testSessionOf(test.context.auth, id);
    const to = `mia-${String(++next)}@example.org`;
    const factor = testPasswordFactor(password);
    const sent = await requestTakeOver(context(), session, { email: to }, factor);
    expect(sent).toEqual({ ok: true, email: to });
    const { rows } = await test.context.db.$client.query<{ id: string }>(
      'select id from auth.account_emails where account_id = $1',
      [id],
    );
    const prepared = await prepareAccountEmail(test.context, rows[0]?.id ?? '');
    if (prepared?.kind !== 'email-change') throw new Error('No link');
    return { id, session, to, token: prepared.link.split('/').at(-1) ?? '' };
  };

  it('says nothing of guardians to someone who turned 18', async () => {
    const { id, session, token } = await asked();
    await test.context.db.$client.query(
      'update auth.accounts set birth_date = null where id = $1',
      [id],
    );
    expect((await opened(token, session)).returned).toMatchObject({
      managed: true,
      guarded: false,
    });
  });

  it('has someone who turned 18 go on to choose how to sign in, with a token of its own', async () => {
    const { id, session, to, token } = await asked();
    await test.context.db.$client.query(
      'update auth.accounts set birth_date = null where id = $1',
      [id],
    );
    const { thrown, remove, set } = await confirmed(token, session);
    expect(isRedirect(thrown) && thrown.location).toBe('/reset-password');
    expect(remove).toHaveBeenCalledWith(cookie, expect.objectContaining({ path: '/' }));
    expect(set).toHaveBeenCalledExactlyOnceWith(
      '__Host-householdr.reset',
      expect.any(String),
      expect.objectContaining({ httpOnly: true, secure: true }),
    );
    expect(await addressOf(id)).toBe(to);
  });

  it('starts the 7 days, says until when, and gives no way to sign in yet (ADR-0043 §1)', async () => {
    const { id, session, to, token } = await asked();
    expect((await opened(token, session)).returned).toEqual({
      address: to,
      otherAccount: false,
      managed: true,
      guarded: true,
      terms: null,
      contact: null,
    });
    const { returned, remove, set } = await confirmed(token, session);
    expect(returned).toEqual({ started: '2026-10-15' });
    expect(remove).toHaveBeenCalledWith(cookie, expect.objectContaining({ path: '/' }));
    expect(set).not.toHaveBeenCalled();
    expect(await addressOf(id)).not.toBe(to);
    const again = (await confirmed(token, session)).returned;
    expect(isActionFailure(again) && again.data).toEqual({ error: 'expired' });
  });

  it('asks to accept the instance’s terms, and keeps the link until they are (§1, clarification)', async () => {
    terms = { url: 'https://householdr.example.org/terms', version: '2026-10-01' };
    try {
      const { id, session, to, token } = await asked();
      expect((await opened(token, session)).returned).toMatchObject({ terms: terms.url });
      const { returned, remove } = await confirmed(token, session);
      expect(isActionFailure(returned) && returned.data).toEqual({ error: 'terms' });
      expect(remove).not.toHaveBeenCalled();
      expect(await addressOf(id)).not.toBe(to);
      const accepted = await confirmed(token, session, on, { terms: 'on' });
      expect(accepted.returned).toEqual({ started: '2026-10-15' });
    } finally {
      terms = null;
    }
  });

  it('changes nothing while either isn’t released (CODE-20)', async () => {
    const { id, session, to, token } = await asked();
    for (const off of ['children-accounts', 'password-reset']) {
      const flags = { ...on, [off]: false };
      expect((await opened(token, session, flags)).returned).toMatchObject({ address: null });
      const { returned } = await confirmed(token, session, flags);
      expect(isActionFailure(returned) && returned.data).toEqual({ error: 'expired' });
      expect(await addressOf(id)).not.toBe(to);
    }
  });
});
