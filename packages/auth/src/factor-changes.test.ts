import { recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accounts,
  credentials,
  passkeys,
  rateLimits,
  twoFactors,
  type JobQueue,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Cookie } from './cookies';
import { requestEmailChange } from './email-change';
import type { Factor, FactorChange } from './factor';
import { accountPasskeys, removePasskey } from './passkeys';
import { changePassword } from './password-change';
import type { PasswordResetContext } from './password-reset';
import { currentSession, type Session } from './sessions';
import { signInWithPassword } from './sign-in';
import {
  addTestPasskey,
  createTestAccount,
  testAuthenticator,
  testPasskeyFactor,
  testPasswordFactor,
  testSignInContext,
  totpCode,
  turnOnTestTwoFactor,
  type TestAuthenticator,
  startTestQueue,
} from './testing';
import { replaceRecoveryCodes, turnOffTwoFactor } from './two-factor';

// Each change to how an account signs in takes a passkey's answer only to a challenge given for
// that change, in that session (ADR-0028 §3), on a real database (TEST-4, TEST-11). Invented
// accounts (TEST-8).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasswordResetContext;

beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = {
    ...test.context,
    queue,
    logger: recordingLogger(),
    checkBreach: () => Promise.resolve('not-breached' as const),
  };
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

/** An account with a password and a passkey, signed in: what its changes need. */
interface Person {
  session: Session;
  cookie: Cookie;
  authenticator: TestAuthenticator;
  passkey: string;
}

/** A new account with a password and a passkey, signed in, and with two-factor on if `twoFactor`. */
const person = async ({ twoFactor = false } = {}): Promise<Person> => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  const result = await signInWithPassword(test.context, { email, password }, client);
  if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
  const [signedInCookie] = result.cookies;
  if (!signedInCookie) throw new Error('No cookie');
  const headers = new Headers({
    cookie: `${signedInCookie.name}=${encodeURIComponent(signedInCookie.value)}`,
  });
  const found = await currentSession(test.context.auth, headers);
  if (!found.session) throw new Error('No session');
  let session = found.session;
  let cookie = signedInCookie;
  let factor = testPasswordFactor(password);
  if (twoFactor) {
    let key: string;
    ({ session, cookie, key } = await turnOnTestTwoFactor(context, session, cookie, factor));
    factor = testPasswordFactor(password, totpCode(key));
  }
  const authenticator = testAuthenticator();
  const added = await addTestPasskey(context, session, cookie, client, factor, authenticator);
  if (!added.ok) throw new Error(`No passkey: ${added.error}`);
  const [passkey] = await accountPasskeys(context, session);
  if (!passkey) throw new Error('No passkey');
  return { session, cookie, authenticator, passkey: passkey.id };
};

/** Another session of the same account, as another device signed in to it has. */
const otherSession = async ({ session }: Person): Promise<Session> => {
  const internal = await test.context.auth.$context;
  const { id } = await internal.internalAdapter.createSession(session.accountId);
  return { ...session, id };
};

/** A passkey of `them` answering a challenge for `change` in `session`. */
const answer = (them: Person, change: FactorChange, session = them.session) =>
  testPasskeyFactor(test.context, session, them.cookie, change, them.authenticator);

/** What a change to the account would change, to compare before and after. */
const accountState = async ({ session }: Person) => {
  const where = (column: typeof accounts.id | typeof credentials.userId) =>
    eq(column, session.accountId);
  return {
    account: await test.context.db.select().from(accounts).where(where(accounts.id)),
    passwords: await test.context.db.select().from(credentials).where(where(credentials.userId)),
    passkeys: await test.context.db
      .select({ id: passkeys.id })
      .from(passkeys)
      .where(eq(passkeys.userId, session.accountId))
      .orderBy(passkeys.id),
    twoFactor: await test.context.db
      .select()
      .from(twoFactors)
      .where(eq(twoFactors.userId, session.accountId)),
    emails: await test.context.db
      .select({ kind: accountEmails.kind })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, session.accountId))
      .orderBy(accountEmails.id),
  };
};

/** Each change, what it needs of the account, and how it's made with a factor. */
const changes: {
  change: FactorChange;
  twoFactor: boolean;
  make: (them: Person, factor: Factor) => Promise<{ ok: boolean }>;
}[] = [
  {
    change: 'email',
    twoFactor: false,
    make: (them, factor) =>
      requestEmailChange(
        context,
        them.session,
        { email: `new-${String(++next)}@example.org` },
        factor,
      ),
  },
  {
    change: 'password',
    twoFactor: false,
    make: (them, factor) =>
      changePassword(
        context,
        them.session,
        { password: 'a kettle of tea on a quiet morning' },
        factor,
      ),
  },
  {
    change: 'remove-passkey',
    twoFactor: false,
    make: (them, factor) => removePasskey(context, them.session, { passkey: them.passkey }, factor),
  },
  {
    change: 'two-factor-off',
    twoFactor: true,
    make: (them, factor) => turnOffTwoFactor(context, them.session, factor),
  },
  {
    change: 'recovery-codes',
    twoFactor: true,
    make: (them, factor) => replaceRecoveryCodes(context, them.session, factor),
  },
];

describe.each(changes)('$change (ADR-0028 §3)', ({ change, twoFactor, make }) => {
  it('takes a passkey’s answer to a challenge for this change', async () => {
    const them = await person({ twoFactor });
    expect(await make(them, await answer(them, change))).toMatchObject({ ok: true });
  });

  it('refuses one for another change, or from another session, and changes nothing', async () => {
    const them = await person({ twoFactor });
    const before = await accountState(them);
    const another = change === 'email' ? 'password' : 'email';
    expect(await make(them, await answer(them, another))).toEqual({ ok: false, error: 'passkey' });
    const elsewhere = await answer(them, change, await otherSession(them));
    expect(await make(them, elsewhere)).toEqual({ ok: false, error: 'passkey' });
    expect(await accountState(them)).toEqual(before);
  });
});
