import { lockWaits, recordingLogger } from '@householdr/application/testing';
import { accountEmails, type JobQueue } from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prepareAccountEmail } from './account-emails';
import type { Cookie } from './cookies';
import { confirmEmailChange, requestEmailChange } from './email-change';
import { changePassword } from './password-change';
import type { PasswordResetContext } from './password-reset';
import { accountPasskeys, removePasskey } from './passkeys';
import { currentSession, type Session } from './sessions';
import { signInWithPassword } from './sign-in';
import {
  addTestPasskey,
  createTestAccount,
  startTestQueue,
  testCodeFactor,
  testPasswordFactor,
  testSignInContext,
  totpCode,
  turnOnTestTwoFactor,
} from './testing';
import {
  finishTwoFactor,
  replaceRecoveryCodes,
  startTwoFactor,
  turnOffTwoFactor,
} from './two-factor';

// Changes to how an account signs in, as the session they were asked from ends (ADR-0010 §8,
// ADR-0028 §3), on a real database (TEST-11). Invented accounts (TEST-8).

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
const factor = testPasswordFactor(password);
let next = 0;

interface Person {
  session: Session;
  cookie: Cookie;
}

const headersWith = ({ cookie }: Person) =>
  new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` });

/** A new account with a password, signed in. */
const signedIn = async (): Promise<Person> => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(context.auth, { email, password });
  const result = await signInWithPassword(context, { email, password }, client);
  const cookie = result.ok ? result.cookies[0] : undefined;
  if (!cookie) throw new Error('Not signed in');
  const { session } = await currentSession(
    context.auth,
    new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` }),
  );
  if (!session) throw new Error('No session');
  return { session, cookie };
};

/** Each change, once what it needs is there: a call that makes it, asked from a session. */
const changes: Record<string, () => Promise<Person & { change: () => Promise<{ ok: boolean }> }>> =
  {
    'a new password': async () => {
      const person = await signedIn();
      const input = { password: 'a kettle of tea on a quiet morning' };
      return { ...person, change: () => changePassword(context, person.session, input, factor) };
    },
    'adding a passkey': async () => {
      const person = await signedIn();
      const { session, cookie } = person;
      return { ...person, change: () => addTestPasskey(context, session, cookie, client, factor) };
    },
    'removing a passkey': async () => {
      const person = await signedIn();
      const { session, cookie } = person;
      await addTestPasskey(context, session, cookie, client, factor);
      const [passkey] = await accountPasskeys(context, session);
      const withCode = await testCodeFactor(context, session.accountId, password);
      return {
        ...person,
        change: () => removePasskey(context, session, { passkey: passkey?.id }, withCode),
      };
    },
    'turning two-factor on': async () => {
      const person = await signedIn();
      const started = await startTwoFactor(context, person.session);
      if (!started.ok) throw new Error(started.error);
      const { key } = started.setup;
      return {
        ...person,
        change: () =>
          finishTwoFactor(
            context,
            person.session,
            headersWith(person),
            { key, code: totpCode(key) },
            factor,
          ),
      };
    },
    'turning two-factor off': async () => {
      const person = await signedIn();
      const on = await turnOnTestTwoFactor(context, person.session, person.cookie, factor);
      const withCode = testPasswordFactor(password, on.recoveryCodes[0]);
      return { ...on, change: () => turnOffTwoFactor(context, on.session, withCode) };
    },
    'new recovery codes': async () => {
      const person = await signedIn();
      const on = await turnOnTestTwoFactor(context, person.session, person.cookie, factor);
      const withCode = testPasswordFactor(password, on.recoveryCodes[0]);
      return { ...on, change: () => replaceRecoveryCodes(context, on.session, withCode) };
    },
    'asking for a new address': async () => {
      const person = await signedIn();
      const input = { email: `new-${String(++next)}@example.org` };
      return {
        ...person,
        change: () => requestEmailChange(context, person.session, input, factor),
      };
    },
    'confirming a new address': async () => {
      const person = await signedIn();
      const { session } = person;
      const email = `new-${String(++next)}@example.org`;
      await requestEmailChange(context, session, { email }, factor);
      const [row] = await context.db
        .select({ id: accountEmails.id })
        .from(accountEmails)
        .where(and(eq(accountEmails.accountId, session.accountId), eq(accountEmails.email, email)));
      const sent = await prepareAccountEmail(context, row?.id ?? '');
      if (sent?.kind !== 'email-change') throw new Error('No link');
      const token = sent.link.split('/').at(-1);
      return { ...person, change: () => confirmEmailChange(context, session, token) };
    },
  };

/** What an account holds of what the changes write. */
const held = async (accountId: string) => {
  const { rows } = await context.db.$client.query<Record<string, unknown>>(
    `select a.email, a.two_factor_enabled, c.password, t.secret, t.verified,
      array(select p.id from auth.passkeys p where p.user_id = a.id order by p.id) as passkeys,
      array(select e.kind from auth.account_emails e where e.account_id = a.id order by e.id) as emails,
      array(select v.id from auth.verifications v where v.purpose = 'email-change'
        and v.value like a.id || ' %' order by v.id) as links
    from auth.accounts a
    join auth.credentials c on c.user_id = a.id
    left join auth.two_factors t on t.user_id = a.id
    where a.id = $1`,
    [accountId],
  );
  return rows;
};

/** The recovery codes an account has left, as stored. */
const codesOf = async (accountId: string) => {
  const { rows } = await context.db.$client.query<{ hash: string }>(
    'select hash from auth.recovery_codes where account_id = $1',
    [accountId],
  );
  return rows.map(({ hash }) => hash);
};

describe.each(Object.entries(changes))('%s', (_, prepared) => {
  it('needs the session it was asked from until it is made', async () => {
    const { session, change } = await prepared();
    const before = await held(session.accountId);
    const codes = await codesOf(session.accountId);
    const ending = await context.db.$client.connect();
    let changing;
    try {
      // The factor is checked, and the change waits to know whether the session ends.
      await ending.query('begin');
      await ending.query('delete from auth.sessions where id = $1', [session.id]);
      changing = change();
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
      await ending.query('commit');
    } finally {
      // Never back into the pool, in case its transaction is still open.
      ending.release(true);
    }
    expect(await changing).toMatchObject({ ok: false });
    expect(await held(session.accountId)).toEqual(before);
    // At most one is gone: one given as the factor is used up whatever comes of the change.
    const left = await codesOf(session.accountId);
    expect(codes).toEqual(expect.arrayContaining(left));
    expect(left.length).toBeGreaterThanOrEqual(codes.length - 1);
  });

  it('is made if the session stays after all', async () => {
    const { session, change } = await prepared();
    const ending = await context.db.$client.connect();
    let changing;
    try {
      await ending.query('begin');
      await ending.query('delete from auth.sessions where id = $1', [session.id]);
      changing = change();
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
      await ending.query('rollback');
    } finally {
      // Never back into the pool, in case its transaction is still open.
      ending.release(true);
    }
    expect(await changing).toMatchObject({ ok: true });
  });
});
