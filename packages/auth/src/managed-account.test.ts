import { managedTestAccount, recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accounts,
  deviceRequests,
  type AccountEmailKind,
  type JobQueue,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountAddress, accountLabel } from './account';
import { prepareAccountEmail, queueAccountEmail } from './account-emails';
import { approveDevice, askedToSignIn, askToSignIn, findAskingDevice } from './device-sign-in';
import { requestEmailChange } from './email-change';
import { checkFactor } from './factor';
import { hashOf } from './links';
import { passkeyOptions } from './passkeys';
import { changePassword } from './password-change';
import { requestPasswordReset } from './password-reset';
import { startTestQueue, testPasswordFactor, testSessionOf, testSignInContext } from './testing';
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
        error: 'incorrect',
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
});
