import { recordingLogger } from '@householdr/application/testing';
import { accounts, securityRecords, type JobQueue } from '@householdr/db';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Cookie } from './cookies';
import { passkeyChallenge, signInWithPasskey } from './passkey-sign-in';
import { confirmWithPassword } from './passkeys';
import { deleteExpiredSecurityRecords } from './security-records';
import { currentSession } from './sessions';
import { signInWithPassword } from './sign-in';
import {
  addTestPasskey,
  createTestAccount,
  startTestQueue,
  testAuthenticator,
  testPasswordFactor,
  testSignInContext,
  totpCode,
  turnOnTestTwoFactor,
  type TestAuthenticator,
} from './testing';
import { signInWithCode } from './two-factor-sign-in';
import type { TwoFactorContext } from './two-factor';

// The records of sign-ins (ADR-0012 §2, §5), on a real database (TEST-11).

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
const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';
/** Where the account's first sign-in comes from, and where the next ones do. */
const home = { address: '192.0.2.1', userAgent: firefox };
const away = { address: '2001:db8::7', userAgent: null };
let next = 0;

const headersWith = (...cookies: Cookie[]) =>
  new Headers({
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
  });

/** A new account, signed in once from home. */
const signedIn = async () => {
  const email = `person-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password });
  const result = await signInWithPassword(context, { email, password }, home);
  const cookie = result.ok ? result.cookies[0] : undefined;
  if (!cookie) throw new Error('Not signed in.');
  const { session } = await currentSession(context.auth, headersWith(cookie));
  if (!session) throw new Error('No session.');
  return { id, email, cookie, session };
};

const recordsOf = (accountId: string) =>
  test.context.db
    .select({
      at: securityRecords.signedInAt,
      ipAddress: securityRecords.ipAddress,
      browser: securityRecords.browser,
      system: securityRecords.system,
    })
    .from(securityRecords)
    .where(eq(securityRecords.accountId, accountId))
    .orderBy(asc(securityRecords.signedInAt), asc(securityRecords.ipAddress));

const now = () => new Date(context.clock.now().epochMilliseconds);
const fromHome = () => ({
  at: now(),
  ipAddress: '192.0.2.1',
  browser: 'Firefox',
  system: 'Linux',
});
const fromAway = () => ({ at: now(), ipAddress: '2001:db8::7', browser: null, system: null });

describe('the records of sign-ins (ADR-0012 §2)', () => {
  it('keep when, from which address and with which browser a password signed in', async () => {
    const { id, email } = await signedIn();
    expect(await recordsOf(id)).toEqual([fromHome()]);
    await signInWithPassword(context, { email, password: 'not the password' }, away);
    expect(await recordsOf(id)).toEqual([fromHome()]);
  });

  it('keep a sign-in with two factors once, when its code is right', async () => {
    const { id, email, session, cookie } = await signedIn();
    const on = await turnOnTestTwoFactor(context, session, cookie, testPasswordFactor(password));
    const step = await signInWithPassword(context, { email, password }, away);
    if (step.ok || step.error !== 'needs-code') throw new Error('No code asked.');
    const headers = headersWith(...step.cookies);
    expect(await signInWithCode(context, headers, { code: 'nothing' }, away)).toMatchObject({
      ok: false,
    });
    expect(await recordsOf(id)).toEqual([fromHome()]);
    const [recoveryCode] = on.recoveryCodes;
    expect(await signInWithCode(context, headers, { recoveryCode }, away)).toMatchObject({
      ok: true,
    });
    expect(await recordsOf(id)).toEqual([fromHome(), fromAway()]);
  });

  it('keep a sign-in with a passkey', async () => {
    const { id, session, cookie } = await signedIn();
    const device = testAuthenticator();
    const factor = testPasswordFactor(password);
    expect(await addTestPasskey(context, session, cookie, home, factor, device)).toEqual({
      ok: true,
    });
    const { options, cookies } = await passkeyChallenge(context, new Headers());
    const response = device.authenticate(
      options as Parameters<TestAuthenticator['authenticate']>[0],
      site,
    );
    const answer = () => signInWithPasskey(context, headersWith(...cookies), { response }, away);
    expect(await answer()).toMatchObject({ ok: true });
    // Its challenge is used up, so this one signs nobody in.
    expect(await answer()).toMatchObject({ ok: false });
    expect(await recordsOf(id)).toEqual([fromHome(), fromAway()]);
  });

  it('don’t keep that someone confirmed it’s them, with the password or a code', async () => {
    const { id, session, cookie } = await signedIn();
    const on = await turnOnTestTwoFactor(context, session, cookie, testPasswordFactor(password));
    const code = totpCode(on.key);
    const confirmed = await confirmWithPassword(context, on.session, { password, code }, away);
    expect(confirmed).toMatchObject({ ok: true });
    expect(await recordsOf(id)).toHaveLength(1);
  });

  it('go once their 90 days are over (§5), or with the account (§6)', async () => {
    const { id, email } = await signedIn();
    test.context.clock.advance({ hours: 24 });
    await signInWithPassword(context, { email, password }, away);
    test.context.clock.advance({ hours: 89 * 24 - 1 });
    await deleteExpiredSecurityRecords(context);
    expect(await recordsOf(id)).toHaveLength(2);
    test.context.clock.advance({ hours: 1 });
    await deleteExpiredSecurityRecords(context);
    expect(await recordsOf(id)).toMatchObject([{ ipAddress: '2001:db8::7' }]);
    await test.context.db.delete(accounts).where(eq(accounts.id, id));
    expect(await recordsOf(id)).toEqual([]);
  });
});
