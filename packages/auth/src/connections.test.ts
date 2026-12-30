import { createHash } from 'node:crypto';
import { createHousehold } from '@householdr/application';
import { lockWaits, recordingLogger } from '@householdr/application/testing';
import {
  accessKeys,
  accountEmails,
  accounts,
  connections,
  rateLimits,
  suspensions,
  type JobQueue,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  accessKeyHolder,
  accessKeysOf,
  deleteExpiredAccessKeys,
  endAccessKey,
  makeAccessKey,
  unseenAccessKeys,
} from './access-keys';
import { assistants } from './assistants';
import type { AuthorizationRequest } from './authorization-request';
import { allowAssistant, giveTokens, tidyConnection } from './connections';
import { holdAccount } from './holds';
import { changePassword } from './password-change';
import { currentSession, endOtherSessions, signOutOtherDevices, type Session } from './sessions';
import { signInWithPassword } from './sign-in';
import { signOutEveryone } from './sign-out-everyone';
import {
  addTestChild,
  createTestAccount,
  startTestQueue,
  testPasswordFactor,
  testSignInContext,
} from './testing';

// Connections with an assistant: made, renewed and ended (ADR-0053 §1, §4), on a real database
// (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: (typeof test)['context'] & { queue: JobQueue };
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});
beforeEach(() => context.db.delete(rateLimits));

const password = 'correct horse battery staple';
const [chatgpt, claude] = assistants;
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const sha = (text: string) => createHash('sha256').update(text).digest('base64url');
const request: AuthorizationRequest = { assistant: chatgpt, challenge: sha(verifier), state: null };
let next = 0;

const signIn = async (email: string): Promise<Session> => {
  const client = { address: '192.0.2.1', userAgent: null };
  const result = await signInWithPassword(context, { email, password }, client);
  if (!result.ok) throw new Error(result.error);
  const cookie = result.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`);
  const headers = new Headers({ cookie: cookie.join('; ') });
  const { session } = await currentSession(context.auth, headers);
  if (!session) throw new Error('No session');
  return session;
};
const someone = async () => {
  const email = `allows-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password });
  return { id, email, session: await signIn(email) };
};

const allow = (
  session: Session,
  {
    asked = request,
    mayMark = false,
    factor = password,
  }: { asked?: AuthorizationRequest; mayMark?: unknown; factor?: string } = {},
) => allowAssistant(context, session, asked, { mayMark }, testPasswordFactor(factor));
const allowed = async (session: Session, options?: Parameters<typeof allow>[1]) => {
  const result = await allow(session, options);
  if (!result.ok) throw new Error(result.error);
  return result.code;
};

const ask = (fields: Record<string, string>, more = '') =>
  giveTokens(
    context,
    new URLSearchParams(
      `${String(new URLSearchParams({ client_id: chatgpt.clientId, ...fields }))}${more}`,
    ),
  );
const withCode = (code: string, fields: Record<string, string> = {}, more = '') =>
  ask({ grant_type: 'authorization_code', code, code_verifier: verifier, ...fields }, more);
const withRenewal = (token: string, fields: Record<string, string> = {}) =>
  ask({ grant_type: 'refresh_token', refresh_token: token, ...fields });
const given = async (asking: ReturnType<typeof giveTokens>) => {
  const result = await asking;
  if (!result.ok) throw new Error(result.error);
  return result;
};

/** Someone with a connection that has its first tokens. */
const connected = async (options?: Parameters<typeof allow>[1]) => {
  const who = await someone();
  const code = await allowed(who.session, options);
  return { ...who, code, ...(await given(withCode(code))) };
};

const use = (token: string) => accessKeyHolder(context, `Bearer ${token}`, { connections: true });
const works = async (token: string) => (await use(token)).ok;
const keysOf = (id: string) =>
  context.db.select().from(accessKeys).where(eq(accessKeys.accountId, id));
const isGone = async (id: string) => {
  expect(await keysOf(id)).toEqual([]);
};
const refused = { ok: false, error: 'invalid_grant' };

/** Does `work` as if `time` passed. */
const after = async <T>(time: Temporal.DurationLike, work: () => Promise<T>): Promise<T> => {
  const duration = Temporal.Duration.from(time);
  context.clock.advance(duration);
  try {
    return await work();
  } finally {
    context.clock.advance(duration.negated());
  }
};

describe('allowing an assistant (ADR-0053 §1, §3)', () => {
  it('makes a connection, listed under the assistant’s name, and e-mails the holder', async () => {
    const { id, session } = await someone();
    const code = await allowed(session, { mayMark: true });
    expect(code).toMatch(/^[\w-]{43}$/);
    const listed = await accessKeysOf(context, session);
    expect(listed).toMatchObject([{ name: 'ChatGPT', assistant: 'chatgpt', mayMark: true }]);
    expect(await unseenAccessKeys(context, session)).toEqual(listed);
    const sent = await context.db
      .select()
      .from(accountEmails)
      .where(eq(accountEmails.accountId, id));
    expect(sent.map(({ kind }) => kind)).toEqual(['assistant-connected']);
  });

  it('replaces the assistant’s own connection and no other', async () => {
    const { session, token, renewalToken } = await connected();
    const other = { assistant: claude, challenge: sha(verifier), state: null };
    await allowed(session, { asked: other });
    expect(await works(token)).toBe(true);
    const code = await allowed(session);
    expect(await works(token)).toBe(false);
    expect(await withRenewal(renewalToken)).toEqual(refused);
    expect((await given(withCode(code))).ok).toBe(true);
    expect((await accessKeysOf(context, session))?.map(({ name }) => name).sort()).toEqual([
      'ChatGPT',
      'Claude',
    ]);
  });

  it.each([
    ['no password', { factor: '' }, 'factor'],
    ['a wrong password', { factor: 'not this one' }, 'incorrect'],
    ['no choice of what it may do', { mayMark: 'on' }, 'invalid'],
  ])('refuses %s, however recent the sign-in', async (_, options, error) => {
    const { id, session } = await someone();
    expect(await allow(session, options)).toEqual({ ok: false, error });
    await isGone(id);
  });

  it('waits after a recovery with a code (ADR-0030 §2)', async () => {
    const { id, session } = await someone();
    await waiting(id);
    expect(await allow(session)).toEqual({ ok: false, error: 'recovery-wait' });
  });

  it('is not for a child, nor for a connection made before the account was one', async () => {
    const { id, token, renewalToken } = await connected();
    const child = await childAccount(id);
    const session = {
      ...{ id: crypto.randomUUID(), accountId: child, name: 'Robin', culture: 'en-BE' },
      ...{ managed: true, approved: true, keepsTasks: false },
    };
    expect(await allow(session)).toEqual({ ok: false, error: 'not-allowed' });
    await context.db
      .update(accessKeys)
      .set({ accountId: child })
      .where(eq(accessKeys.accountId, id));
    expect(await works(token)).toBe(false);
    expect(await withRenewal(renewalToken)).toEqual(refused);
  });

  it('counts for the same 5 as keys, but not for the one it replaces', async () => {
    const { session } = await connected();
    for (let count = 0; count < 4; count++) {
      await context.db.delete(rateLimits);
      expect(
        await makeAccessKey(context, session, { name: 'Screen', mayMark: false }),
      ).toMatchObject({ ok: true });
    }
    await context.db.delete(rateLimits);
    await allowed(session);
    const other = { assistant: claude, challenge: sha(verifier), state: null };
    expect(await allow(session, { asked: other })).toEqual({ ok: false, error: 'too-many' });
    expect(await makeAccessKey(context, session, { name: 'One more', mayMark: false })).toEqual({
      ok: false,
      error: 'too-many',
    });
  });

  it('stops after 3 in an hour, together with keys, and leaves the one there is (SEC-9)', async () => {
    const { session, token } = await connected();
    await makeAccessKey(context, session, { name: 'Screen', mayMark: false });
    await makeAccessKey(context, session, { name: 'Screen', mayMark: false });
    expect(await allow(session)).toEqual({ ok: false, error: 'later' });
    expect(await works(token)).toBe(true);
  });

  it('makes none when the session ends meanwhile (TEST-10)', async () => {
    const { id, email, session: here } = await someone();
    const elsewhere = await signIn(email);
    let allowing: ReturnType<typeof allow> | undefined;
    await context.db.transaction(async (tx) => {
      await holdAccount(tx, id);
      allowing = allow(elsewhere);
      await expect.poll(() => lockWaits(context.db)).toBeGreaterThan(0);
      await endOtherSessions(tx, here);
    });
    expect(await allowing).toEqual({ ok: false, error: 'factor' });
    await isGone(id);
  });
});

describe('the code of “Allow” (ADR-0053 §4)', () => {
  it('gives tokens for an hour, of which only hashes are stored', async () => {
    const { id, code, token, renewalToken, seconds } = await connected({ mayMark: true });
    expect(seconds).toBe(3600);
    expect(await use(token)).toEqual({ ok: true, accountId: id, mayMark: true });
    const stored = JSON.stringify([await keysOf(id), await context.db.select().from(connections)]);
    for (const secret of [
      code,
      token,
      renewalToken,
      renewalToken.slice(0, 43),
      renewalToken.slice(43),
    ]) {
      expect(stored).not.toContain(secret);
    }
  });

  it('gives a token that no key’s address takes, only the MCP server', async () => {
    const { token } = await connected();
    expect(await accessKeyHolder(context, `Bearer ${token}`)).toEqual({
      ok: false,
      error: 'unknown',
    });
  });

  it('gives secrets that can’t stand in for each other', async () => {
    const { code, token, renewalToken } = await connected();
    for (const other of [code, renewalToken, renewalToken.slice(0, 43), renewalToken.slice(43)]) {
      expect(await works(other)).toBe(false);
    }
    expect(await withRenewal(token)).toEqual(refused);
    expect(await withCode(token)).toEqual(refused);
    expect(await works(token)).toBe(true);
  });

  it('ends the connection when it is used again', async () => {
    const { id, code, token, renewalToken } = await connected();
    expect(await withCode(code)).toEqual(refused);
    await isGone(id);
    expect(await works(token)).toBe(false);
    expect(await withRenewal(renewalToken)).toEqual(refused);
  });

  it('works once, also for two requests at the same moment (TEST-10)', async () => {
    const { id, session } = await someone();
    const code = await allowed(session);
    const answers = await Promise.all([withCode(code), withCode(code)]);
    expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
    await isGone(id);
  });

  it.each([
    ['another proof', { code_verifier: `${verifier}x` }],
    ['another assistant', { client_id: claude.clientId }],
    ['another return address', { redirect_uri: claude.returnTo }],
  ])('is spent by a request with %s, which ends the connection', async (_, fields) => {
    const { id, session } = await someone();
    const code = await allowed(session);
    expect(await withCode(code, fields)).toEqual(refused);
    await isGone(id);
    expect(await withCode(code)).toEqual(refused);
  });

  it('takes the return address and the address of the server when they are right', async () => {
    const { session } = await someone();
    const fields = {
      redirect_uri: chatgpt.returnTo,
      resource: 'https://householdr.example.org/mcp',
    };
    expect(await withCode(await allowed(session), fields)).toMatchObject({ ok: true });
  });

  it('works for a minute, after which the connection is gone', async () => {
    const { id, session } = await someone();
    const code = await allowed(session);
    await after({ seconds: 60 }, async () => {
      expect(await accessKeysOf(context, session)).toEqual([]);
      expect(await unseenAccessKeys(context, session)).toEqual([]);
      expect(await withCode(code)).toEqual(refused);
    });
    await isGone(id);
    expect(await withCode(await allowed(session))).toMatchObject({ ok: true });
  });

  it.each([
    ['the job of the connection', (id: string): Promise<unknown> => tidyConnection(context, id)],
    ['the hourly deletion', () => deleteExpiredAccessKeys(context)],
  ])('takes the connection with it when nobody used it, by %s', async (_, tidy) => {
    const [{ id, session }, used] = [await someone(), await connected()];
    await allowed(session);
    const [key] = await keysOf(id);
    await after({ seconds: 59 }, () => tidy(key?.id ?? ''));
    expect(await keysOf(id)).toHaveLength(1);
    await after({ seconds: 60 }, () => tidy(key?.id ?? ''));
    await isGone(id);
    expect(await works(used.token)).toBe(true);
  });
});

describe('a token and its renewal (ADR-0053 §4)', () => {
  it('works for an hour, and a new one until the hour after', async () => {
    const { token, renewalToken } = await connected();
    expect(await after({ seconds: 3599 }, () => works(token))).toBe(true);
    await after({ hours: 1 }, async () => {
      expect(await works(token)).toBe(false);
      const renewed = await given(withRenewal(renewalToken));
      expect(renewed.seconds).toBe(3600);
      expect(renewed.renewalToken).not.toBe(renewalToken);
      expect(await works(renewed.token)).toBe(true);
      // The one before no longer works, from the renewal on.
      expect(await works(token)).toBe(false);
    });
  });

  it('gives the same answer to the same renewal within 30 seconds, which lasts no longer', async () => {
    const { renewalToken } = await connected();
    const first = await given(withRenewal(renewalToken));
    const second = await after({ seconds: 29 }, () => given(withRenewal(renewalToken)));
    expect(second).toEqual({ ...first, seconds: 3571 });
    expect(await works(first.token)).toBe(true);
    expect(await given(withRenewal(first.renewalToken))).toMatchObject({ ok: true });
  });

  it('gives two renewals at the same moment one answer (TEST-10)', async () => {
    const { renewalToken } = await connected();
    const [one, other] = await Promise.all([withRenewal(renewalToken), withRenewal(renewalToken)]);
    expect(one).toMatchObject({ ok: true });
    expect(other).toEqual(one);
  });

  it.each([
    ['the job of the connection', (id: string): Promise<unknown> => tidyConnection(context, id)],
    ['the hourly deletion', () => deleteExpiredAccessKeys(context)],
  ])(
    'keeps that answer readable only with the old token, for 30 seconds, by %s',
    async (_, tidy) => {
      const { id, renewalToken } = await connected();
      const renewed = await given(withRenewal(renewalToken));
      const key = (await keysOf(id))[0]?.id ?? '';
      const stored = async () => {
        const rows = await context.db.select().from(connections).where(eq(connections.keyId, key));
        return rows[0]?.answer;
      };
      const answer = (await stored()) ?? '';
      expect(answer).not.toBe('');
      expect(Buffer.from(answer, 'base64url').toString('latin1')).not.toContain(renewed.token);
      await after({ seconds: 29 }, () => tidy(key));
      expect(await stored()).toBe(answer);
      await after({ seconds: 30 }, () => tidy(key));
      expect(await stored()).toBeNull();
      expect(await works(renewed.token)).toBe(true);
    },
  );

  it.each([
    ['after 30 seconds', false, { seconds: 30 }],
    ['once the new one was used', true, { seconds: 1 }],
  ])('ends the connection when an old renewal token comes %s', async (_, used, time) => {
    const { id, renewalToken } = await connected();
    const renewed = await given(withRenewal(renewalToken));
    if (used) await given(withRenewal(renewed.renewalToken));
    expect(await after(time, () => withRenewal(renewalToken))).toEqual(refused);
    await isGone(id);
    expect(await works(renewed.token)).toBe(false);
    expect(await withRenewal(renewed.renewalToken)).toEqual(refused);
  });

  it('ends the connection for an old renewal token or a used code, also over its limit', async () => {
    const overLimit = async () => {
      const who = await connected();
      const renewed = await given(withRenewal(who.renewalToken));
      const again = await given(withRenewal(renewed.renewalToken));
      await context.db.update(rateLimits).set({ count: 60 });
      const limited = { ok: false, error: 'limit' };
      expect(await withRenewal(again.renewalToken)).toEqual(limited);
      // One that may still be repeated isn't a sign of anything.
      expect(await withRenewal(renewed.renewalToken)).toEqual(limited);
      expect(await works(again.token)).toBe(true);
      return { ...who, again, previous: renewed.renewalToken };
    };
    const old = await overLimit();
    expect(await withRenewal(old.renewalToken)).toEqual(refused);
    await isGone(old.id);
    expect(await works(old.again.token)).toBe(false);
    const late = await overLimit();
    expect(await after({ seconds: 30 }, () => withRenewal(late.previous))).toEqual(refused);
    await isGone(late.id);
    const code = await overLimit();
    expect(await withCode(code.code)).toEqual(refused);
    await isGone(code.id);
  });

  it('ends the connection when another assistant sends its renewal token', async () => {
    const { id, renewalToken } = await connected();
    expect(await withRenewal(renewalToken, { client_id: claude.clientId })).toEqual(refused);
    await isGone(id);
  });

  it('never makes a connection last longer than its year', async () => {
    const { id, token, renewalToken } = await connected();
    await context.db
      .update(accessKeys)
      .set({ madeOn: '2025-10-08' })
      .where(eq(accessKeys.accountId, id));
    expect(await works(token)).toBe(false);
    expect(await withRenewal(renewalToken)).toEqual(refused);
    await isGone(id);
  });

  it.each([
    [
      'suspended',
      (id: string): Promise<unknown> =>
        context.db.insert(suspensions).values({
          ...{ accountId: id, reason: 'misuse', caseNumber: 'A-1' },
          suspendedAt: new Date(context.clock.now().epochMilliseconds),
        }),
    ],
    ['waiting after a recovery', (id: string) => waiting(id)],
  ])('gives nothing while the account is %s, by code or renewal', async (_, become) => {
    const { id, session, renewalToken } = await connected();
    const other = { assistant: claude, challenge: sha(verifier), state: null };
    const code = await allowed(session, { asked: other });
    await become(id);
    expect(await withRenewal(renewalToken)).toEqual(refused);
    expect(await withCode(code, { client_id: claude.clientId })).toEqual(refused);
  });
});

describe('what a request for tokens has to be (ADR-0053 §4, §5)', () => {
  it.each([
    ['no kind of request', { grant_type: '' }, 'unsupported_grant_type'],
    ['another kind', { grant_type: 'client_credentials' }, 'unsupported_grant_type'],
    ['a password', { grant_type: 'password' }, 'unsupported_grant_type'],
    ['an unknown app', { client_id: 'https://evil.example/' }, 'invalid_client'],
    ['no code', { code: '' }, 'invalid_request'],
    ['no proof', { code_verifier: '' }, 'invalid_request'],
    ['too short a proof', { code_verifier: 'a'.repeat(42) }, 'invalid_request'],
    ['another server', { resource: 'https://householdr.example.org' }, 'invalid_target'],
  ])('refuses %s, and leaves the code as it is', async (_, fields, error) => {
    const { session } = await someone();
    const code = await allowed(session);
    expect(await withCode(code, fields)).toEqual({ ok: false, error });
    expect(await withCode(code)).toMatchObject({ ok: true });
  });

  it.each(['grant_type', 'client_id', 'code', 'code_verifier', 'redirect_uri', 'resource'])(
    'refuses %s sent twice',
    async (field) => {
      const { session } = await someone();
      const code = await allowed(session);
      const twice = `&${field}=a&${field}=a`;
      expect(await withCode(code, {}, twice)).toEqual({ ok: false, error: 'invalid_request' });
      expect(await withCode(code)).toMatchObject({ ok: true });
    },
  );

  it('refuses a renewal without a token, or with one that never was', async () => {
    expect(await withRenewal('')).toEqual({ ok: false, error: 'invalid_request' });
    for (const token of ['x', 'a'.repeat(43), 'a'.repeat(86)]) {
      expect(await withRenewal(token)).toEqual(refused);
    }
  });

  it('is limited for each connection by itself (SEC-9)', async () => {
    const [one, other] = [await connected(), await connected()];
    await context.db.update(rateLimits).set({ count: 59 });
    const { renewalToken } = await given(withRenewal(one.renewalToken));
    expect(await withRenewal(renewalToken)).toEqual({ ok: false, error: 'limit' });
    await context.db.delete(rateLimits);
    expect(await withRenewal(other.renewalToken)).toMatchObject({ ok: true });
  });

  it('is limited for all without a connection together, which leaves the others alone', async () => {
    const { renewalToken } = await connected();
    await context.db.delete(rateLimits);
    expect(await withRenewal('x')).toEqual(refused);
    await context.db.update(rateLimits).set({ count: 300 });
    expect(await withRenewal('x')).toEqual({ ok: false, error: 'limit' });
    expect(await ask({ grant_type: 'password' })).toEqual({ ok: false, error: 'limit' });
    expect(await withRenewal(renewalToken)).toMatchObject({ ok: true });
  });

  it('counts for the same 300 requests an hour as a key (ADR-0025 §4)', async () => {
    const { token } = await connected();
    await context.db.delete(rateLimits);
    expect(await works(token)).toBe(true);
    await context.db.update(rateLimits).set({ count: 300 });
    expect(await use(token)).toEqual({ ok: false, error: 'limit' });
  });
});

type Someone = Awaited<ReturnType<typeof connected>>;

describe('what ends a connection (ADR-0053 §1)', () => {
  it.each<[string, (who: Someone) => Promise<unknown>]>([
    [
      'its holder',
      async ({ session }) => {
        const [key] = (await accessKeysOf(context, session)) ?? [];
        return endAccessKey(context, session, { key: key?.id });
      },
    ],
    ['signing out all other devices', ({ session }) => signOutOtherDevices(context, session)],
    [
      'changing the password',
      ({ session }) =>
        changePassword(
          {
            ...context,
            logger: recordingLogger(),
            checkBreach: () => Promise.resolve('not-breached'),
          },
          session,
          { password: 'another long battery staple' },
          testPasswordFactor(password),
        ),
    ],
    ['the operator signing everyone out', () => signOutEveryone(context, { preview: false })],
  ])('is %s, with its tokens and a code that wasn’t used yet', async (_, end) => {
    const who = await connected();
    const other = { assistant: claude, challenge: sha(verifier), state: null };
    const code = await allowed(who.session, { asked: other });
    await end(who);
    if (_ === 'its holder') await end(who);
    await isGone(who.id);
    expect(await works(who.token)).toBe(false);
    expect(await withRenewal(who.renewalToken)).toEqual(refused);
    expect(await withCode(code, { client_id: claude.clientId })).toEqual(refused);
  });

  it('gives no tokens for a connection that ends at the same moment (TEST-10)', async () => {
    const { id, renewalToken } = await connected();
    let renewing: ReturnType<typeof withRenewal> | undefined;
    await context.db.transaction(async (tx) => {
      await tx.delete(accessKeys).where(eq(accessKeys.accountId, id));
      renewing = withRenewal(renewalToken);
      await expect.poll(() => lockWaits(context.db)).toBeGreaterThan(0);
    });
    expect(await renewing).toEqual(refused);
    await isGone(id);
  });
});

function waiting(id: string) {
  const waitsUntil = new Date(context.clock.now().add({ hours: 24 }).epochMilliseconds);
  return context.db
    .update(accounts)
    .set({ recoveredAt: new Date(0), waitsUntil })
    .where(eq(accounts.id, id));
}

/** The account of a child in a household that `id` starts. */
async function childAccount(id: string) {
  const created = await createHousehold(
    {
      db: context.db,
      actor: { account: id, twoFactor: true },
      account: { id, managed: false, guardians: [] },
    },
    {
      ...{ name: 'Ash Lane', headName: 'Robin', country: 'BE', timeZone: 'Europe/Brussels' },
      ...{ language: 'en', weekStartDay: 1, adult: true },
    },
  );
  if (!created.ok) throw new Error('No household');
  return addTestChild(context.db, created.householdId);
}
