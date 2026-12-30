import { createHousehold } from '@householdr/application';
import { lockWaits, recordingLogger } from '@householdr/application/testing';
import {
  accessKeys,
  accessKeysSeen,
  accountEmails,
  accounts,
  rateLimits,
  sessions,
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
  seeAccessKeys,
  unseenAccessKeys,
} from './access-keys';
import { holdAccount } from './holds';
import { changePassword } from './password-change';
import {
  currentSession,
  endOtherSessions,
  signOutDevice,
  signOutOtherDevices,
  type Session,
} from './sessions';
import { signInWithPassword } from './sign-in';
import { signOutEveryone } from './sign-out-everyone';
import {
  addTestChild,
  createTestAccount,
  startTestQueue,
  testPasswordFactor,
  testSignInContext,
} from './testing';

// Making, using and ending access keys (ADR-0025 §2–§4), on a real database (TEST-11).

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

const password = 'correct horse battery staple';
let next = 0;

const newAccount = async () => {
  const email = `person-${String(++next)}@example.org`;
  return { email, id: await createTestAccount(context.auth, { email, password }) };
};

/** Signs in to `email`, as of now by the test's clock. */
const signIn = async (email: string): Promise<Session> => {
  const client = { address: '192.0.2.1', userAgent: null };
  const result = await signInWithPassword(context, { email, password }, client);
  if (!result.ok) throw new Error(result.error);
  const cookie = result.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`);
  const { session } = await currentSession(
    context.auth,
    new Headers({ cookie: cookie.join('; ') }),
  );
  if (!session) throw new Error('No session');
  await signedInAgo(session, 0);
  return session;
};

const signedInAgo = (session: Session, minutes: number) =>
  context.db
    .update(sessions)
    .set({ createdAt: new Date(context.clock.now().subtract({ minutes }).epochMilliseconds) })
    .where(eq(sessions.id, session.id));

beforeEach(() => context.db.delete(rateLimits));

const made = async (session: Session, input: object = {}) => {
  const result = await makeAccessKey(context, session, {
    name: 'Kitchen screen',
    mayMark: false,
    ...input,
  });
  if (!result.ok) throw new Error(result.error);
  return result.secret;
};

/** Someone signed in, with a key. */
const withKey = async (input?: object) => {
  const { id, email } = await newAccount();
  const session = await signIn(email);
  return { id, email, session, secret: await made(session, input) };
};

const use = (secret: string) => accessKeyHolder(context, `Bearer ${secret}`);
/** Whether a request with this key gets in; every one that doesn't gets the same answer (§4). */
const works = async (secret: string) => {
  const found = await use(secret);
  if (!found.ok) expect(found).toEqual({ ok: false, error: 'unknown' });
  return found.ok;
};
const emailsOf = async (id: string) =>
  (await context.db.select().from(accountEmails).where(eq(accountEmails.accountId, id))).map(
    ({ kind }) => kind,
  );
const madeAgo = (id: string, ago: Temporal.DurationLike) =>
  context.db
    .update(accessKeys)
    .set({
      madeOn: context.clock.now().toZonedDateTimeISO('UTC').toPlainDate().subtract(ago).toString(),
    })
    .where(eq(accessKeys.accountId, id));

describe('making a key (ADR-0025 §2)', () => {
  it('gives its secret once, keeps the hash, and e-mails the holder', async () => {
    const { id, session, secret } = await withKey({ name: '  Kitchen screen ' });
    expect(secret).toMatch(/^[\w-]{43}$/);
    expect(await use(secret)).toEqual({ ok: true, accountId: id, mayMark: false });
    const keys = await context.db.select().from(accessKeys).where(eq(accessKeys.accountId, id));
    expect(JSON.stringify(keys)).not.toContain(secret);
    expect(await accessKeysOf(context, session)).toEqual([
      {
        id: keys[0]?.id,
        name: 'Kitchen screen',
        assistant: null,
        mayMark: false,
        madeOn: Temporal.PlainDate.from('2026-10-08'),
        until: Temporal.PlainDate.from('2027-10-07'),
      },
    ]);
    expect(await emailsOf(id)).toEqual(['access-key-made']);
  });

  it('lets it mark tasks done only when chosen', async () => {
    const { secret } = await withKey({ mayMark: true });
    expect(await use(secret)).toMatchObject({ ok: true, mayMark: true });
  });

  it.each([
    ['no name', { name: ' ', mayMark: false }],
    ['a name of 51 characters', { name: 'a'.repeat(51), mayMark: false }],
    ['no choice of what it may do', { name: 'Screen' }],
  ])('refuses %s', async (_, input) => {
    const session = await signIn((await newAccount()).email);
    expect(await makeAccessKey(context, session, input)).toEqual({ ok: false, error: 'invalid' });
  });

  it('stops at 5, until one ends', async () => {
    const { id, session } = await withKey();
    for (let count = 1; count < 5; count++) {
      await context.db.delete(rateLimits);
      await made(session);
    }
    await context.db.delete(rateLimits);
    const input = { name: 'One more', mayMark: false };
    expect(await makeAccessKey(context, session, input)).toEqual({ ok: false, error: 'too-many' });
    const [first] = (await accessKeysOf(context, session)) ?? [];
    expect(await endAccessKey(context, session, { key: first?.id })).toMatchObject({ ok: true });
    expect(await makeAccessKey(context, session, input)).toMatchObject({ ok: true });
    // Those whose year is over don’t count.
    await madeAgo(id, { years: 1 });
    await context.db.delete(rateLimits);
    expect(await makeAccessKey(context, session, input)).toMatchObject({ ok: true });
  });

  it('stops after 3 in an hour (SEC-9)', async () => {
    const { session } = await withKey();
    await made(session);
    await made(session);
    expect(await makeAccessKey(context, session, { name: 'Fourth', mayMark: false })).toEqual({
      ok: false,
      error: 'later',
    });
  });

  it('needs a sign-in in the last 10 minutes, which ending one doesn’t', async () => {
    const { session, secret } = await withKey();
    await signedInAgo(session, 11);
    expect(await makeAccessKey(context, session, { name: 'Other', mayMark: false })).toEqual({
      ok: false,
      error: 'not-recent',
    });
    const [key] = (await accessKeysOf(context, session)) ?? [];
    expect(await endAccessKey(context, session, { key: key?.id })).toMatchObject({ ok: true });
    expect(await works(secret)).toBe(false);
  });

  it('waits during the 7 days after a recovery with a code (ADR-0030 §2)', async () => {
    const { id, email } = await newAccount();
    const session = await signIn(email);
    const waitsUntil = new Date(context.clock.now().add({ hours: 24 }).epochMilliseconds);
    await context.db
      .update(accounts)
      .set({ recoveredAt: new Date(0), waitsUntil })
      .where(eq(accounts.id, id));
    expect(await makeAccessKey(context, session, { name: 'Screen', mayMark: false })).toEqual({
      ok: false,
      error: 'recovery-wait',
    });
  });
});

describe('who can have a key (ADR-0025 §3)', () => {
  it('is an adult, never a child, which is looked at each time it is used', async () => {
    const { id, secret } = await withKey();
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
    expect(await works(secret)).toBe(true);
    const child = await addTestChild(context.db, created.householdId);
    const session = {
      ...{ id: crypto.randomUUID(), accountId: child, name: 'Robin', culture: 'en-BE' },
      ...{ managed: true, approved: true, keepsTasks: false },
    };
    expect(await accessKeysOf(context, session)).toBeNull();
    expect(await makeAccessKey(context, session, { name: 'Screen', mayMark: false })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    // An account that turns out to be a child’s.
    await context.db
      .update(accessKeys)
      .set({ accountId: child })
      .where(eq(accessKeys.accountId, id));
    expect(await works(secret)).toBe(false);
  });
});

describe('using a key (ADR-0025 §4)', () => {
  it('needs the whole secret, as a bearer token', async () => {
    const { secret } = await withKey();
    expect(await accessKeyHolder(context, `bearer ${secret}`)).toMatchObject({ ok: true });
    for (const header of [
      null,
      '',
      secret,
      `Basic ${secret}`,
      `Bearer ${secret.slice(1)}`,
      `Bearer ${'a'.repeat(43)}`,
    ]) {
      expect(await accessKeyHolder(context, header)).toEqual({ ok: false, error: 'unknown' });
    }
  });

  it('works for a year', async () => {
    const { id, session, secret } = await withKey();
    await madeAgo(id, { days: 364 });
    expect(await works(secret)).toBe(true);
    await madeAgo(id, { years: 1 });
    expect(await use(secret)).toEqual({ ok: false, error: 'unknown' });
    expect(await accessKeysOf(context, session)).toEqual([]);
    expect(await unseenAccessKeys(context, session)).toEqual([]);
  });

  it('allows 300 requests in an hour, for each key by itself', async () => {
    const { session, secret } = await withKey();
    const other = await made(session);
    expect(await works(secret)).toBe(true);
    // As after 299 requests.
    await context.db.update(rateLimits).set({ count: 299 });
    expect(await works(secret)).toBe(true);
    expect(await use(secret)).toEqual({ ok: false, error: 'limit' });
    expect(await works(other)).toBe(true);
  });

  it('refuses the key of someone suspended', async () => {
    const { id, secret } = await withKey();
    await context.db.insert(suspensions).values({
      accountId: id,
      reason: 'misuse',
      caseNumber: 'A-1',
      suspendedAt: new Date(context.clock.now().epochMilliseconds),
    });
    expect(await use(secret)).toEqual({ ok: false, error: 'unknown' });
  });
});

describe('what ends a key (ADR-0025 §2)', () => {
  it('is its holder, and nobody else', async () => {
    const [one, other] = [await withKey(), await withKey()];
    const [key] = (await accessKeysOf(context, one.session)) ?? [];
    const notFound = { ok: false, error: 'not-found' };
    expect(await endAccessKey(context, other.session, { key: key?.id })).toEqual(notFound);
    expect(await endAccessKey(context, one.session, { key: 'none' })).toEqual(notFound);
    expect(await works(one.secret)).toBe(true);
    expect(await endAccessKey(context, one.session, { key: key?.id })).toMatchObject({ ok: true });
    expect([await works(one.secret), await works(other.secret)]).toEqual([false, true]);
  });

  it('is signing out all other devices, not signing out one', async () => {
    const { email, session, secret } = await withKey();
    const elsewhere = await signIn(email);
    expect(await signOutDevice(context, session, { session: elsewhere.id })).toEqual({ ok: true });
    expect(await works(secret)).toBe(true);
    await signOutOtherDevices(context, session);
    expect(await works(secret)).toBe(false);
  });

  it('is changing the password, which leaves the devices signed in and other accounts’ keys', async () => {
    const [{ id, email, session, secret }, other] = [await withKey(), await withKey()];
    await signIn(email);
    const changed = await changePassword(
      { ...context, logger: recordingLogger(), checkBreach: () => Promise.resolve('not-breached') },
      session,
      { password: 'another long battery staple' },
      testPasswordFactor(password),
    );
    expect(changed).toEqual({ ok: true });
    expect([await works(secret), await works(other.secret)]).toEqual([false, true]);
    expect(await context.db.$count(sessions, eq(sessions.userId, id))).toBe(2);
  });

  it('is the operator signing everyone out', async () => {
    const { secret } = await withKey();
    const { accessKeys: ended } = await signOutEveryone(context, { preview: false });
    expect(ended).toBeGreaterThan(0);
    expect(await works(secret)).toBe(false);
  });

  it('is its year’s end, after which it is deleted', async () => {
    const [old, current] = [await withKey(), await withKey()];
    await madeAgo(old.id, { years: 1 });
    expect(await deleteExpiredAccessKeys(context)).toBe(1);
    expect(await deleteExpiredAccessKeys(context)).toBe(0);
    expect(await works(current.secret)).toBe(true);
  });

  it('also ends one being made as the other devices are signed out (TEST-10)', async () => {
    const { id, email } = await newAccount();
    const [here, elsewhere] = [await signIn(email), await signIn(email)];
    let making: ReturnType<typeof makeAccessKey> | undefined;
    await context.db.transaction(async (tx) => {
      await holdAccount(tx, id);
      making = makeAccessKey(context, elsewhere, { name: 'Screen', mayMark: true });
      await expect.poll(() => lockWaits(context.db)).toBeGreaterThan(0);
      await endOtherSessions(tx, here);
    });
    expect(await making).toEqual({ ok: false, error: 'not-recent' });
    expect(await accessKeysOf(context, here)).toEqual([]);
    expect(await emailsOf(id)).toEqual([]);
  });
});

describe('the notice that a key was made (ADR-0025 §2)', () => {
  it('is on every device, until it was seen on that one', async () => {
    const { email, session } = await withKey({ mayMark: true });
    const elsewhere = await signIn(email);
    const [key] = await unseenAccessKeys(context, session);
    expect(key).toMatchObject({ name: 'Kitchen screen', mayMark: true });
    expect(await seeAccessKeys(context, session, { keys: [key?.id] })).toEqual({ ok: true });
    // Seen twice, as from two tabs.
    expect(await seeAccessKeys(context, session, { keys: [key?.id] })).toEqual({ ok: true });
    expect(await unseenAccessKeys(context, session)).toEqual([]);
    expect(await unseenAccessKeys(context, elsewhere)).toEqual([key]);
    await made(session, { name: 'Assistant' });
    expect(await unseenAccessKeys(context, session)).toMatchObject([{ name: 'Assistant' }]);
  });

  it.each(['key', 'session'] as const)(
    'is put away without an error as its %s ends (TEST-10)',
    async (ending) => {
      const { session } = await withKey();
      const id = (await unseenAccessKeys(context, session))[0]?.id ?? '';
      let seeing: ReturnType<typeof seeAccessKeys> | undefined;
      await context.db.transaction(async (tx) => {
        await (ending === 'key'
          ? tx.delete(accessKeys).where(eq(accessKeys.id, id))
          : tx.delete(sessions).where(eq(sessions.id, session.id)));
        seeing = seeAccessKeys(context, session, { keys: [id] });
        await expect.poll(() => lockWaits(context.db)).toBeGreaterThan(0);
      });
      expect(await seeing).toEqual({ ok: true });
      expect(await context.db.$count(accessKeysSeen, eq(accessKeysSeen.keyId, id))).toBe(0);
    },
  );

  it('is only its holder’s to see, and what was seen goes with the key', async () => {
    const [one, other] = [await withKey(), await withKey()];
    const [key] = await unseenAccessKeys(context, one.session);
    await seeAccessKeys(context, other.session, { keys: [key?.id] });
    expect(await context.db.$count(accessKeysSeen, eq(accessKeysSeen.keyId, key?.id ?? ''))).toBe(
      0,
    );
    expect(await seeAccessKeys(context, one.session, { keys: ['x'] })).toEqual({
      ok: false,
      error: 'invalid',
    });
    await seeAccessKeys(context, one.session, { keys: [key?.id] });
    await endAccessKey(context, one.session, { key: key?.id });
    expect(
      await context.db.$count(accessKeysSeen, eq(accessKeysSeen.sessionId, one.session.id)),
    ).toBe(0);
  });
});
