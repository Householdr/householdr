import { lockWaits, recordingLogger } from '@householdr/application/testing';
import { accountEmails, credentials, rateLimits, sessions, type JobQueue } from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Cookie } from './cookies';
import { accountHasPassword } from './account';
import { prepareAccountEmail } from './account-emails';
import { emailChangeAddress, requestEmailChange } from './email-change';
import { confirmAddingPasskey, passkeyOptions } from './passkeys';
import { changePassword } from './password-change';
import { requestPasswordReset, setNewPassword, type PasswordResetContext } from './password-reset';
import { currentSession, type Session } from './sessions';
import { signInWithPassword } from './sign-in';
import {
  addTestPasskey,
  createTestAccount,
  giveTestCalendar,
  giveTestRecoveryCodes,
  startTestQueue,
  testAuthenticator,
  testPasskeyFactor,
  testPasswordFactor,
  testSignInContext,
} from './testing';

// Setting or changing the password from the security page (ADR-0010 §2, ADR-0018 §2, ADR-0028 §3),
// on a real database (TEST-11). Invented accounts (TEST-8).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasswordResetContext & { logger: ReturnType<typeof recordingLogger> };
let breach: 'breached' | 'not-breached' | 'unknown' = 'not-breached';

beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = {
    ...test.context,
    queue,
    logger: recordingLogger(),
    checkBreach: () => Promise.resolve(breach),
  };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});
beforeEach(async () => {
  breach = 'not-breached';
  context.logger.lines.splice(0);
  await test.context.db.delete(rateLimits);
});

const password = 'correct horse battery staple';
const newPassword = 'a kettle of tea on a quiet morning';
const client = { address: '192.0.2.1', userAgent: null };
/** The password the accounts have, as the form sends it to show it's their holder (ADR-0028 §3). */
const factor = testPasswordFactor(password);
let next = 0;

const headersWith = (cookie: Cookie) =>
  new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` });

/** Signs in to `email` with `typed`: the session and its cookie, or the error. */
const signInWithCookie = async (email: string, typed: string) => {
  const result = await signInWithPassword(test.context, { email, password: typed }, client);
  if (!result.ok) return result.error;
  const [cookie] = result.cookies;
  if (!cookie) throw new Error('No cookie');
  const { session } = await currentSession(test.context.auth, headersWith(cookie));
  if (!session) throw new Error('No session');
  return { session, cookie };
};

/** Signs in to `email` with `typed`: the session, or the error. */
const signIn = async (email: string, typed: string) => {
  const result = await signInWithCookie(email, typed);
  return typeof result === 'string' ? result : result.session;
};

/** A new account with a password, signed in on two devices: this one and another. */
const signedIn = async () => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  const [here, other] = [await signInWithCookie(email, password), await signIn(email, password)];
  if (typeof here === 'string' || typeof other === 'string') throw new Error('Not signed in');
  return { ...here, other, email };
};

/**
 * Gives the account of `person` a passkey and takes away its password, as an account that signs in
 * with passkeys only: the authenticator that holds the passkey.
 */
const passkeyOnly = async (person: { session: Session; cookie: Cookie }) => {
  const authenticator = testAuthenticator();
  const added = await addTestPasskey(
    context,
    person.session,
    person.cookie,
    client,
    testPasswordFactor(password),
    authenticator,
  );
  if (!added.ok) throw new Error(`No passkey: ${added.error}`);
  await test.context.db.delete(credentials).where(eq(credentials.userId, person.session.accountId));
  return authenticator;
};

/** Asks for a reset link for `email` and returns its token, as the worker would send it. */
const resetToken = async (accountId: string, email: string) => {
  await requestPasswordReset(context, { email });
  const [row] = await test.context.db
    .select({ id: accountEmails.id })
    .from(accountEmails)
    .where(and(eq(accountEmails.accountId, accountId), eq(accountEmails.kind, 'password-reset')));
  const prepared = await prepareAccountEmail(context, row?.id ?? '');
  if (prepared?.kind !== 'password-reset') throw new Error('No link');
  return prepared.link.split('/').at(-1) ?? '';
};

/** The kinds of the account e-mails waiting for `accountId`. */
const waiting = async (accountId: string) =>
  (
    await test.context.db
      .select({ kind: accountEmails.kind })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, accountId))
  ).map((row) => row.kind);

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

/** The account's password rows. */
const passwordRows = (accountId: string) =>
  test.context.db
    .select({ id: credentials.id })
    .from(credentials)
    .where(eq(credentials.userId, accountId));

const sessionExists = async (session: Session) =>
  (await test.context.db.select().from(sessions).where(eq(sessions.id, session.id))).length > 0;

describe('changePassword (ADR-0010 §2, ADR-0028 §3)', () => {
  it('replaces the password, e-mails the member, and leaves other devices signed in', async () => {
    const { session, other, email } = await signedIn();
    const hasCalendar = await giveTestCalendar(test.context.db, session.accountId);
    expect(await accountHasPassword(context, session)).toBe(true);
    expect(await changePassword(context, session, { password: newPassword }, factor)).toEqual({
      ok: true,
    });
    expect(await signIn(email, password)).toBe('incorrect');
    expect(await signIn(email, newPassword)).toMatchObject({ accountId: session.accountId });
    expect(await waiting(session.accountId)).toEqual(['password-set']);
    expect(await sessionExists(other)).toBe(true);
    expect(await hasCalendar()).toBe(true);
  });

  it('adds a first password to an account that signs in with passkeys only, with a passkey', async () => {
    const person = await signedIn();
    const { session, cookie, email } = person;
    const authenticator = await passkeyOnly(person);
    expect(await accountHasPassword(context, session)).toBe(false);
    const withPasskey = await testPasskeyFactor(
      context,
      session,
      cookie,
      'password',
      authenticator,
    );
    expect(await changePassword(context, session, { password: newPassword }, withPasskey)).toEqual({
      ok: true,
    });
    expect(await accountHasPassword(context, session)).toBe(true);
    expect(await signIn(email, newPassword)).toMatchObject({ accountId: session.accountId });
    expect(await waiting(session.accountId)).toEqual(['passkey-added', 'password-set']);
  });

  it('waits for a first password another change adds at the same moment, and replaces it', async () => {
    const person = await signedIn();
    const { session, email, cookie } = person;
    const authenticator = await passkeyOnly(person);
    // Answered before the other change starts, so this one's first wait is for the other's row.
    const withPasskey = await testPasskeyFactor(
      context,
      session,
      cookie,
      'password',
      authenticator,
    );
    const other = await test.context.db.$client.connect();
    try {
      // Not yet committed: this change can't see it, and the database's one-password index refuses
      // a second.
      await other.query('begin');
      await other.query(
        `insert into auth.credentials (account_id, provider_id, user_id, password)
         values ($1::text, 'credential', $1::uuid, 'the hash of the other password')`,
        [session.accountId],
      );
      const adding = await other.query<{ pid: number }>('select pg_backend_pid() as pid');
      const changing = changePassword(context, session, { password: newPassword }, withPasskey);
      await waitingFor(adding.rows[0]?.pid ?? 0);
      await other.query('commit');
      expect(await changing).toEqual({ ok: true });
    } finally {
      // Never back into the pool, in case its transaction is still open.
      other.release(true);
    }
    expect(await passwordRows(session.accountId)).toHaveLength(1);
    expect(await signIn(email, newPassword)).toMatchObject({ accountId: session.accountId });
  });

  it('replaces a first password another change is adding while it runs, never deadlocking', async () => {
    const person = await signedIn();
    const { session, email, cookie } = person;
    const authenticator = await passkeyOnly(person);
    // Answered before the other change starts, so this one's first wait is for the other's row.
    const withPasskey = await testPasskeyFactor(
      context,
      session,
      cookie,
      'password',
      authenticator,
    );
    const pause = await test.context.db.$client.connect();
    const other = await test.context.db.$client.connect();
    try {
      const [pausing, adding] = await Promise.all(
        [pause, other].map((connection) =>
          connection.query<{ pid: number }>('select pg_backend_pid() as pid'),
        ),
      );
      await pause.query('select pg_advisory_lock(241)');
      // The other change's row goes into the one-password index first. Its foreign key is checked
      // at the end of the statement, which first waits here, until this change has started.
      const added = other.query(
        `with added as (
           insert into auth.credentials (account_id, provider_id, user_id, password)
           values ($1::text, 'credential', $1::uuid, 'the hash of the other password') returning id
         )
         select pg_advisory_xact_lock(241) from added`,
        [session.accountId],
      );
      await waitingFor(pausing?.rows[0]?.pid ?? 0);
      const changing = changePassword(context, session, { password: newPassword }, withPasskey);
      // The change waits for the other's row in the index, holding whatever it holds by then.
      await waitingFor(adding?.rows[0]?.pid ?? 0);
      await pause.query('select pg_advisory_unlock(241)');
      const [, changed] = await Promise.all([added, changing]);
      expect(changed).toEqual({ ok: true });
    } finally {
      pause.release(true);
      other.release(true);
    }
    expect(await passwordRows(session.accountId)).toHaveLength(1);
    expect(await signIn(email, newPassword)).toMatchObject({ accountId: session.accountId });
  });

  it.each(['reset', 'change'] as const)(
    'leaves the password of a reset sent at the same moment as a first one, the %s going first',
    async (first) => {
      const person = await signedIn();
      const { session, email, cookie } = person;
      const authenticator = await passkeyOnly(person);
      const withPasskey = await testPasskeyFactor(
        context,
        session,
        cookie,
        'password',
        authenticator,
      );
      const token = await resetToken(session.accountId, email);
      const [code] = await giveTestRecoveryCodes(context, session.accountId);
      const fromReset = 'a password from the reset link';
      const start = {
        reset: () => setNewPassword(context, { token, password: fromReset, code }),
        change: () => changePassword(context, session, { password: newPassword }, withPasskey),
      };
      // The first has written its password, and waits to queue its e-mail.
      const [written, goOn] = [Promise.withResolvers<null>(), Promise.withResolvers<null>()];
      const send = queue.send.bind(queue);
      vi.spyOn(queue, 'send').mockImplementationOnce(async (...args: Parameters<typeof send>) => {
        written.resolve(null);
        await goOn.promise;
        return send(...args);
      });
      const one = start[first]();
      let two;
      try {
        await Promise.race([written.promise, one]);
        two = start[first === 'reset' ? 'change' : 'reset']();
        await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
      } finally {
        goOn.resolve(null);
        vi.restoreAllMocks();
      }
      // The reset ends the session, so a change that comes after it isn't made.
      expect(await Promise.all([one, two])).toEqual(
        first === 'reset'
          ? [{ ok: true }, { ok: false, error: 'factor' }]
          : [{ ok: true }, { ok: true }],
      );
      expect(await passwordRows(session.accountId)).toHaveLength(1);
      expect(await sessionExists(session)).toBe(false);
      expect(await signIn(email, newPassword)).toBe('incorrect');
      expect(await signIn(email, fromReset)).toMatchObject({ accountId: session.accountId });
    },
  );

  it('adds one password row when two first passwords are sent at once', async () => {
    const person = await signedIn();
    const { session, cookie } = person;
    const authenticator = await passkeyOnly(person);
    // A passkey each: two answers of one authenticator at once could reach the library in either
    // order, and it refuses a signature counter lower than the last one it saw.
    const another = testAuthenticator();
    // Its first passkey confirms adding the other, as the account has no password.
    const adding = await testPasskeyFactor(context, session, cookie, 'add-passkey', authenticator);
    expect(await addTestPasskey(context, session, cookie, client, adding, another)).toEqual({
      ok: true,
    });
    const [first, second] = [
      await testPasskeyFactor(context, session, cookie, 'password', authenticator),
      await testPasskeyFactor(context, session, cookie, 'password', another),
    ];
    const results = await Promise.all([
      changePassword(context, session, { password: newPassword }, first),
      changePassword(context, session, { password: 'another long new password' }, second),
    ]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    const rows = await test.context.db
      .select({ id: credentials.id })
      .from(credentials)
      .where(eq(credentials.userId, session.accountId));
    expect(rows).toHaveLength(1);
  });

  it('asks for the password or a passkey however recent the sign-in, changing nothing', async () => {
    const { session, email } = await signedIn();
    const none = { headers: new Headers(), client };
    expect(await changePassword(context, session, { password: newPassword }, none)).toEqual({
      ok: false,
      error: 'factor',
    });
    expect(
      await changePassword(
        context,
        session,
        { password: newPassword },
        testPasswordFactor('not the password'),
      ),
    ).toEqual({ ok: false, error: 'incorrect' });
    expect(await signIn(email, password)).toMatchObject({ accountId: session.accountId });
    expect(await waiting(session.accountId)).toEqual([]);
  });

  it.each([
    ['too-short', 'eleven char'],
    ['too-long', 'x'.repeat(129)],
    ['too-short', undefined],
  ])('refuses a password that is %s, changing nothing', async (error, typed) => {
    const { session, email } = await signedIn();
    expect(await changePassword(context, session, { password: typed }, factor)).toEqual({
      ok: false,
      error,
    });
    expect(await signIn(email, password)).toMatchObject({ accountId: session.accountId });
    expect(await waiting(session.accountId)).toEqual([]);
  });

  it('refuses one of the most used passwords, whether or not breaches are checked', async () => {
    const { session } = await signedIn();
    for (const checkBreach of [undefined, () => Promise.resolve('not-breached' as const)]) {
      const checking = { ...context, checkBreach };
      for (const password of ['passwordpassword', 'PasswordPassword', '123456789012']) {
        expect(await changePassword(checking, session, { password }, factor)).toEqual({
          ok: false,
          error: 'breached',
        });
      }
    }
  });

  it('refuses a breached password, and accepts one it couldn’t check, logging only that', async () => {
    const { session, email } = await signedIn();
    breach = 'breached';
    expect(await changePassword(context, session, { password: newPassword }, factor)).toEqual({
      ok: false,
      error: 'breached',
    });
    expect(await signIn(email, password)).toMatchObject({ accountId: session.accountId });
    breach = 'unknown';
    expect(await changePassword(context, session, { password: newPassword }, factor)).toEqual({
      ok: true,
    });
    expect(context.logger.lines).toEqual([
      { level: 'warn', event: 'password.breach-check-missed', fields: {} },
    ]);
  });

  it.each([
    ['sent', true],
    ['not sent yet', false],
  ])(
    'ends a change of address, %s, and a confirmation to add a passkey (ADR-0028 §3)',
    async (_, send) => {
      const { session, other, cookie } = await signedIn();
      const someone = await signedIn();
      /** Asks for a new address, and confirms adding a passkey: what each needs to go on. */
      const underWay = async (by: Session) => {
        const email = `new-${String(++next)}@example.org`;
        await requestEmailChange(context, by, { email }, factor);
        const [row] = await test.context.db
          .select({ id: accountEmails.id })
          .from(accountEmails)
          .where(eq(accountEmails.email, email));
        const id = row?.id ?? '';
        const prepare = async () => {
          const sent = await prepareAccountEmail(context, id);
          return sent?.kind === 'email-change' ? sent.link.split('/').at(-1) : undefined;
        };
        const link = send ? await prepare() : undefined;
        const adding = await confirmAddingPasskey(context, by, factor);
        if (!adding.ok) throw new Error(`Not confirmed: ${adding.error}`);
        return { link: async () => link ?? (await prepare()), token: adding.token };
      };
      // On the account's other device, and in another account.
      const [mine, theirs] = [await underWay(other), await underWay(someone.session)];

      expect((await changePassword(context, session, { password: newPassword }, factor)).ok).toBe(
        true,
      );

      expect(await emailChangeAddress(context, other, await mine.link())).toEqual({
        ok: false,
        error: 'expired',
      });
      expect(await waiting(session.accountId)).toEqual(['password-set']);
      expect(await passkeyOptions(context, other, mine.token, headersWith(cookie))).toEqual({
        ok: false,
        error: 'factor',
      });
      // Another account's go on.
      expect((await emailChangeAddress(context, someone.session, await theirs.link())).ok).toBe(
        true,
      );
      expect(await waiting(someone.session.accountId)).toEqual(['email-change']);
      expect(
        await passkeyOptions(context, someone.session, theirs.token, headersWith(someone.cookie)),
      ).toMatchObject({ ok: true });
    },
  );

  it('waits for a link given its token as its e-mail goes out, and ends it too', async () => {
    const { session } = await signedIn();
    await requestEmailChange(
      context,
      session,
      { email: `new-${String(++next)}@example.org` },
      factor,
    );
    const [row] = await test.context.db
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, session.accountId));
    const holding = await test.context.db.$client.connect();
    let both;
    try {
      // The worker waits to give the link its token.
      await holding.query('begin');
      await holding.query('select from auth.verifications where id = $1 for update', [row?.id]);
      const preparing = prepareAccountEmail(context, row?.id ?? '');
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
      const changing = changePassword(context, session, { password: newPassword }, factor);
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(2);
      await holding.query('commit');
      both = Promise.all([preparing, changing]);
    } finally {
      // Never back into the pool, in case its transaction is still open.
      holding.release(true);
    }
    const [sent, changed] = await both;
    if (sent?.kind !== 'email-change') throw new Error('No link');
    expect(changed).toEqual({ ok: true });
    expect(await emailChangeAddress(context, session, sent.link.split('/').at(-1))).toEqual({
      ok: false,
      error: 'expired',
    });
  });

  it('refuses a sign-in under way with the password from before, and keeps the other devices', async () => {
    const { session, other, email } = await signedIn();
    // The change has written the password, and waits to queue its e-mail.
    const [written, goOn] = [Promise.withResolvers<null>(), Promise.withResolvers<null>()];
    const send = queue.send.bind(queue);
    vi.spyOn(queue, 'send').mockImplementationOnce(async (...args: Parameters<typeof send>) => {
      written.resolve(null);
      await goOn.promise;
      return send(...args);
    });
    const changing = changePassword(context, session, { password: newPassword }, factor);
    let signingIn;
    try {
      await Promise.race([written.promise, changing]);
      signingIn = signIn(email, password);
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
    } finally {
      goOn.resolve(null);
      vi.restoreAllMocks();
    }
    expect(await Promise.all([changing, signingIn])).toEqual([{ ok: true }, 'incorrect']);
    const left = await test.context.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, session.accountId));
    expect(left.map(({ id }) => id).sort()).toEqual([session.id, other.id].sort());
  });

  it('changes only the account signed in', async () => {
    const [robin, sam] = [await signedIn(), await signedIn()];
    await changePassword(context, robin.session, { password: newPassword }, factor);
    expect(await signIn(sam.email, password)).toMatchObject({ accountId: sam.session.accountId });
    expect(await waiting(sam.session.accountId)).toEqual([]);
  });
});
