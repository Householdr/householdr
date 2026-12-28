import { accountDeletionOf, deleteAccount } from '@householdr/application';
import { lockWaits, recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accounts,
  deviceRequests,
  credentials,
  recoveryCodes,
  securityRecords,
  verifications,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { holdForDeletion } from './account-deletion';
import { prepareAccountEmail, queueAccountEmail, startEmailChange } from './account-emails';
import type { Cookie } from './cookies';
import { requestEmailChange } from './email-change';
import { factorChallenge } from './factor';
import { recoveryPasskeyOptions } from './passkey-recovery';
import type { PasswordResetContext } from './password-reset';
import { requestPasswordReset } from './password-reset';
import { currentSession, signOut, type Session } from './sessions';
import { signInWithPassword } from './sign-in';
import {
  addTestPasskey,
  createTestAccount,
  giveTestRecoveryCodes,
  startTestQueue,
  testPasswordFactor,
  testSignInContext,
  turnOnTestTwoFactor,
} from './testing';
import type { TwoFactorContext } from './two-factor';

// What deleting an account drops of its signing in (ADR-0010 §10, ADR-0012 §5–§6), on a real
// database (TEST-11). Invented accounts (TEST-8).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasswordResetContext & TwoFactorContext;
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue, logger: recordingLogger() };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const password = 'correct horse battery staple';
const client = { address: '192.0.2.1', userAgent: null };

/** A new account at `email`, signed in with its password: its session, and that session's cookie. */
const person = async (email: string) => {
  const account = await createTestAccount(context.auth, { email, password });
  const signedIn = await signInWithPassword(context, { email, password }, client);
  const cookie = signedIn.ok ? signedIn.cookies[0] : undefined;
  if (!cookie) throw new Error('Not signed in');
  return { email, account, ...(await sessionOf(cookie)) };
};

const headersWith = ({ name, value }: Cookie) =>
  new Headers({ cookie: `${name}=${encodeURIComponent(value)}` });

/** The session of `cookie`, with it. */
const sessionOf = async (cookie: Cookie) => {
  const { session } = await currentSession(context.auth, headersWith(cookie));
  if (!session) throw new Error('No session');
  return { session, cookie };
};

/** Deletes the account of `session`, as its page does. */
const erase = async (session: Session) => {
  const { accountId: account } = session;
  const holdAccount = (tx: Transaction) => holdForDeletion(tx, session);
  const deleting = { ...context, account, recentSignIn: true, holdAccount };
  const page = await accountDeletionOf(deleting);
  if (!page.ok) throw new Error(page.error);
  return deleteAccount(deleting, { shownAs: 'former member', expected: page.expected });
};

/** The ids of the short-lived rows there are now. */
const shortLived = async () =>
  (await context.db.select({ id: verifications.id }).from(verifications)).map(({ id }) => id);

describe('holdForDeletion', () => {
  it('drops the links and e-mails that wait, which hold an address, with the account', async () => {
    const { email, account, session, cookie } = await person('robin@example.org');
    const other = await person('sam@example.org');
    const factor = testPasswordFactor(password);
    const theirs = { email: 'sam.new@example.org' };
    await requestEmailChange(context, other.session, theirs, factor);
    const before = await shortLived();
    expect(before).not.toEqual([]);
    const change = { email: 'robin.new@example.org' };
    expect(await requestEmailChange(context, session, change, factor)).toMatchObject({ ok: true });
    await requestPasswordReset(context, { email });
    await context.db.transaction(async (tx) => {
      await queueAccountEmail(tx, queue, account, 'password-changed');
    });
    expect((await shortLived()).length).toBeGreaterThan(before.length);

    expect(await erase(session)).toEqual({ ok: true });

    // The other account's stay.
    expect((await shortLived()).sort()).toEqual(before.sort());
    const emails = await context.db.select().from(accountEmails);
    expect(emails.map(({ accountId }) => accountId)).toEqual([other.account]);
    const passwords = context.db.select().from(credentials);
    expect(await passwords.where(eq(credentials.userId, account))).toEqual([]);
    expect(await context.db.select().from(accounts).where(eq(accounts.email, email))).toEqual([]);
    expect((await currentSession(context.auth, headersWith(cookie))).session).toBeNull();
    // Nobody signs in to it any more.
    const again = await signInWithPassword(context, { email, password }, client);
    expect(again).toMatchObject({ ok: false });
  });

  it('drops a sign-in waiting for its code, and a challenge for a passkey', async () => {
    const { email, session, cookie } = await person('noor@example.org');
    const factor = testPasswordFactor(password);
    const on = await turnOnTestTwoFactor(context, session, cookie, factor);
    const before = await shortLived();
    const step = await signInWithPassword(context, { email, password }, client);
    expect(step).toMatchObject({ ok: false, error: 'needs-code' });
    const headers = headersWith(on.cookie);
    const asked = await factorChallenge(context, on.session, headers, { change: 'password' });
    expect(asked).toMatchObject({ ok: true });
    // The step, the password it is bound to and its count of wrong codes; the challenge, and the
    // change it is for.
    expect((await shortLived()).length).toBe(before.length + 5);
    expect(await erase(on.session)).toEqual({ ok: true });
    const left = await context.db.select().from(verifications);
    // The count goes by itself within 10 minutes, and says nothing of whose it was.
    expect(left.filter(({ id }) => !before.includes(id)).map(({ value }) => value)).toEqual(['0']);
  });

  it('drops the challenge a reset link gave for a new passkey', async () => {
    const { email, account, session, cookie } = await person('mika@example.org');
    await addTestPasskey(context, session, cookie, client, testPasswordFactor(password));
    const [code] = await giveTestRecoveryCodes(context, account);
    const before = await shortLived();
    await requestPasswordReset(context, { email });
    const reset = and(
      eq(accountEmails.accountId, account),
      eq(accountEmails.kind, 'password-reset'),
    );
    const [waiting] = await context.db.select().from(accountEmails).where(reset);
    const sent = await prepareAccountEmail(context, waiting?.id ?? '');
    if (sent?.kind !== 'password-reset') throw new Error('No link');
    const token = sent.link.split('/').at(-1);
    expect(await recoveryPasskeyOptions(context, token, { code })).toMatchObject({ ok: true });
    // The link, the library's challenge, and what binds that to the link.
    expect((await shortLived()).length).toBe(before.length + 3);
    expect(await erase(session)).toEqual({ ok: true });
    expect((await shortLived()).filter((id) => !before.includes(id))).toEqual([]);
  });

  it('takes its recovery codes, the records of its sign-ins and a device it approved along', async () => {
    const { account, session } = await person('charlie@example.org');
    await context.db.insert(deviceRequests).values({
      deviceHash: 'a hash of the device',
      codeHash: 'a hash of the code',
      expiresAt: new Date(Date.now() + 600_000),
      accountId: account,
      approvedBySession: session.id,
    });
    await giveTestRecoveryCodes(context, account);
    const left = async () => [
      await context.db.$count(recoveryCodes, eq(recoveryCodes.accountId, account)),
      await context.db.$count(securityRecords, eq(securityRecords.accountId, account)),
      await context.db.$count(deviceRequests, eq(deviceRequests.accountId, account)),
    ];
    expect(await left()).toEqual([10, 1, 1]);
    expect(await erase(session)).toEqual({ ok: true });
    expect(await left()).toEqual([0, 0, 0]);
  });

  it('drops a link asked for while it waited for the account too', async () => {
    const { account, session } = await person('kim@example.org');
    const before = await shortLived();
    const [asked, going] = [Promise.withResolvers<null>(), Promise.withResolvers<null>()];
    const asking = context.db.transaction(async (tx) => {
      const change = { accountId: account, email: 'kim.new@example.org', send: true };
      await startEmailChange(tx, context, change);
      asked.resolve(null);
      await going.promise;
    });
    await asked.promise;
    const holding = context.db.transaction((tx) => holdForDeletion(tx, session));
    await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
    going.resolve(null);
    await asking;
    expect(await holding).toBe('held');
    expect((await shortLived()).sort()).toEqual(before.sort());
  });

  it('isn’t for a session that has ended, but is for one whose account is gone', async () => {
    const { email, account, session } = await person('alex@example.org');
    const other = await signInWithPassword(context, { email, password }, client);
    if (!other.ok || !other.cookies[0]) throw new Error('Not signed in');
    await signOut(context, session);
    expect(await erase(session)).toEqual({ ok: false, error: 'signed-out' });
    const there = () => context.db.select().from(accounts).where(eq(accounts.id, account));
    expect(await there()).toHaveLength(1);
    const { session: still } = await sessionOf(other.cookies[0]);
    expect(await erase(still)).toEqual({ ok: true });
    expect(await there()).toEqual([]);
    // The same form sent again.
    expect(await erase(still)).toEqual({ ok: true });
  });
});
