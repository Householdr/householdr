import { managedTestAccount, recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accountPushes,
  accounts,
  deviceRequests,
  type AccountEmailKind,
  type JobQueue,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountAddress, accountLabel } from './account';
import { passToGuardians, prepareAccountEmail, queueAccountEmail } from './account-emails';
import { approveDevice, askedToSignIn, askToSignIn, findAskingDevice } from './device-sign-in';
import { requestEmailChange } from './email-change';
import { checkFactor } from './factor';
import { hashOf } from './links';
import { passkeyOptions } from './passkeys';
import { changePassword } from './password-change';
import { requestPasswordReset } from './password-reset';
import {
  createTestAccount,
  startTestQueue,
  testPasswordFactor,
  testSessionOf,
  testSignInContext,
} from './testing';
import { replaceRecoveryCodes, startTwoFactor, type TwoFactorContext } from './two-factor';

// What a child's managed account can't do, and that its generated address is never mailed or shown
// (ADR-0010 §4, §7), on a real database (TEST-11).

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

const notAllowed = { ok: false, error: 'not-allowed' };
const factor = testPasswordFactor('correct horse battery staple');
const client = { address: '192.0.2.1', userAgent: null };

/** A child's managed account, signed in. */
const child = async () => {
  const id = await managedTestAccount(context.db);
  return { id, ...(await testSessionOf(context.auth, id)) };
};

const emailsTo = (account: string) =>
  context.db.$count(accountEmails, eq(accountEmails.accountId, account));

describe('a managed account (ADR-0010 §7)', () => {
  it('gets no address, password, two factors or recovery codes', async () => {
    const { id, session } = await child();
    const address = { email: 'mia@example.org' };
    expect(await requestEmailChange(context, session, address, factor)).toEqual(notAllowed);
    const password = { password: 'a long enough new password' };
    expect(await changePassword(context, session, password, factor)).toEqual(notAllowed);
    expect(await replaceRecoveryCodes(context, session, factor)).toEqual(notAllowed);
    for (const change of ['two-factor-on', 'two-factor-off'] as const) {
      expect(await checkFactor(context, session, change, factor)).toEqual(notAllowed);
    }
    expect(await startTwoFactor(context, session)).toMatchObject({ error: 'unavailable' });
    expect(await emailsTo(id)).toBe(0);
  });

  it('still confirms changes of its passkeys, with a passkey', async () => {
    const { session } = await child();
    for (const change of ['add-passkey', 'remove-passkey'] as const) {
      expect(await checkFactor(context, session, change, factor)).toEqual({
        ok: false,
        error: 'incorrect-code',
      });
    }
  });

  it('approves no device, not even its own (§4)', async () => {
    const { session } = await child();
    const asked = await askToSignIn(context, undefined, client);
    if (!asked.ok) throw new Error('Not asked');
    const shown = await askedToSignIn(context, asked.cookie.value);
    const found = await findAskingDevice(context, session, shown?.code);
    if (!found.ok) throw new Error('Not found');
    const { id } = found.device;
    expect(await approveDevice(context, session, { device: id, account: 'own' }, client)).toEqual(
      notAllowed,
    );
    const [request] = await context.db
      .select({ account: deviceRequests.accountId })
      .from(deviceRequests)
      .where(eq(deviceRequests.id, id));
    expect(request).toEqual({ account: null });
  });

  it('is shown by its name, never by its generated address', async () => {
    const { session } = await child();
    expect(await accountAddress(context, session)).toBeNull();
    expect(await accountLabel(context, session)).toBe('Mia');
  });

  it('names its new passkeys by its name only (§2)', async () => {
    const { id, session, headers } = await child();
    // As if one of its passkeys confirmed adding another (ADR-0028 §3).
    const token = 'confirmed';
    const internal = await context.auth.$context;
    await internal.internalAdapter.createVerificationValue({
      identifier: `add-passkey:${session.id}`,
      value: `add-passkey ${id} ${hashOf(token)}`,
      expiresAt: new Date(Temporal.Now.instant().add({ minutes: 10 }).epochMilliseconds),
    });
    const result = await passkeyOptions(context, session, token, headers);
    expect(result).toMatchObject({
      ok: true,
      options: { user: { name: 'Mia', displayName: 'Mia' } },
    });
    expect(JSON.stringify(result)).not.toContain('.invalid');
  });

  it('is sent nothing, whatever is queued for it', async () => {
    const { id } = await child();
    const [account] = await context.db
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, id));
    expect(await requestPasswordReset(context, account)).toEqual({ ok: true });
    expect(await emailsTo(id)).toBe(0);
    const kinds = ['passkey-added', 'password-reset', 'new-browser', 'account-unlinked'] as const;
    for (const kind of kinds satisfies readonly AccountEmailKind[]) {
      const email = await context.db.transaction((tx) => queueAccountEmail(tx, queue, id, kind));
      expect(await prepareAccountEmail(context, email)).toBeNull();
    }
  });

  it('has its guardians e-mailed instead, each once, without its name (ADR-0014 §2)', async () => {
    const { db, auth } = context;
    const guardian = () =>
      createTestAccount(auth, {
        email: `guardian-${crypto.randomUUID()}@example.org`,
        password: 'correct horse battery staple',
      });
    const [robin, alex] = [await guardian(), await guardian()];
    const id = await managedTestAccount(db, { guardians: [robin, alex] });
    const passed = {
      'device-approved': 'child-device-approved',
      'passkey-added': 'child-passkey-added',
      'passkey-removed': 'child-passkey-removed',
      'new-browser': 'child-new-browser',
      'account-unlinked': 'child-unlinked',
    } as const;
    for (const kind of Object.keys(passed) as (keyof typeof passed)[]) {
      const email = await db.transaction((tx) => queueAccountEmail(tx, queue, id, kind));
      await passToGuardians(context, email);
      // A second try finds nothing left to pass on.
      await passToGuardians(context, email);
      expect(await emailsTo(id)).toBe(0);
      for (const to of [robin, alex]) {
        const rows = await db.select().from(accountEmails).where(eq(accountEmails.accountId, to));
        expect(rows.map((row) => row.kind)).toEqual([passed[kind]]);
        const prepared = await prepareAccountEmail(context, rows[0]?.id ?? '');
        expect(prepared).toEqual({
          kind: passed[kind],
          to: expect.stringContaining('guardian-') as string,
          culture: 'en-BE',
          link: 'https://householdr.example.org/children',
        });
        await db.delete(accountEmails).where(eq(accountEmails.accountId, to));
      }
    }
  });

  it('has its guardians told by push too that it was removed from a household, once (ADR-0014 §2)', async () => {
    const { db, auth } = context;
    const guardian = () =>
      createTestAccount(auth, {
        email: `guardian-${crypto.randomUUID()}@example.org`,
        password: 'correct horse battery staple',
      });
    const guardians = [await guardian(), await guardian()];
    const id = await managedTestAccount(db, { guardians });
    const [email] = await db
      .insert(accountEmails)
      .values({ kind: 'child-removed', accountId: id })
      .returning({ id: accountEmails.id });
    if (!email) throw new Error('No e-mail');
    await passToGuardians(context, email.id);
    await passToGuardians(context, email.id);
    for (const to of guardians) {
      const mails = await db.select().from(accountEmails).where(eq(accountEmails.accountId, to));
      expect(mails).toMatchObject([{ kind: 'child-removed', childId: null }]);
      const pushes = await db.select().from(accountPushes).where(eq(accountPushes.accountId, to));
      expect(pushes).toMatchObject([{ kind: 'child-removed' }]);
      expect(pushes[0]?.pushAfter).toEqual(pushes[0]?.at);
    }
    expect(await emailsTo(id)).toBe(0);
    expect(await db.$count(accountPushes, eq(accountPushes.accountId, id))).toBe(0);
  });

  it('passes on nothing that isn’t about a managed account, nor what guardians don’t get', async () => {
    const { db, auth } = context;
    const robin = await createTestAccount(auth, {
      email: `guardian-${crypto.randomUUID()}@example.org`,
      password: 'correct horse battery staple',
    });
    const id = await managedTestAccount(db, { guardians: [robin] });
    const send = (to: string, kind: 'new-browser' | 'password-reset') =>
      db.transaction((tx) => queueAccountEmail(tx, queue, to, kind));
    await passToGuardians(context, await send(id, 'password-reset'));
    expect([await emailsTo(id), await emailsTo(robin)]).toEqual([0, 0]);
    await passToGuardians(context, await send(robin, 'new-browser'));
    const rows = await db.select().from(accountEmails).where(eq(accountEmails.accountId, robin));
    expect(rows.map(({ kind }) => kind)).toEqual(['new-browser']);
  });
});
