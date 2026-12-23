import { accountDeletionOf, deleteAccount } from '@householdr/application';
import { lockWaits, recordingLogger } from '@householdr/application/testing';
import { accountEmails, accounts, credentials, verifications, type JobQueue } from '@householdr/db';
import { eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { holdForDeletion } from './account-deletion';
import { queueAccountEmail, startEmailChange } from './account-emails';
import { requestEmailChange } from './email-change';
import type { PasswordResetContext } from './password-reset';
import { requestPasswordReset } from './password-reset';
import { currentSession } from './sessions';
import { signInWithPassword } from './sign-in';
import {
  createTestAccount,
  startTestQueue,
  testPasswordFactor,
  testSignInContext,
} from './testing';

// What deleting an account drops of its signing in (ADR-0010 §10, ADR-0012 §5–§6), on a real
// database (TEST-11). Invented accounts (TEST-8).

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

const password = 'correct horse battery staple';
const client = { address: '192.0.2.1', userAgent: null };

describe('holdForDeletion', () => {
  it('drops the links and e-mails that wait, which hold an address, with the account', async () => {
    const email = 'robin@example.org';
    const account = await createTestAccount(context.auth, { email, password });
    const other = await createTestAccount(context.auth, { email: 'sam@example.org', password });
    const signedIn = await signInWithPassword(context, { email, password }, client);
    const cookie = signedIn.ok ? signedIn.cookies[0] : undefined;
    if (!cookie) throw new Error('Not signed in');
    const headers = new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` });
    const { session } = await currentSession(context.auth, headers);
    if (!session) throw new Error('No session');
    const asked = await requestEmailChange(
      context,
      session,
      { email: 'robin.new@example.org' },
      testPasswordFactor(password),
    );
    expect(asked).toMatchObject({ ok: true });
    await requestPasswordReset(context, { email });
    await context.db.transaction(async (tx) => {
      await queueAccountEmail(tx, queue, account, 'password-changed');
      await queueAccountEmail(tx, queue, other, 'password-changed');
    });
    const waiting = () =>
      context.db
        .select()
        .from(verifications)
        .where(like(verifications.value, `%${account}%`));
    expect(await waiting()).not.toEqual([]);

    const deleting = { ...context, account, recentSignIn: true, holdAccount: holdForDeletion };
    const page = await accountDeletionOf(deleting);
    if (!page.ok) throw new Error(page.error);
    const input = { shownAs: 'former member', expected: page.expected };
    expect(await deleteAccount(deleting, input)).toEqual({ ok: true });

    expect(await waiting()).toEqual([]);
    expect((await context.db.select().from(accountEmails)).map((row) => row.accountId)).toEqual([
      other,
    ]);
    expect(
      await context.db.select().from(credentials).where(eq(credentials.userId, account)),
    ).toEqual([]);
    expect(await context.db.select().from(accounts).where(eq(accounts.email, email))).toEqual([]);
    expect((await currentSession(context.auth, headers)).session).toBeNull();
    // Nobody signs in to it any more, and the address is free again.
    expect(await signInWithPassword(context, { email, password }, client)).toMatchObject({
      ok: false,
    });
  });

  it('drops a link asked for while it waited for the account too', async () => {
    const email = 'kim@example.org';
    const account = await createTestAccount(context.auth, { email, password });
    const { promise: asked, resolve: started } = Promise.withResolvers<undefined>();
    const { promise: going, resolve: finish } = Promise.withResolvers<undefined>();
    const asking = context.db.transaction(async (tx) => {
      const change = { accountId: account, email: 'kim.new@example.org', send: true };
      await startEmailChange(tx, context, change);
      started(undefined);
      await going;
    });
    await asked;
    const holding = context.db.transaction((tx) => holdForDeletion(tx, account));
    await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
    finish(undefined);
    await asking;
    expect(await holding).toBe(true);
    const waiting = await context.db
      .select()
      .from(verifications)
      .where(like(verifications.value, `%${account}%`));
    expect(waiting).toEqual([]);
  });

  it('says when the account is gone already', async () => {
    const gone = await context.db.transaction((tx) => holdForDeletion(tx, crypto.randomUUID()));
    expect(gone).toBe(false);
  });
});
