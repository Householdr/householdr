import { recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accounts,
  deviceRequests,
  rateLimits,
  securityRecords,
  sessions,
  type JobQueue,
} from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareAccountEmail } from './account-emails';
import type { Cookie } from './cookies';
import {
  approveDevice,
  askedToSignIn,
  askToSignIn,
  collectSession,
  deleteOldDeviceRequests,
  deviceCookie,
  findAskingDevice,
} from './device-sign-in';
import { confirmWithPassword, signedInRecently } from './passkeys';
import { requestPasswordReset, setNewPassword } from './password-reset';
import {
  currentSession,
  signedInDevices,
  signOutDevice,
  signOutOtherDevices,
  type Session,
} from './sessions';
import { signInWithPassword } from './sign-in';
import { createTestAccount, startTestQueue, testSignInContext } from './testing';
import type { TwoFactorContext } from './two-factor';

// Signing in a new device by approving it on another one (ADR-0010 §4), on a real database (TEST-11).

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
beforeEach(async () => {
  await test.context.db.delete(rateLimits);
  await test.context.db.delete(deviceRequests);
});

const password = 'correct horse battery staple';
const phone = {
  address: '192.0.2.1',
  userAgent: 'Mozilla/5.0 (Android 16; Mobile; rv:143.0) Gecko/143.0 Firefox/143.0',
};
const laptop = {
  address: '198.51.100.7',
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0',
};
let next = 0;

const sessionOf = async (cookies: Cookie[]) => {
  const cookie = cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`);
  return (await currentSession(context.auth, new Headers({ cookie: cookie.join('; ') }))).session;
};

/** A new account, signed in on the phone. */
const signedIn = async () => {
  const email = `person-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password });
  const result = await signInWithPassword(context, { email, password }, phone);
  const session = result.ok ? await sessionOf(result.cookies) : null;
  if (!session) throw new Error('Not signed in.');
  return { id, email, session };
};

/** The laptop asks: its secret, and the code it shows. */
const ask = async (secret?: string, client = laptop) => {
  const asked = await askToSignIn(context, secret, client);
  if (!asked.ok) throw new Error('Not asked.');
  const shown = await askedToSignIn(context, asked.cookie.value);
  if (!shown) throw new Error('No code.');
  return { secret: asked.cookie.value, code: shown.code, cookie: asked.cookie, until: shown.until };
};

/** The ID of the request with `code`, as the approver of `session` finds it. */
const found = async (session: Session, code: string) => {
  const result = await findAskingDevice(context, session, code);
  if (!result.ok) throw new Error(`Not found: ${result.error}`);
  return result.device.id;
};

const approve = async (session: Session, code: string) =>
  approveDevice(context, session, { device: await found(session, code), account: 'own' }, phone);

/** Makes a session look `minutes` old, by the context's clock. */
const age = (session: Session, minutes: number) =>
  context.db
    .update(sessions)
    .set({ createdAt: new Date(context.clock.now().subtract({ minutes }).epochMilliseconds) })
    .where(eq(sessions.id, session.id));

const sessionsOf = (accountId: string) =>
  context.db.select().from(sessions).where(eq(sessions.userId, accountId));

describe('a new device that asks to be signed in (ADR-0010 §4)', () => {
  it('shows a code for 10 minutes, and waits', async () => {
    const { secret, code, cookie, until } = await ask();
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(until.since(context.clock.now()).total('minutes')).toBe(10);
    expect(cookie).toMatchObject({
      name: deviceCookie,
      options: { path: '/', maxAge: 3600, secure: true, httpOnly: true, sameSite: 'lax' },
    });
    // The page shows the same code again.
    expect((await askedToSignIn(context, secret))?.code).toBe(code);
    expect(await collectSession(context, secret, laptop)).toEqual({ ok: false, error: 'waiting' });
    test.context.clock.advance({ minutes: 10 });
    expect(await askedToSignIn(context, secret)).toBeNull();
    expect(await collectSession(context, secret, laptop)).toEqual({ ok: false, error: 'expired' });
  });

  it('is known only by hashes, and by the names of its browser and system (SEC-7)', async () => {
    const { secret, code } = await ask();
    const rows = await context.db.select().from(deviceRequests);
    expect(rows).toMatchObject([{ browser: 'Firefox', system: 'Linux', accountId: null }]);
    const stored = JSON.stringify(rows);
    for (const plain of [secret, code, code.replace('-', ''), laptop.address]) {
      expect(stored).not.toContain(plain);
    }
  });

  it('replaces its own request when it asks again, with the same cookie', async () => {
    const { session } = await signedIn();
    const first = await ask();
    const second = await ask(first.secret);
    expect(second.secret).toBe(first.secret);
    expect(second.code).not.toBe(first.code);
    expect(await findAskingDevice(context, session, first.code)).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect((await approve(session, second.code)).ok).toBe(true);
  });

  it('can ask 5 times an hour, and its network 10 times (ADR-0017 §5)', async () => {
    const { secret } = await ask();
    for (let asked = 1; asked < 5; asked++) await ask(secret);
    const limit = { ok: false, error: 'limit' };
    expect(await askToSignIn(context, secret, laptop)).toEqual(limit);
    // Without its cookie it is another device, on the same network.
    for (let asked = 5; asked < 10; asked++) await ask();
    expect(await askToSignIn(context, undefined, laptop)).toEqual(limit);
    expect((await askToSignIn(context, undefined, phone)).ok).toBe(true);
    test.context.clock.advance({ hours: 1 });
    expect((await askToSignIn(context, secret, laptop)).ok).toBe(true);
  });

  it('has no request without a cookie it was given', async () => {
    for (const secret of [undefined, '', 'made-up', 'x'.repeat(43), 'x'.repeat(5000)]) {
      expect(await askedToSignIn(context, secret)).toBeNull();
      expect(await collectSession(context, secret, laptop)).toEqual({
        ok: false,
        error: 'expired',
      });
    }
  });
});

describe('approving a device (ADR-0010 §4)', () => {
  it('finds it by its code however it is typed, and says what it is', async () => {
    const { session } = await signedIn();
    const { code } = await ask();
    for (const typed of [code, code.toLowerCase(), ` ${code.replace('-', ' ')} `]) {
      const result = await findAskingDevice(context, session, typed);
      expect(result).toEqual({
        ok: true,
        device: {
          id: expect.any(String) as string,
          code,
          browser: 'Firefox',
          system: 'Linux',
          askedAt: context.clock.now(),
          forChild: false,
          shared: 'no',
        },
      });
    }
  });

  it('finds none for another code, and counts at most 20 an hour (ADR-0017 §5)', async () => {
    const { session } = await signedIn();
    const { code } = await ask();
    // Not a code at all, so there is nothing to look up or count.
    expect(await findAskingDevice(context, session, 'hello')).toMatchObject({
      error: 'not-found',
    });
    for (let typed = 0; typed < 20; typed++) {
      expect(await findAskingDevice(context, session, 'AAAA-AAAA')).toEqual({
        ok: false,
        error: 'not-found',
      });
    }
    expect(await findAskingDevice(context, session, code)).toEqual({
      ok: false,
      error: 'limit',
    });
    const other = await signedIn();
    expect((await findAskingDevice(context, other.session, code)).ok).toBe(true);
  });

  it('signs that device in to the approver’s account, once', async () => {
    const { id, session } = await signedIn();
    const { secret, code } = await ask();
    expect(await approve(session, code)).toEqual({ ok: true });
    const collected = await collectSession(context, secret, laptop);
    if (!collected.ok) throw new Error(collected.error);
    const own = await sessionOf(collected.cookies);
    expect(own?.accountId).toBe(id);
    expect(own?.id).not.toBe(session.id);
    expect(collected.cookies[0]?.options).toMatchObject({ httpOnly: true, secure: true });
    expect(await signedInDevices(context, session)).toMatchObject([
      { browser: 'Firefox', system: 'Android', current: true },
      { browser: 'Firefox', system: 'Linux', current: false },
    ]);
    expect(await collectSession(context, secret, laptop)).toEqual({ ok: false, error: 'expired' });
    expect(await findAskingDevice(context, session, code)).toMatchObject({ ok: false });
  });

  it('signs in nobody else: only the browser that asked collects the session', async () => {
    const { session } = await signedIn();
    const asking = await ask();
    const other = await ask();
    await approve(session, asking.code);
    expect(await collectSession(context, other.secret, laptop)).toEqual({
      ok: false,
      error: 'waiting',
    });
    expect((await collectSession(context, asking.secret, laptop)).ok).toBe(true);
  });

  it('gives one session when the new device collects it twice at the same time', async () => {
    const { id, session } = await signedIn();
    const { secret, code } = await ask();
    await approve(session, code);
    const results = await Promise.all([
      collectSession(context, secret, laptop),
      collectSession(context, secret, laptop),
    ]);
    expect(results.map(({ ok }) => ok).sort()).toEqual([false, true]);
    expect(await sessionsOf(id)).toHaveLength(2);
  });

  it('lets one of two accounts approve it', async () => {
    const [one, two] = [await signedIn(), await signedIn()];
    const { code } = await ask();
    const ids = [await found(one.session, code), await found(two.session, code)];
    const results = await Promise.all([
      approveDevice(context, one.session, { device: ids[0], account: 'own' }, phone),
      approveDevice(context, two.session, { device: ids[1], account: 'own' }, phone),
    ]);
    expect(results.map(({ ok }) => ok).sort()).toEqual([false, true]);
    expect(results).toContainEqual({ ok: false, error: 'not-found' });
  });

  it('needs a recent sign-in, and changes nothing without one (§6)', async () => {
    const { id, session } = await signedIn();
    const { secret, code } = await ask();
    const device = await found(session, code);
    await age(session, 10);
    expect(await approveDevice(context, session, { device, account: 'own' }, phone)).toEqual({
      ok: false,
      error: 'confirm',
    });
    expect(await collectSession(context, secret, laptop)).toMatchObject({ error: 'waiting' });
    const waiting = await context.db
      .select()
      .from(accountEmails)
      .where(eq(accountEmails.accountId, id));
    expect(waiting).toEqual([]);
  });

  it('refuses one that expired, or that isn’t one', async () => {
    const { id, session } = await signedIn();
    const { code } = await ask();
    const device = await found(session, code);
    test.context.clock.advance({ minutes: 10 });
    await age(session, 0);
    const refused = { ok: false, error: 'not-found' };
    expect(await approveDevice(context, session, { device, account: 'own' }, phone)).toEqual(
      refused,
    );
    expect(
      await approveDevice(context, session, { device: 'made-up', account: 'own' }, phone),
    ).toEqual(refused);
    expect(await approveDevice(context, session, { device: null, account: 'own' }, phone)).toEqual(
      refused,
    );
    const waiting = await context.db
      .select()
      .from(accountEmails)
      .where(eq(accountEmails.accountId, id));
    expect(waiting).toEqual([]);
  });

  it('e-mails the account’s holder, and changes nothing if that can’t be queued', async () => {
    const { id, email, session } = await signedIn();
    const { secret, code } = await ask();
    const device = await found(session, code);
    const failing = vi.spyOn(queue, 'send').mockRejectedValueOnce(new Error('No queue'));
    try {
      await expect(
        approveDevice(context, session, { device, account: 'own' }, phone),
      ).rejects.toThrow('No queue');
    } finally {
      failing.mockRestore();
    }
    expect(await collectSession(context, secret, laptop)).toMatchObject({ error: 'waiting' });
    expect(await approveDevice(context, session, { device, account: 'own' }, phone)).toEqual({
      ok: true,
    });
    const rows = await context.db
      .select()
      .from(accountEmails)
      .where(eq(accountEmails.accountId, id));
    expect(rows).toHaveLength(1);
    expect(await prepareAccountEmail(context, rows[0]?.id ?? '')).toEqual({
      kind: 'device-approved',
      culture: 'en-BE',
      to: email,
    });
  });

  it('records the approval, and the sign-in it led to (ADR-0012 §2)', async () => {
    const { id, session } = await signedIn();
    const { secret, code } = await ask();
    await context.db.delete(securityRecords).where(eq(securityRecords.accountId, id));
    await approve(session, code);
    const records = () =>
      context.db.select().from(securityRecords).where(eq(securityRecords.accountId, id));
    const approved = {
      kind: 'device-approval',
      ipAddress: phone.address,
      browser: 'Firefox',
      system: 'Linux',
    };
    expect(await records()).toMatchObject([approved]);
    await collectSession(context, secret, laptop);
    const both = await records();
    expect(both).toHaveLength(2);
    expect(both).toContainEqual(
      expect.objectContaining({
        kind: 'sign-in',
        ipAddress: laptop.address,
        system: 'Linux',
      }),
    );
  });
});

describe('the session of an approved device (ADR-0010 §4, clarification)', () => {
  it('is no recent sign-in until the person confirms it’s them', async () => {
    const { session } = await signedIn();
    const { secret, code } = await ask();
    await approve(session, code);
    const collected = await collectSession(context, secret, laptop);
    const own = collected.ok ? await sessionOf(collected.cookies) : null;
    if (!own) throw new Error('Not signed in.');
    expect(await signedInRecently(context, session)).toBe(true);
    expect(await signedInRecently(context, own)).toBe(false);
    // So it can't approve another device yet.
    const another = await ask();
    expect(await approve(own, another.code)).toEqual({ ok: false, error: 'confirm' });
    const confirmed = await confirmWithPassword(context, own, { password }, laptop);
    const again = confirmed.ok ? await sessionOf(confirmed.cookies) : null;
    if (!again) throw new Error('Not confirmed.');
    expect(await signedInRecently(context, again)).toBe(true);
  });
});

describe('an approval that wasn’t collected yet (ADR-0010 §4, clarification)', () => {
  it('lapses when the session that gave it is signed out', async () => {
    const { id, email, session } = await signedIn();
    const elsewhere = await signInWithPassword(context, { email, password }, laptop);
    const other = elsewhere.ok ? await sessionOf(elsewhere.cookies) : null;
    if (!other) throw new Error('Not signed in.');
    const { secret, code } = await ask();
    await approve(session, code);
    await signOutDevice(context, other, { session: session.id });
    expect(await collectSession(context, secret, laptop)).toEqual({ ok: false, error: 'expired' });
    expect(await sessionsOf(id)).toHaveLength(1);
  });

  it('lapses when that session signs out all other devices', async () => {
    const { id, session } = await signedIn();
    const { secret, code } = await ask();
    await approve(session, code);
    await signOutOtherDevices(context, session);
    expect(await collectSession(context, secret, laptop)).toEqual({ ok: false, error: 'expired' });
    expect(await sessionsOf(id)).toHaveLength(1);
  });

  it('lapses when that session expired', async () => {
    const { session } = await signedIn();
    const { secret, code } = await ask();
    await approve(session, code);
    await context.db
      .update(sessions)
      .set({ expiresAt: new Date(context.clock.now().epochMilliseconds) })
      .where(eq(sessions.id, session.id));
    expect(await collectSession(context, secret, laptop)).toEqual({ ok: false, error: 'expired' });
  });

  /** The token of a reset link for the account, as the worker would send it. */
  const resetToken = async (id: string, email: string) => {
    await requestPasswordReset(context, { email });
    const [row] = await context.db
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(and(eq(accountEmails.accountId, id), eq(accountEmails.kind, 'password-reset')));
    const prepared = await prepareAccountEmail(context, row?.id ?? '');
    if (prepared?.kind !== 'password-reset') throw new Error('No link.');
    return prepared.link.split('/').at(-1);
  };

  it('lapses at a password reset', async () => {
    const { id, email, session } = await signedIn();
    const { secret, code } = await ask();
    await approve(session, code);
    const token = await resetToken(id, email);
    expect(await setNewPassword(context, { token, password: `${password} 2` })).toEqual({
      ok: true,
    });
    expect(await collectSession(context, secret, laptop)).toEqual({ ok: false, error: 'expired' });
    expect(await sessionsOf(id)).toEqual([]);
  });

  it('leaves no session when both happen at the same time', async () => {
    const { id, email, session } = await signedIn();
    const { secret, code } = await ask();
    await approve(session, code);
    const token = await resetToken(id, email);
    const [reset] = await Promise.all([
      setNewPassword(context, { token, password: `${password} 2` }),
      collectSession(context, secret, laptop),
    ]);
    expect(reset).toEqual({ ok: true });
    expect(await sessionsOf(id)).toEqual([]);
  });

  it('goes with the account', async () => {
    const { id, session } = await signedIn();
    const { secret, code } = await ask();
    await approve(session, code);
    await context.db.delete(accounts).where(eq(accounts.id, id));
    expect(await collectSession(context, secret, laptop)).toEqual({ ok: false, error: 'expired' });
  });
});

describe('deleting old requests (ADR-0012 §5)', () => {
  it('keeps one for 7 days after it expired or was used', async () => {
    const { session } = await signedIn();
    const used = await ask();
    await approve(session, used.code);
    await collectSession(context, used.secret, laptop);
    await ask();
    const left = () => context.db.select({ usedAt: deviceRequests.usedAt }).from(deviceRequests);
    test.context.clock.advance({ hours: 7 * 24 - 1, minutes: 59 });
    await deleteOldDeviceRequests(context);
    expect(await left()).toHaveLength(2);
    test.context.clock.advance({ minutes: 1 });
    await deleteOldDeviceRequests(context);
    // The other one expired 10 minutes later.
    expect(await left()).toEqual([{ usedAt: null }]);
    test.context.clock.advance({ minutes: 10 });
    await deleteOldDeviceRequests(context);
    expect(await left()).toEqual([]);
  });
});
