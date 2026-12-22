import { recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accounts,
  jobQueue,
  rateLimits,
  sessions,
  verifications,
  type JobQueue,
} from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accountAddress } from './account';
import { prepareAccountEmail } from './account-emails';
import type { Cookie } from './cookies';
import { confirmEmailChange, emailChangeAddress, requestEmailChange } from './email-change';
import type { PasswordResetContext } from './password-reset';
import { currentSession, type Session } from './sessions';
import { signInWithPassword } from './sign-in';
import { deleteExpiredLinks } from './sign-up';
import { createTestAccount, testSignInContext } from './testing';

// Changing the account's e-mail address (ADR-0010 §1, §2, §6, ADR-0014 §2, ADR-0018 §2), on a real
// database (TEST-11). Invented accounts and addresses (TEST-8).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasswordResetContext;

beforeAll(async () => {
  test = await testSignInContext();
  queue = await jobQueue(test.context.db).start();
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
  return { session, email };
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

/** Makes the session's sign-in 11 minutes old, by the context's clock (ADR-0010 §6). */
const signedInLongAgo = async (session: Session) => {
  const at = new Date(context.clock.now().subtract({ minutes: 11 }).epochMilliseconds);
  await test.context.db.update(sessions).set({ createdAt: at }).where(eq(sessions.id, session.id));
};

describe('requestEmailChange (ADR-0010 §1, §2, §6)', () => {
  it('sends a link to the new address, and keeps the account’s address until it is opened', async () => {
    const { session, email } = await signedIn();
    const to = newAddress();
    expect(await requestEmailChange(context, session, { email: ` ${to.toUpperCase()} ` })).toEqual({
      ok: true,
      email: to,
    });
    expect(await waiting(session.accountId)).toEqual([{ kind: 'email-change', email: to }]);
    const link = await linkFor(session.accountId);
    expect(link.to).toBe(to);
    expect(link.link).toMatch(/\/change-email\/[\w-]{43}$/);
    expect(await addressOf(session.accountId)).toBe(email);
    expect(await emailChangeAddress(context, link.token)).toBe(to);
  });

  it('answers the same for an address that has an account, and sends it nothing', async () => {
    const { session } = await signedIn();
    const other = await signedIn();
    expect(await requestEmailChange(context, session, { email: other.email })).toEqual({
      ok: true,
      email: other.email,
    });
    expect(await waiting(session.accountId)).toEqual([]);
  });

  it('says when the address is the account’s already, and refuses one that isn’t an address', async () => {
    const { session, email } = await signedIn();
    expect(await accountAddress(context, session)).toBe(email);
    expect(await requestEmailChange(context, session, { email })).toEqual({
      ok: false,
      error: 'same',
    });
    for (const typed of ['not an address', '', undefined, `${'a'.repeat(250)}@example.org`]) {
      expect(await requestEmailChange(context, session, { email: typed })).toEqual({
        ok: false,
        error: 'invalid',
      });
    }
    expect(await waiting(session.accountId)).toEqual([]);
  });

  it('asks to confirm it is them first when the sign-in isn’t recent, sending nothing', async () => {
    const { session } = await signedIn();
    await signedInLongAgo(session);
    expect(await requestEmailChange(context, session, { email: newAddress() })).toEqual({
      ok: false,
      error: 'confirm',
    });
    expect(await waiting(session.accountId)).toEqual([]);
  });

  it('sends one address at most 3 links an hour, answering the same after that (ADR-0017 §5)', async () => {
    const { session } = await signedIn();
    const to = newAddress();
    for (let i = 0; i < 4; i++) {
      expect(await requestEmailChange(context, session, { email: to })).toEqual({
        ok: true,
        email: to,
      });
    }
    expect(await waiting(session.accountId)).toHaveLength(3);
  });

  it('replaces the older link of the account with each new one', async () => {
    const { session } = await signedIn();
    await requestEmailChange(context, session, { email: newAddress() });
    const first = await linkFor(session.accountId);
    const to = newAddress();
    await requestEmailChange(context, session, { email: to });
    const second = await linkFor(session.accountId);
    expect(await emailChangeAddress(context, first.token)).toBeNull();
    expect(await emailChangeAddress(context, second.token)).toBe(to);
  });
});

describe('confirmEmailChange (ADR-0010 §1, §2, ADR-0014 §2)', () => {
  it('makes the new address the account’s once, and tells the previous one', async () => {
    const { session, email } = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to });
    const { token } = await linkFor(session.accountId);
    expect(await confirmEmailChange(context, token)).toEqual({ ok: true, email: to });
    expect(await addressOf(session.accountId)).toBe(to);
    // The notice goes to the previous address, and says nothing of the new one (ADR-0018 §2).
    expect(await waiting(session.accountId)).toEqual([{ kind: 'email-changed', email }]);
    const [row] = await test.context.db
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, session.accountId));
    expect(await prepareAccountEmail(test.context, row?.id ?? '')).toEqual({
      kind: 'email-changed',
      to: email,
    });
    // The new address signs in, and this device stays signed in.
    expect((await signInWithPassword(test.context, { email: to, password }, client)).ok).toBe(true);
    expect((await signInWithPassword(test.context, { email, password }, client)).ok).toBe(false);
    const [stays] = await test.context.db
      .select()
      .from(sessions)
      .where(eq(sessions.id, session.id));
    expect(stays).toBeDefined();
    expect(await confirmEmailChange(context, token)).toEqual({ ok: false, error: 'expired' });
  });

  it('refuses a link that expired, or never was one', async () => {
    const { session, email } = await signedIn();
    await requestEmailChange(context, session, { email: newAddress() });
    const { token } = await linkFor(session.accountId);
    await test.context.db
      .update(verifications)
      .set({ expiresAt: new Date(context.clock.now().epochMilliseconds - 1) })
      .where(eq(verifications.purpose, 'email-change'));
    expect(await emailChangeAddress(context, token)).toBeNull();
    expect(await confirmEmailChange(context, token)).toEqual({ ok: false, error: 'expired' });
    expect(await confirmEmailChange(context, 'not-a-token')).toEqual({
      ok: false,
      error: 'expired',
    });
    expect(await confirmEmailChange(context, undefined)).toEqual({ ok: false, error: 'expired' });
    expect(await addressOf(session.accountId)).toBe(email);
  });

  it('refuses an address that got an account since, changing nothing', async () => {
    const { session, email } = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to });
    const { token } = await linkFor(session.accountId);
    await createTestAccount(test.context.auth, { email: to, password });
    expect(await confirmEmailChange(context, token)).toEqual({ ok: false, error: 'taken' });
    expect(await addressOf(session.accountId)).toBe(email);
    expect(await waiting(session.accountId)).toEqual([]);
  });

  it('sends no link to an address that got an account before it went out', async () => {
    const { session } = await signedIn();
    const to = newAddress();
    await requestEmailChange(context, session, { email: to });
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
    await requestEmailChange(context, session, { email: newAddress() });
    const { token } = await linkFor(session.accountId);
    const weekAgo = context.clock.now().subtract({ hours: 7 * 24, seconds: 1 });
    await test.context.db
      .update(verifications)
      .set({ expiresAt: new Date(weekAgo.epochMilliseconds) })
      .where(eq(verifications.purpose, 'email-change'));
    await deleteExpiredLinks(context);
    expect(
      await test.context.db
        .select()
        .from(verifications)
        .where(eq(verifications.purpose, 'email-change')),
    ).toEqual([]);
    expect(await emailChangeAddress(context, token)).toBeNull();
  });
});
