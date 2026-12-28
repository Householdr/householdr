import { createHash } from 'node:crypto';
import { unsubscribeLinkWorks } from '@householdr/application';
import { lockWaits, recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accounts,
  rateLimits,
  sessions,
  unsubscribeTokens,
  verifications,
  type JobQueue,
} from '@householdr/db';
import { and, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accountAddress } from './account';
import { prepareAccountEmail } from './account-emails';
import { createAuth } from './auth';
import type { Cookie } from './cookies';
import { confirmEmailChange, emailChangeAddress, requestEmailChange } from './email-change';
import {
  requestPasswordReset,
  resetLink,
  setNewPassword,
  type PasswordResetContext,
} from './password-reset';
import { currentSession } from './sessions';
import { signInWithPassword } from './sign-in';
import { deleteExpiredLinks, requestSignUp } from './sign-up';
import {
  addTestPasskey,
  createTestAccount,
  testAuthenticator,
  testPasskeyFactor,
  testPasswordFactor,
  testSignInContext,
  waitingAccountEmail,
  startTestQueue,
} from './testing';

// Changing the account's e-mail address (ADR-0010 §1, §2, §6, ADR-0014 §2, ADR-0018 §1), on a real
// database (TEST-11). Invented accounts and addresses (TEST-8).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasswordResetContext;

beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue, logger: recordingLogger() };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});
beforeEach(async () => {
  await test.context.db.delete(rateLimits);
});

const password = 'correct horse battery staple';
const client = { address: '192.0.2.1', userAgent: null };
/** The password the accounts have, as the form sends it to show it's their holder (ADR-0028 §3). */
const factor = testPasswordFactor(password);
let next = 0;
const newAddress = () => `new-${String(++next)}@example.org`;

/** A new account with a password, signed in: its session and address. */
const signedIn = async () => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  const result = await signInWithPassword(test.context, { email, password }, client);
  if (!result.ok) throw new Error('Not signed in');
  const [cookie] = result.cookies as [Cookie];
  const headers = new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` });
  const { session } = await currentSession(test.context.auth, headers);
  if (!session) throw new Error('No session');
  return { session, email, cookie };
};

/** The address of the account `accountId` now. */
const addressOf = async (accountId: string) =>
  (
    await test.context.db
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, accountId))
  )[0]?.email;

/** The account e-mails waiting for `accountId`: their kind and the address they go to. */
const waiting = async (accountId: string) =>
  test.context.db
    .select({ kind: accountEmails.kind, email: accountEmails.email })
    .from(accountEmails)
    .where(eq(accountEmails.accountId, accountId));

/** Sends the waiting link e-mail of `accountId` as the worker would, and returns its token. */
const linkFor = async (accountId: string) => {
  const [row] = await test.context.db
    .select({ id: accountEmails.id })
    .from(accountEmails)
    .where(and(eq(accountEmails.accountId, accountId), eq(accountEmails.kind, 'email-change')));
  const prepared = await prepareAccountEmail(test.context, row?.id ?? '');
  if (prepared?.kind !== 'email-change') throw new Error('No link');
  await test.context.db.delete(accountEmails).where(eq(accountEmails.id, row?.id ?? ''));
  return { to: prepared.to, token: prepared.link.split('/').at(-1) ?? '', link: prepared.link };
};

/** Prepares the waiting link e-mail of `accountId` as the worker would: null if none is to go out. */
const prepared = async (accountId: string) => {
  const [row] = await test.context.db
    .select({ id: accountEmails.id })
    .from(accountEmails)
    .where(and(eq(accountEmails.accountId, accountId), eq(accountEmails.kind, 'email-change')));
  return row ? prepareAccountEmail(test.context, row.id) : null;
};

/** The change links of the account `accountId`, as stored. */
const linksOf = (accountId: string) =>
  test.context.db
    .select()
    .from(verifications)
    .where(
      and(eq(verifications.purpose, 'email-change'), like(verifications.value, `${accountId} %`)),
    );

/** Moves the change links of `accountId` to expire at `at`. */
const expireLinks = (accountId: string, at: Temporal.Instant) =>
  test.context.db
    .update(verifications)
    .set({ expiresAt: new Date(at.epochMilliseconds) })
    .where(
      and(eq(verifications.purpose, 'email-change'), like(verifications.value, `${accountId} %`)),
    );

/** The context with a clock that says `now`. */
const at = (now: Temporal.Instant) => ({ ...context, clock: { now: () => now } });

/** Waits, at most 10 seconds, until a query waits for the transaction of connection `pid`. */
const waitingFor = async (pid: number) => {
  for (const until = Date.now() + 10_000; Date.now() < until;) {
    const { rows } = await test.context.db.$client.query<{ waiting: number }>(
      'select count(*)::int as waiting from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
      [pid],
    );
    if (rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Nothing waited for the other transaction.');
};

/**
 * The context of a confirmation that stops after reading its link, before its transaction, until
 * `go()`: `paused` settles once it is there.
 */
const pausedBeforeChanging = () => {
  let go = () => {};
  const gate = new Promise<void>((resolve) => (go = resolve));
  let reached = () => {};
  const paused = new Promise<void>((resolve) => (reached = resolve));
  const db = Object.create(context.db) as PasswordResetContext['db'];
  db.transaction = (async (...args: Parameters<typeof context.db.transaction>) => {
    reached();
    await gate;
    return context.db.transaction(...args);
  }) as typeof context.db.transaction;
  return { context: { ...context, db }, paused, go };
};

describe('requestEmailChange (ADR-0010 §1, §2, ADR-0028 §3)', () => {
  it('sends a link to the new address, and keeps the account’s address until it is opened', async () => {
    const { session, email } = await signedIn();
    const to = newAddress();
    expect(
      await requestEmailChange(context, session, { email: ` ${to.toUpperCase()} ` }, factor),
    ).toEqual({
      ok: true,
      email: to,
    });
    expect(await waiting(session.accountId)).toEqual([{ kind: 'email-change', email: to }]);
    const link = await linkFor(session.accountId);
    expect(link.to).toBe(to);
    expect(link.link).toMatch(/\/change-email\/[\w-]{43}$/);
    expect(await addressOf(session.accountId)).toBe(email);
    expect(await emailChangeAddress(context, session, link.token)).toEqual({ ok: true, email: to });
  });

  it('answers the same for an address that has an account, and sends it nothing', async () => {
    const { session } = await signedIn();
    const other = await signedIn();
    expect(await requestEmailChange(context, session, { email: other.email }, factor)).toEqual({
      ok: true,
      email: other.email,
    });
    expect(await prepared(session.accountId)).toBeNull();
    expect(await waiting(session.accountId)).toEqual([]);
  });

  // The answer, and what the account then holds, never show whether an address has one (ADR-0010
  // §2). E-mails to sign up and to reset a password count towards the limit too (ADR-0017 §5).
  const often = async (ask: (email: string) => Promise<unknown>, email: string) => {
    for (let i = 0; i < 3; i++) await ask(email);
    return email;
  };
  // At the time it is, or the library may clear the links as expired while this looks at them.
  const now = () => at(Temporal.Now.instant());
  const signUp = (email: string) => requestSignUp(now(), { email }, client);
  const reset = (email: string) => requestPasswordReset(now(), { email });
  it.each([
    ['without an account', 1, () => Promise.resolve(newAddress())],
    ['that has an account', 0, async () => (await signedIn()).email],
    ['over its limit by sign-ups', 0, () => often(signUp, newAddress())],
    ['over its limit by resets', 0, async () => often(reset, (await signedIn()).email)],
  ])(
    'replaces the older link and its e-mail at once for an address %s',
    async (_, emails, addressAsked) => {
      const email = await addressAsked();
      const { session } = await signedIn();
      const { accountId } = session;
      await requestEmailChange(now(), session, { email: newAddress() }, factor);
      // Its e-mail went out, and would be sent again.
      const older = await prepared(accountId);
      if (older?.kind !== 'email-change') throw new Error('No link');
      expect(await requestEmailChange(now(), session, { email }, factor)).toEqual({
        ok: true,
        email,
      });
      /** What the account holds of its link, but the token's hash. */
      const held = async () =>
        (await linksOf(accountId)).map(({ value, expiresAt }) => ({
          value,
          minutes: Math.ceil((expiresAt.getTime() - Date.now()) / 60_000),
        }));
      const link = { value: `${accountId} ${email}`, minutes: 30 };
      expect(await held()).toEqual([link]);
      expect(await waiting(accountId)).toHaveLength(emails);
      expect(await emailChangeAddress(context, session, older.link.split('/').at(-1))).toEqual({
        ok: false,
        error: 'expired',
      });
      // The worker puts the token it sends in the same link, which works from then on (ADR-0014 §7).
      const sent = await prepared(accountId);
      expect(sent === null).toBe(emails === 0);
      expect(await held()).toEqual([link]);
    },
  );

  it('gives a link its token again when sending is tried again, and only the last one works', async () => {
    const { session } = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to }, factor);
    const tokens = [];
    for (let i = 0; i < 2; i++) {
      const email = await prepared(session.accountId);
      if (email?.kind !== 'email-change') throw new Error('No link');
      tokens.push(email.link.split('/').at(-1));
    }
    const [first, second] = tokens;
    expect((await emailChangeAddress(context, session, first)).ok).toBe(false);
    expect((await emailChangeAddress(context, session, second)).ok).toBe(true);
    expect(await linksOf(session.accountId)).toHaveLength(1);
  });

  it.each(['older', 'newer'])(
    'leaves a newer request’s link alone, when the %s e-mail goes out first',
    async (first) => {
      const { session } = await signedIn();
      const to = newAddress();
      const asked = [];
      for (const email of [newAddress(), to]) {
        await requestEmailChange(context, session, { email }, factor);
        const [row] = await test.context.db
          .select({ id: accountEmails.id })
          .from(accountEmails)
          .where(eq(accountEmails.email, email));
        asked.push(row?.id ?? '');
      }
      const [older = '', newer = ''] = asked;
      const prepare = (id: string) => prepareAccountEmail(test.context, id);
      let sent;
      if (first === 'older') {
        expect(await prepare(older)).toBeNull();
        sent = await prepare(newer);
      } else {
        sent = await prepare(newer);
        expect(await prepare(older)).toBeNull();
      }
      if (sent?.kind !== 'email-change') throw new Error('No link');
      expect(await emailChangeAddress(context, session, sent.link.split('/').at(-1))).toEqual({
        ok: true,
        email: to,
      });
      // The newer request dropped the older e-mail.
      expect(await waiting(session.accountId)).toEqual([{ kind: 'email-change', email: to }]);
    },
  );

  it('makes a link that works for 30 minutes from when a late e-mail goes out (ADR-0014 §7)', async () => {
    const { session } = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to }, factor);
    // The request's link expired, and the library cleared it as it looked another one up: a new
    // one does with its first, and then every so often.
    await expireLinks(session.accountId, Temporal.Now.instant().subtract({ minutes: 1 }));
    const { baseURL, secret } = test.context.auth.options;
    const auth = createAuth({ db: test.context.db, baseUrl: baseURL, secret });
    await emailChangeAddress({ ...context, auth }, session, 'another-token');
    expect(await linksOf(session.accountId)).toEqual([]);

    const sent = await prepared(session.accountId);
    if (sent?.kind !== 'email-change') throw new Error('No link');
    const [link, ...others] = await linksOf(session.accountId);
    expect(others).toEqual([]);
    const minutes = ((link?.expiresAt.getTime() ?? 0) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(29);
    expect(minutes).toBeLessThanOrEqual(30);
    const token = sent.link.split('/').at(-1);
    expect(await confirmEmailChange(context, session, token)).toEqual({ ok: true, email: to });
  });

  it('replaces a link that is given its token at that moment', async () => {
    const { session } = await signedIn();
    await requestEmailChange(context, session, { email: newAddress() }, factor);
    const [older] = await linksOf(session.accountId);
    const to = newAddress();
    const holding = await test.context.db.$client.connect();
    let both;
    try {
      await holding.query('begin');
      await holding.query('select from auth.verifications where id = $1 for update', [older?.id]);
      const preparing = prepareAccountEmail(test.context, older?.id ?? '');
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
      const asking = requestEmailChange(context, session, { email: to }, factor);
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(2);
      await holding.query('commit');
      both = Promise.all([preparing, asking]);
    } finally {
      // Never back into the pool, in case its transaction is still open.
      holding.release(true);
    }
    const [sent, asked] = await both;
    expect(sent?.kind).toBe('email-change');
    expect(asked).toEqual({ ok: true, email: to });
    expect((await linksOf(session.accountId)).map(({ value }) => value)).toEqual([
      `${session.accountId} ${to}`,
    ]);
  });

  it('says when the address is the account’s already, and refuses one that isn’t an address', async () => {
    const { session, email } = await signedIn();
    expect(await accountAddress(context, session)).toBe(email);
    expect(await requestEmailChange(context, session, { email }, factor)).toEqual({
      ok: false,
      error: 'same',
    });
    for (const typed of ['not an address', '', undefined, `${'a'.repeat(250)}@example.org`]) {
      expect(await requestEmailChange(context, session, { email: typed }, factor)).toEqual({
        ok: false,
        error: 'invalid',
      });
    }
    expect(await waiting(session.accountId)).toEqual([]);
  });

  it('asks for the password or a passkey however recent the sign-in, sending nothing', async () => {
    const { session } = await signedIn();
    const none = { headers: new Headers(), client };
    expect(await requestEmailChange(context, session, { email: newAddress() }, none)).toEqual({
      ok: false,
      error: 'factor',
    });
    const wrong = testPasswordFactor('not the password');
    expect(await requestEmailChange(context, session, { email: newAddress() }, wrong)).toEqual({
      ok: false,
      error: 'incorrect',
    });
    expect(await waiting(session.accountId)).toEqual([]);
  });

  it('sends one address at most 3 links an hour, answering the same after that (ADR-0017 §5)', async () => {
    const to = newAddress();
    const sent = [];
    for (let i = 0; i < 4; i++) {
      const { session } = await signedIn();
      expect(await requestEmailChange(context, session, { email: to }, factor)).toEqual({
        ok: true,
        email: to,
      });
      sent.push(...(await waiting(session.accountId)));
    }
    expect(sent).toHaveLength(3);
  });

  it('takes 3 requests an hour from one account, whatever the addresses (ADR-0017 §5, clarification)', async () => {
    const { session } = await signedIn();
    const other = await signedIn();
    for (const email of [newAddress(), newAddress(), other.email]) {
      expect(await requestEmailChange(context, session, { email }, factor)).toEqual({
        ok: true,
        email,
      });
    }
    for (const email of [newAddress(), other.email]) {
      expect(await requestEmailChange(context, session, { email }, factor)).toEqual({
        ok: false,
        error: 'later',
      });
    }
    // The last one within the limit was for an account's address: it has no e-mail, and dropped the
    // one before.
    expect(await waiting(session.accountId)).toEqual([]);
    const anHourOn = at(context.clock.now().add({ hours: 1, seconds: 1 }));
    const to = newAddress();
    expect(await requestEmailChange(anHourOn, session, { email: to }, factor)).toEqual({
      ok: true,
      email: to,
    });
  });

  it('takes 12 requests a day from one account, an hour apart (ADR-0017 §5, clarification)', async () => {
    const { session, cookie } = await signedIn();
    // A passkey as the factor of all 15 requests: checking a password is slow by design.
    const authenticator = testAuthenticator();
    const added = await addTestPasskey(context, session, cookie, client, factor, authenticator);
    if (!added.ok) throw new Error(`No passkey: ${added.error}`);
    const start = context.clock.now();
    /** Asks for a new address `hours` after the start. */
    const askAfter = async (hours: number, seconds = 0) => {
      const then = start.add({ hours, seconds });
      const passkey = await testPasskeyFactor(context, session, cookie, 'email', authenticator);
      return requestEmailChange(at(then), session, { email: newAddress() }, passkey);
    };
    for (let hour = 0; hour < 12; hour++) expect((await askAfter(hour)).ok).toBe(true);
    expect(await askAfter(12)).toEqual({ ok: false, error: 'later' });
    expect(await askAfter(23, 3599)).toEqual({ ok: false, error: 'later' });
    expect((await askAfter(24)).ok).toBe(true);
  });

  it('replaces the older link of the account with each new one', async () => {
    const { session } = await signedIn();
    await requestEmailChange(context, session, { email: newAddress() }, factor);
    const first = await linkFor(session.accountId);
    const to = newAddress();
    await requestEmailChange(context, session, { email: to }, factor);
    const second = await linkFor(session.accountId);
    expect(await emailChangeAddress(context, session, first.token)).toEqual({
      ok: false,
      error: 'expired',
    });
    expect(await emailChangeAddress(context, session, second.token)).toEqual({
      ok: true,
      email: to,
    });
  });
});

describe('confirmEmailChange (ADR-0010 §1, §2, ADR-0014 §2)', () => {
  it('makes the new address the account’s once, and tells the previous one', async () => {
    const { session, email } = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to }, factor);
    const { token } = await linkFor(session.accountId);
    expect(await confirmEmailChange(context, session, token)).toEqual({ ok: true, email: to });
    expect(await addressOf(session.accountId)).toBe(to);
    // The notice goes to the previous address, and says nothing of the new one
    // (ADR-0028 §1).
    expect(await waiting(session.accountId)).toEqual([{ kind: 'email-changed', email }]);
    const [row] = await test.context.db
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, session.accountId));
    expect(await prepareAccountEmail(test.context, row?.id ?? '')).toEqual({
      kind: 'email-changed',
      culture: 'en-BE',
      to: email,
      account: session.accountId,
    });
    // The new address signs in, and this device stays signed in.
    expect((await signInWithPassword(test.context, { email: to, password }, client)).ok).toBe(true);
    expect((await signInWithPassword(test.context, { email, password }, client)).ok).toBe(false);
    const [stays] = await test.context.db
      .select()
      .from(sessions)
      .where(eq(sessions.id, session.id));
    expect(stays).toBeDefined();
    expect(await confirmEmailChange(context, session, token)).toEqual({
      ok: false,
      error: 'expired',
    });
  });

  it('works until it expires, and stores only its token’s hash (ADR-0017 §4, SEC-7)', async () => {
    const { session } = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to }, factor);
    const { token } = await linkFor(session.accountId);
    const [link] = await linksOf(session.accountId);
    if (!link) throw new Error('No link');
    expect(link.identifier).not.toContain(token);
    expect(link.value).not.toContain(token);
    const expiry = Temporal.Instant.fromEpochMilliseconds(link.expiresAt.getTime());
    expect(await emailChangeAddress(at(expiry.subtract({ seconds: 1 })), session, token)).toEqual({
      ok: true,
      email: to,
    });
    expect(await confirmEmailChange(at(expiry), session, token)).toEqual({
      ok: false,
      error: 'expired',
    });
    expect(await confirmEmailChange(at(expiry.subtract({ seconds: 1 })), session, token)).toEqual({
      ok: true,
      email: to,
    });
  });

  it('changes nothing for another account, and keeps working for its own (ADR-0017 §2)', async () => {
    const { session, email } = await signedIn();
    const other = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to }, factor);
    const { token } = await linkFor(session.accountId);
    const elsewhere = { ok: false, error: 'other-account' };
    expect(await emailChangeAddress(context, other.session, token)).toEqual(elsewhere);
    expect(await confirmEmailChange(context, other.session, token)).toEqual(elsewhere);
    expect(await addressOf(session.accountId)).toBe(email);
    expect(await addressOf(other.session.accountId)).toBe(other.email);
    expect(await confirmEmailChange(context, session, token)).toEqual({ ok: true, email: to });
  });

  it('lets one of two confirmations at once make the change, and the other find the link used', async () => {
    const { session } = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to }, factor);
    const { token } = await linkFor(session.accountId);
    // The second read the link before the first used it up, and goes on once the first is done,
    // when the address is its own account's already.
    const second = pausedBeforeChanging();
    const confirming = confirmEmailChange(second.context, session, token);
    await second.paused;
    expect(await confirmEmailChange(context, session, token)).toEqual({ ok: true, email: to });
    second.go();
    expect(await confirming).toEqual({ ok: false, error: 'expired' });
    expect(await addressOf(session.accountId)).toBe(to);
    expect(await waiting(session.accountId)).toHaveLength(1);
  });

  it('waits for its e-mail being sent again at that moment, and drops it', async () => {
    const { session } = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to }, factor);
    const [link] = await linksOf(session.accountId);
    const sent = await prepared(session.accountId);
    if (sent?.kind !== 'email-change') throw new Error('No link');
    const holding = await test.context.db.$client.connect();
    let both;
    try {
      // The worker holds the e-mail and waits to write its link.
      await holding.query('begin');
      await holding.query('select from auth.verifications where id = $1 for update', [link?.id]);
      const preparing = prepareAccountEmail(test.context, link?.id ?? '');
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
      const confirming = confirmEmailChange(context, session, sent.link.split('/').at(-1));
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(2);
      await holding.query('commit');
      both = Promise.all([preparing, confirming]);
    } finally {
      // Never back into the pool, in case its transaction is still open.
      holding.release(true);
    }
    const [, confirmed] = await both;
    expect(confirmed).toEqual({ ok: true, email: to });
    expect(await linksOf(session.accountId)).toEqual([]);
    expect((await waiting(session.accountId)).map(({ kind }) => kind)).toEqual(['email-changed']);
  });

  it('answers taken when the address got an account while it was confirming', async () => {
    const { session, email } = await signedIn();
    const other = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to }, factor);
    const { token } = await linkFor(session.accountId);
    // The other account takes the address and hasn't committed when this one looks.
    const racing = await test.context.db.$client.connect();
    try {
      await racing.query('begin');
      await racing.query('update auth.accounts set email = $1 where id = $2', [
        to,
        other.session.accountId,
      ]);
      const { rows } = await racing.query<{ pid: number }>('select pg_backend_pid() as pid');
      const confirming = confirmEmailChange(context, session, token);
      await waitingFor(rows[0]?.pid ?? 0);
      await racing.query('commit');
      expect(await confirming).toEqual({ ok: false, error: 'taken' });
    } finally {
      // Never back into the pool, in case its transaction is still open.
      racing.release(true);
    }
    expect(await addressOf(session.accountId)).toBe(email);
    // The link was kept, and gives the same answer.
    expect(await confirmEmailChange(context, session, token)).toEqual({
      ok: false,
      error: 'taken',
    });
  });

  it('stops a reset link sent to the previous address from working (ADR-0010 §1, §8)', async () => {
    const { session, email } = await signedIn();
    await requestPasswordReset(context, { email });
    const [reset] = await test.context.db
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(
        and(
          eq(accountEmails.accountId, session.accountId),
          eq(accountEmails.kind, 'password-reset'),
        ),
      );
    const resetEmail = await prepareAccountEmail(test.context, reset?.id ?? '');
    if (resetEmail?.kind !== 'password-reset') throw new Error('No reset link');
    await test.context.db.delete(accountEmails).where(eq(accountEmails.id, reset?.id ?? ''));
    await requestEmailChange(context, session, { email: newAddress() }, factor);
    const { token } = await linkFor(session.accountId);
    expect((await confirmEmailChange(context, session, token)).ok).toBe(true);
    const resetToken = resetEmail.link.split('/').at(-1) ?? '';
    expect(
      await setNewPassword(context, { token: resetToken, password: 'a whole new password' }),
    ).toEqual({
      ok: false,
      error: 'expired',
    });
  });

  it('waits for a reset link being made for the previous address, and stops it (ADR-0028 §1)', async () => {
    const { session, email } = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to }, factor);
    const { token } = await linkFor(session.accountId);
    const id = await waitingAccountEmail(context.db, session.accountId);
    const holding = await test.context.db.$client.connect();
    let both;
    try {
      // The worker read the address, and waits to write the link.
      await holding.query('begin');
      await holding.query('lock table auth.verifications in share mode');
      const preparing = prepareAccountEmail(test.context, id);
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
      const confirming = confirmEmailChange(context, session, token);
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(2);
      await holding.query('commit');
      both = Promise.all([preparing, confirming]);
    } finally {
      // Never back into the pool, in case its transaction is still open.
      holding.release(true);
    }
    const [reset, confirmed] = await both;
    expect(confirmed).toEqual({ ok: true, email: to });
    if (reset?.kind !== 'password-reset') throw new Error('No reset link');
    expect(reset.to).toBe(email);
    expect(await resetLink(context, reset.link.split('/').at(-1))).toBeNull();
  });

  it('sends a reset link that waited for the change to the new address (ADR-0028 §1)', async () => {
    const { session } = await signedIn();
    const to = newAddress();
    const id = await waitingAccountEmail(context.db, session.accountId);
    const changing = await test.context.db.$client.connect();
    let preparing;
    try {
      await changing.query('begin');
      await changing.query('update auth.accounts set email = $1 where id = $2', [
        to,
        session.accountId,
      ]);
      preparing = prepareAccountEmail(test.context, id);
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
      await changing.query('commit');
    } finally {
      // Never back into the pool, in case its transaction is still open.
      changing.release(true);
    }
    const reset = await preparing;
    if (reset?.kind !== 'password-reset') throw new Error('No reset link');
    expect(reset.to).toBe(to);
    expect(await resetLink(context, reset.link.split('/').at(-1))).toMatchObject({ code: null });
  });

  it('stops an unsubscribe link sent to the previous address from working (ADR-0018 §2)', async () => {
    const { session } = await signedIn();
    // Made as an e-mail to the previous address makes it: stored only as its hash.
    const unsubscribeToken = 'an-unsubscribe-link-to-the-previous-address';
    await test.context.db.insert(unsubscribeTokens).values({
      tokenHash: createHash('sha256').update(unsubscribeToken).digest('base64url'),
      accountId: session.accountId,
      expiresAt: new Date(context.clock.now().add({ hours: 24 }).epochMilliseconds),
    });
    expect(await unsubscribeLinkWorks(context, unsubscribeToken)).toBe(true);
    await requestEmailChange(context, session, { email: newAddress() }, factor);
    const { token } = await linkFor(session.accountId);
    expect((await confirmEmailChange(context, session, token)).ok).toBe(true);
    expect(await unsubscribeLinkWorks(context, unsubscribeToken)).toBe(false);
  });

  it('refuses a link that expired, or never was one', async () => {
    const { session, email } = await signedIn();
    await requestEmailChange(context, session, { email: newAddress() }, factor);
    const { token } = await linkFor(session.accountId);
    await expireLinks(session.accountId, context.clock.now().subtract({ milliseconds: 1 }));
    const expired = { ok: false, error: 'expired' };
    expect(await emailChangeAddress(context, session, token)).toEqual(expired);
    expect(await confirmEmailChange(context, session, token)).toEqual(expired);
    expect(await confirmEmailChange(context, session, 'not-a-token')).toEqual(expired);
    expect(await confirmEmailChange(context, session, 'x'.repeat(257))).toEqual(expired);
    expect(await confirmEmailChange(context, session, undefined)).toEqual(expired);
    expect(await addressOf(session.accountId)).toBe(email);
  });

  it('refuses an address that got an account since, changing nothing', async () => {
    const { session, email } = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to }, factor);
    const { token } = await linkFor(session.accountId);
    await createTestAccount(test.context.auth, { email: to, password });
    expect(await confirmEmailChange(context, session, token)).toEqual({
      ok: false,
      error: 'taken',
    });
    expect(await addressOf(session.accountId)).toBe(email);
    expect(await waiting(session.accountId)).toEqual([]);
    // The link is kept, and gives the same answer again.
    expect(await linksOf(session.accountId)).toHaveLength(1);
    expect(await confirmEmailChange(context, session, token)).toEqual({
      ok: false,
      error: 'taken',
    });
  });

  it('sends no link to an address that got an account before it went out', async () => {
    const { session } = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to }, factor);
    await createTestAccount(test.context.auth, { email: to, password });
    const [row] = await waiting(session.accountId);
    expect(row?.kind).toBe('email-change');
    const [queued] = await test.context.db
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, session.accountId));
    expect(await prepareAccountEmail(test.context, queued?.id ?? '')).toBeNull();
    expect(await waiting(session.accountId)).toEqual([]);
  });
});

describe('deleteExpiredLinks (ADR-0012 §5, clarification)', () => {
  it('deletes a link to a new address 7 days after it expired', async () => {
    const { session } = await signedIn();
    await requestEmailChange(context, session, { email: newAddress() }, factor);
    const { token } = await linkFor(session.accountId);
    await expireLinks(
      session.accountId,
      context.clock.now().subtract({ hours: 7 * 24, seconds: 1 }),
    );
    await deleteExpiredLinks(context);
    expect(await linksOf(session.accountId)).toEqual([]);
    expect(await emailChangeAddress(context, session, token)).toEqual({
      ok: false,
      error: 'expired',
    });
  });
});
