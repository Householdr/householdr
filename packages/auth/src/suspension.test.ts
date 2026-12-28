import { recordingLogger, settableClock } from '@householdr/application/testing';
import {
  accountEmails,
  accountPushes,
  accounts,
  dataExports,
  isSuspended,
  sessions,
  suspensions,
  verifications,
  type JobQueue,
} from '@householdr/db';
import { eq, like, or, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prepareAccountEmail, queueAccountEmail } from './account-emails';
import type { Cookie } from './cookies';
import { requestEmailChange } from './email-change';
import { passkeyChallenge, signInWithPasskey } from './passkey-sign-in';
import { requestPasswordReset } from './password-reset';
import { currentSession, sessionCookie } from './sessions';
import { signInWithPassword } from './sign-in';
import { deleteOldSuspensions, liftSuspension, suspendAccount, useAccount } from './suspension';
import {
  addTestPasskey,
  createTestAccount,
  giveTestCalendar,
  giveTestRecoveryCodes,
  lastTestRecoveryCode,
  startTestQueue,
  testAuthenticator,
  testCodeFactor,
  testPasswordFactor,
  testSignInContext,
  totpCode,
  turnOnTestTwoFactor,
} from './testing';
import { signInWithCode } from './two-factor-sign-in';
import type { TwoFactorContext } from './two-factor';

// Suspending an account, and lifting that (ADR-0018 §8, clarifications), on a real database
// (TEST-11). What it does in households is tested with them.

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: TwoFactorContext;
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue, logger: recordingLogger() };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const site = 'https://householdr.example.org';
const password = 'correct horse battery staple';
const client = { address: '192.0.2.1', userAgent: null, browser: 'a-browser' };
const headersWith = (...cookies: Cookie[]) =>
  new Headers({
    origin: site,
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
  });

let next = 0;
const newAccount = async () => {
  const email = `person-${String(++next)}@example.org`;
  return { id: await createTestAccount(context.auth, { email, password }), email };
};
const signIn = (email: string) => signInWithPassword(context, { email, password }, client);
const signedIn = async (email: string) => {
  const result = await signIn(email);
  if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
  const { session } = await currentSession(context.auth, headersWith(...result.cookies));
  const cookie = result.cookies.find(({ name }) => name === sessionCookie);
  if (!session || !cookie) throw new Error('No session.');
  return { session, cookie };
};

const suspend = (email: string, preview = false, using: typeof context = context) =>
  suspendAccount(using, { email, reason: 'taken-over', caseNumber: '2026-1' }, { preview });

const sessionsOf = (id: string) =>
  context.db.select().from(sessions).where(eq(sessions.userId, id));
const logOf = (id: string) =>
  context.db.select().from(suspensions).where(eq(suspensions.accountId, id));

describe('suspending an account (ADR-0018 §8, clarifications)', () => {
  it('ends its sessions, its calendar’s address, its links, its unsent e-mails and pushes, and its data export', async () => {
    const { id, email } = await newAccount();
    const { session } = await signedIn(email);
    const hasCalendar = await giveTestCalendar(context.db, id);
    await requestPasswordReset(context, { email });
    const change = { email: `new-${String(++next)}@example.org` };
    await requestEmailChange(context, session, change, testPasswordFactor(password));
    const waiting = await context.db
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, id));
    for (const row of waiting) expect(await prepareAccountEmail(context, row.id)).not.toBeNull();
    const links = async () =>
      (
        await context.db
          .select({ purpose: verifications.purpose })
          .from(verifications)
          .where(or(eq(verifications.value, id), like(verifications.value, `${id} %`)))
      ).map(({ purpose }) => purpose);
    expect((await links()).sort()).toEqual(['email-change', 'password-reset']);
    const expiresAt = new Date(context.clock.now().add({ hours: 24 }).epochMilliseconds);
    await context.db.insert(dataExports).values({ accountId: id, file: '{}', expiresAt });
    const push = { kind: 'child-removed' as const, accountId: id, at: new Date() };
    await context.db.insert(accountPushes).values(push);
    expect(await suspend(email)).toEqual({
      ok: true,
      accountId: id,
      effects: [],
      onlyGuardianOf: [],
    });
    expect(await isSuspended(context.db, id)).toBe(true);
    expect(await sessionsOf(id)).toEqual([]);
    expect(await hasCalendar()).toBe(false);
    expect(await links()).toEqual([]);
    expect(
      await context.db.select().from(accountEmails).where(eq(accountEmails.accountId, id)),
    ).toEqual([]);
    expect(await context.db.$count(dataExports, eq(dataExports.accountId, id))).toBe(0);
    expect(await context.db.$count(accountPushes, eq(accountPushes.accountId, id))).toBe(0);
    expect(await logOf(id)).toMatchObject([
      { reason: 'taken-over', caseNumber: '2026-1', endedAt: null },
    ]);
  });

  it('changes nothing as a preview, which says the same', async () => {
    const { id, email } = await newAccount();
    await signedIn(email);
    expect(await suspend(email, true)).toEqual({
      ok: true,
      accountId: id,
      effects: [],
      onlyGuardianOf: [],
    });
    expect(await isSuspended(context.db, id)).toBe(false);
    expect(await sessionsOf(id)).toHaveLength(1);
    expect(await logOf(id)).toEqual([]);
  });

  it('takes one account, a reason from the list and a case number, once', async () => {
    const { id, email } = await newAccount();
    for (const input of [
      { email, reason: 'something else', caseNumber: '1' },
      { email, reason: 'misuse', caseNumber: 'Robin, who called' },
      { email, reason: 'misuse' },
      { email: 'nobody', reason: 'misuse', caseNumber: '1' },
      { account: 'not-an-id', reason: 'misuse', caseNumber: '1' },
      { account: id, email, reason: 'misuse', caseNumber: '1' },
      { reason: 'misuse', caseNumber: '1' },
    ]) {
      expect(await suspendAccount(context, input, { preview: false })).toEqual({
        ok: false,
        error: 'invalid',
      });
    }
    expect(await suspend('nobody@example.org')).toEqual({ ok: false, error: 'not-found' });
    expect(await suspend(email.toUpperCase())).toMatchObject({ ok: true });
    expect(await suspend(email)).toEqual({ ok: false, error: 'suspended-already' });
  });

  it('happens once when two commands ask at the same time', async () => {
    const { id, email } = await newAccount();
    const results = await Promise.all([suspend(email), suspend(email)]);
    expect(results).toContainEqual({ ok: true, accountId: id, effects: [], onlyGuardianOf: [] });
    expect(results).toContainEqual({ ok: false, error: 'suspended-already' });
    expect(await logOf(id)).toHaveLength(1);
  });
});

describe('a suspended account', () => {
  it('is told so after a right password only, and gets no session', async () => {
    const { id, email } = await newAccount();
    await suspend(email);
    expect(await signIn(email)).toEqual({ ok: false, error: 'suspended' });
    expect(
      await signInWithPassword(context, { email, password: 'not the password' }, client),
    ).toEqual({ ok: false, error: 'incorrect' });
    expect(await sessionsOf(id)).toEqual([]);
  });

  it('is told so after a right code where two-factor is on, and after a passkey', async () => {
    const { id, email } = await newAccount();
    const { session, cookie } = await signedIn(email);
    const authenticator = testAuthenticator();
    const factor = testPasswordFactor(password);
    await addTestPasskey(context, session, cookie, client, factor, authenticator);
    const { key } = await turnOnTestTwoFactor(
      context,
      session,
      cookie,
      await testCodeFactor(context, id, password),
    );
    await suspend(email);
    const step = await signIn(email);
    if (step.ok || step.error !== 'needs-code') throw new Error('No code asked.');
    expect(
      await signInWithCode(context, headersWith(...step.cookies), { code: totpCode(key) }, client),
    ).toEqual({ ok: false, error: 'suspended' });
    const { options, cookies } = await passkeyChallenge(context, new Headers());
    const signed = {
      response: authenticator.authenticate(
        options as Parameters<typeof authenticator.authenticate>[0],
        site,
      ),
    };
    expect(await signInWithPasskey(context, headersWith(...cookies), signed, client)).toEqual({
      ok: false,
      error: 'suspended',
    });
    expect(await sessionsOf(id)).toEqual([]);
  });

  it('is told so after a recovery code too, and keeps it (ADR-0030 §1)', async () => {
    const { id, email } = await newAccount();
    const { session, cookie } = await signedIn(email);
    await turnOnTestTwoFactor(context, session, cookie, testPasswordFactor(password));
    // Its last one, which would make ten new ones.
    const codes = await giveTestRecoveryCodes(context, id);
    const recoveryCode = await lastTestRecoveryCode(context, id, codes);
    await suspend(email);
    const withCode = async () => {
      const step = await signIn(email);
      if (step.ok || step.error !== 'needs-code') throw new Error('No code asked.');
      return signInWithCode(context, headersWith(...step.cookies), { recoveryCode }, client);
    };
    expect(await withCode()).toEqual({ ok: false, error: 'suspended' });
    expect(await sessionsOf(id)).toEqual([]);
    expect(await liftSuspension(context, { email })).toMatchObject({ ok: true });
    const result = await withCode();
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.recoveryCodes).toHaveLength(10);
  });

  it('gets no e-mail (ADR-0014 §2, clarification)', async () => {
    const { id, email } = await newAccount();
    await suspend(email);
    await requestPasswordReset(context, { email });
    await context.db.transaction((tx) => queueAccountEmail(tx, queue, id, 'password-changed'));
    const waiting = await context.db
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, id));
    expect(waiting).toHaveLength(2);
    for (const row of waiting) expect(await prepareAccountEmail(context, row.id)).toBeNull();
  });
});

describe('lifting a suspension', () => {
  it('lets the account sign in again, with the same password', async () => {
    const { id, email } = await newAccount();
    await suspend(email);
    expect(await liftSuspension(context, { email })).toEqual({ ok: true, accountId: id });
    expect(await signIn(email)).toMatchObject({ ok: true });
    expect(await logOf(id)).toMatchObject([{ endedAt: expect.any(Date) as Date }]);
    // It can be suspended again, as a case of its own.
    expect(await suspend(email)).toMatchObject({ ok: true });
    expect(await logOf(id)).toHaveLength(2);
  });

  it('leaves no session behind, whenever it started', async () => {
    const { id, email } = await newAccount();
    await suspend(email);
    await context.auth.api.signInEmail({ body: { email, password } });
    expect(await sessionsOf(id)).toHaveLength(1);
    expect(await liftSuspension(context, { email })).toMatchObject({ ok: true });
    expect(await sessionsOf(id)).toEqual([]);
  });

  it('refuses an account that isn’t suspended, or isn’t there', async () => {
    const { email } = await newAccount();
    expect(await liftSuspension(context, { email })).toEqual({
      ok: false,
      error: 'not-suspended',
    });
    for (const nobody of ['nobody@example.org', undefined]) {
      expect(await liftSuspension(context, { email: nobody })).toEqual({
        ok: false,
        error: 'not-found',
      });
    }
  });
});

describe('the operator’s log (ADR-0012 §5, clarification)', () => {
  it('keeps a suspension until a year after it ended, by lifting it or with its account', async () => {
    const clock = settableClock(Temporal.Instant.from('2026-11-19T08:00:00Z'));
    const at = { ...context, clock };
    const [lifted, deleted, open] = [await newAccount(), await newAccount(), await newAccount()];
    for (const { email } of [lifted, deleted, open]) await suspend(email, false, at);
    await liftSuspension(at, { email: lifted.email });
    await context.db.delete(accounts).where(eq(accounts.id, deleted.id));
    const kept = async () =>
      (
        await context.db
          .select()
          .from(suspensions)
          .where(eq(suspensions.suspendedAt, new Date('2026-11-19T08:00:00Z')))
      ).map(({ accountId }) => accountId);
    await deleteOldSuspensions(at);
    clock.advance({ hours: 365 * 24 - 1 });
    await deleteOldSuspensions(at);
    expect(new Set(await kept())).toEqual(new Set([lifted.id, null, open.id]));
    clock.advance({ hours: 1 });
    await deleteOldSuspensions(at);
    expect(await kept()).toEqual([open.id]);
  });
});

describe('the day an account was last used (ADR-0012 §2, §5, clarifications)', () => {
  const lastUsed = async (id: string) => {
    const [row] = await context.db
      .select({ on: accounts.lastUsedOn })
      .from(accounts)
      .where(eq(accounts.id, id));
    return row?.on;
  };
  /** An account last used on 1 September 2026, on 8 October at 23:30 in UTC. */
  const unused = async () => {
    const { id, email } = await newAccount();
    await context.db.update(accounts).set({ lastUsedOn: '2026-09-01' }).where(eq(accounts.id, id));
    const clock = settableClock(Temporal.Instant.from('2026-10-08T23:30:00Z'));
    return { id, email, clock, using: { ...context, clock } };
  };

  it('is the day it is used, in UTC, written once', async () => {
    const { id, clock, using } = await unused();
    const { id: other } = await unused();
    const written = async () => {
      const [row] = await context.db
        .select({ by: sql<string>`xmin::text` })
        .from(accounts)
        .where(eq(accounts.id, id));
      return row?.by;
    };
    expect(await useAccount(using, id)).toBe(true);
    expect(await lastUsed(id)).toBe('2026-10-08');
    const first = await written();
    expect(await useAccount(using, id)).toBe(true);
    expect(await written()).toBe(first);
    clock.advance({ minutes: 30 });
    await Promise.all([useAccount(using, id), useAccount(using, id)]);
    expect(await lastUsed(id)).toBe('2026-10-09');
    expect(await lastUsed(other)).toBe('2026-09-01');
  });

  it('stays while it is suspended, and starts again when that ends', async () => {
    const { id, email, clock, using } = await unused();
    await suspend(email, false, using);
    expect(await useAccount(using, id)).toBe(false);
    expect(await lastUsed(id)).toBe('2026-09-01');
    clock.advance({ hours: 90 * 24 });
    await liftSuspension(using, { email });
    expect(await lastUsed(id)).toBe('2027-01-06');
  });

  it('is of no account that is gone', async () => {
    expect(await useAccount(context, crypto.randomUUID())).toBe(false);
  });
});
