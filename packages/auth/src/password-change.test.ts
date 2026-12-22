import { recordingLogger } from '@householdr/application/testing';
import { accountEmails, credentials, jobQueue, sessions, type JobQueue } from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Cookie } from './cookies';
import { accountHasPassword } from './account';
import { changePassword } from './password-change';
import type { PasswordResetContext } from './password-reset';
import { currentSession, type Session } from './sessions';
import { signInWithPassword } from './sign-in';
import { createTestAccount, testSignInContext } from './testing';

// Setting or changing the password from the security page (ADR-0010 §2, §6, ADR-0018 §2), on a
// real database (TEST-11). Invented accounts (TEST-8).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasswordResetContext & { logger: ReturnType<typeof recordingLogger> };
let breach: 'breached' | 'not-breached' | 'unknown' = 'not-breached';

beforeAll(async () => {
  test = await testSignInContext();
  queue = await jobQueue(test.context.db).start();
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
beforeEach(() => {
  breach = 'not-breached';
  context.logger.lines.splice(0);
});

const password = 'correct horse battery staple';
const newPassword = 'a kettle of tea on a quiet morning';
const client = { address: '192.0.2.1', userAgent: null };
let next = 0;

const headersWith = (cookie: Cookie) =>
  new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` });

/** Signs in to `email` with `typed`: the session, or the error. */
const signIn = async (email: string, typed: string) => {
  const result = await signInWithPassword(test.context, { email, password: typed }, client);
  if (!result.ok) return result.error;
  const [cookie] = result.cookies;
  if (!cookie) throw new Error('No cookie');
  const { session } = await currentSession(test.context.auth, headersWith(cookie));
  if (!session) throw new Error('No session');
  return session;
};

/** A new account with a password, signed in on two devices: this one and another. */
const signedIn = async () => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  const [session, other] = [await signIn(email, password), await signIn(email, password)];
  if (typeof session === 'string' || typeof other === 'string') throw new Error('Not signed in');
  return { session, other, email };
};

/** Makes the session's sign-in 11 minutes old, by the context's clock (ADR-0010 §6). */
const signedInLongAgo = async (session: Session) => {
  const at = new Date(context.clock.now().subtract({ minutes: 11 }).epochMilliseconds);
  await test.context.db.update(sessions).set({ createdAt: at }).where(eq(sessions.id, session.id));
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

describe('changePassword (ADR-0010 §2, §6)', () => {
  it('replaces the password, e-mails the member, and leaves other devices signed in', async () => {
    const { session, other, email } = await signedIn();
    expect(await accountHasPassword(context, session)).toBe(true);
    expect(await changePassword(context, session, { password: newPassword })).toEqual({
      ok: true,
    });
    expect(await signIn(email, password)).toBe('incorrect');
    expect(await signIn(email, newPassword)).toMatchObject({ accountId: session.accountId });
    expect(await waiting(session.accountId)).toEqual(['password-set']);
    expect(await sessionExists(other)).toBe(true);
  });

  it('adds a first password to an account that signs in with passkeys only', async () => {
    const { session, email } = await signedIn();
    await test.context.db.delete(credentials).where(eq(credentials.userId, session.accountId));
    expect(await accountHasPassword(context, session)).toBe(false);
    expect(await changePassword(context, session, { password: newPassword })).toEqual({
      ok: true,
    });
    expect(await accountHasPassword(context, session)).toBe(true);
    expect(await signIn(email, newPassword)).toMatchObject({ accountId: session.accountId });
    expect(await waiting(session.accountId)).toEqual(['password-set']);
  });

  it('waits for a first password a reset adds at the same moment, and replaces it', async () => {
    const { session, email } = await signedIn();
    await test.context.db.delete(credentials).where(eq(credentials.userId, session.accountId));
    const reset = await test.context.db.$client.connect();
    try {
      // As the library adds one when a reset link is used, not yet committed: the change can't
      // see it, and the database's one-password index refuses a second.
      await reset.query('begin');
      await reset.query(
        `insert into auth.credentials (account_id, provider_id, user_id, password)
         values ($1::text, 'credential', $1::uuid, 'the hash of the reset’s password')`,
        [session.accountId],
      );
      const resetting = await reset.query<{ pid: number }>('select pg_backend_pid() as pid');
      const changing = changePassword(context, session, { password: newPassword });
      await waitingFor(resetting.rows[0]?.pid ?? 0);
      await reset.query('commit');
      expect(await changing).toEqual({ ok: true });
    } finally {
      // Never back into the pool, in case its transaction is still open.
      reset.release(true);
    }
    expect(await passwordRows(session.accountId)).toHaveLength(1);
    expect(await signIn(email, newPassword)).toMatchObject({ accountId: session.accountId });
  });

  it('replaces a first password a reset is adding while the change runs, never deadlocking', async () => {
    const { session, email } = await signedIn();
    await test.context.db.delete(credentials).where(eq(credentials.userId, session.accountId));
    const pause = await test.context.db.$client.connect();
    const reset = await test.context.db.$client.connect();
    try {
      const [pausing, resetting] = await Promise.all(
        [pause, reset].map((connection) =>
          connection.query<{ pid: number }>('select pg_backend_pid() as pid'),
        ),
      );
      await pause.query('select pg_advisory_lock(241)');
      // The reset's row goes into the one-password index first. Its foreign key is checked at the
      // end of the statement, which first waits here, until the change has started.
      const added = reset.query(
        `with added as (
           insert into auth.credentials (account_id, provider_id, user_id, password)
           values ($1::text, 'credential', $1::uuid, 'the hash of the reset’s password') returning id
         )
         select pg_advisory_xact_lock(241) from added`,
        [session.accountId],
      );
      await waitingFor(pausing?.rows[0]?.pid ?? 0);
      const changing = changePassword(context, session, { password: newPassword });
      // The change waits for the reset's row in the index, holding whatever it holds by then.
      await waitingFor(resetting?.rows[0]?.pid ?? 0);
      await pause.query('select pg_advisory_unlock(241)');
      const [, changed] = await Promise.all([added, changing]);
      expect(changed).toEqual({ ok: true });
    } finally {
      pause.release(true);
      reset.release(true);
    }
    expect(await passwordRows(session.accountId)).toHaveLength(1);
    expect(await signIn(email, newPassword)).toMatchObject({ accountId: session.accountId });
  });

  it('adds one password row when two first passwords are sent at once', async () => {
    const { session } = await signedIn();
    await test.context.db.delete(credentials).where(eq(credentials.userId, session.accountId));
    const results = await Promise.all([
      changePassword(context, session, { password: newPassword }),
      changePassword(context, session, { password: 'another long new password' }),
    ]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    const rows = await test.context.db
      .select({ id: credentials.id })
      .from(credentials)
      .where(eq(credentials.userId, session.accountId));
    expect(rows).toHaveLength(1);
  });

  it('asks to confirm it is them first when the sign-in isn’t recent, changing nothing', async () => {
    const { session, email } = await signedIn();
    await signedInLongAgo(session);
    expect(await changePassword(context, session, { password: newPassword })).toEqual({
      ok: false,
      error: 'confirm',
    });
    expect(await signIn(email, password)).toMatchObject({ accountId: session.accountId });
    expect(await waiting(session.accountId)).toEqual([]);
  });

  it.each([
    ['too-short', 'eleven char'],
    ['too-long', 'x'.repeat(129)],
    ['too-short', undefined],
  ])('refuses a password that is %s, changing nothing', async (error, typed) => {
    const { session, email } = await signedIn();
    expect(await changePassword(context, session, { password: typed })).toEqual({
      ok: false,
      error,
    });
    expect(await signIn(email, password)).toMatchObject({ accountId: session.accountId });
    expect(await waiting(session.accountId)).toEqual([]);
  });

  it('refuses a breached password, and accepts one it couldn’t check, logging only that', async () => {
    const { session, email } = await signedIn();
    breach = 'breached';
    expect(await changePassword(context, session, { password: newPassword })).toEqual({
      ok: false,
      error: 'breached',
    });
    expect(await signIn(email, password)).toMatchObject({ accountId: session.accountId });
    breach = 'unknown';
    expect(await changePassword(context, session, { password: newPassword })).toEqual({
      ok: true,
    });
    expect(context.logger.lines).toEqual([
      { level: 'warn', event: 'password.breach-check-missed', fields: {} },
    ]);
  });

  it('changes only the account signed in', async () => {
    const [robin, sam] = [await signedIn(), await signedIn()];
    await changePassword(context, robin.session, { password: newPassword });
    expect(await signIn(sam.email, password)).toMatchObject({ accountId: sam.session.accountId });
    expect(await waiting(sam.session.accountId)).toEqual([]);
  });
});
