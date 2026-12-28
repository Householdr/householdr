import { lockWaits, recordingLogger } from '@householdr/application/testing';
import {
  accounts,
  deviceRequests,
  pushSubscriptions,
  sessions,
  type JobQueue,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prepareAccountEmail } from './account-emails';
import { createAuth } from './auth';
import type { Cookie } from './cookies';
import {
  approveDevice,
  askedToSignIn,
  askToSignIn,
  collectSession,
  findAskingDevice,
} from './device-sign-in';
import { linkAccount } from './password-reset';
import { currentSession } from './sessions';
import { signInWithPassword } from './sign-in';
import { signOutEveryone } from './sign-out-everyone';
import {
  createTestAccount,
  giveTestCalendar,
  startTestQueue,
  testSignInContext,
  waitingAccountEmail,
} from './testing';

// Signing everyone out (ADR-0017 §11), on a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});
beforeEach(async () => {
  await test.context.db.delete(sessions);
  await test.context.db.delete(deviceRequests);
});

const client = { address: '192.0.2.1', userAgent: null };
const password = 'correct horse battery staple';
let next = 0;

const headersOf = (cookies: Cookie[]) =>
  new Headers({
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
  });

/** A new account, signed in, with a push subscription on that device. */
const signedIn = async () => {
  const { auth, db } = test.context;
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(auth, { email, password });
  const result = await signInWithPassword(test.context, { email, password }, client);
  if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
  const headers = headersOf(result.cookies);
  const { session } = await currentSession(auth, headers);
  if (!session) throw new Error('No session');
  await db.insert(pushSubscriptions).values({
    accountId: session.accountId,
    sessionId: session.id,
    endpoint: `https://push.example.org/${session.id}`,
    p256dh: 'key',
    auth: 'secret',
  });
  return { headers, session };
};

/** A new device that asks to be signed in: its secret, and the code it shows. */
const asking = async () => {
  const asked = await askToSignIn(test.context, undefined, client);
  const secret = asked.ok ? asked.cookie.value : undefined;
  const shown = await askedToSignIn(test.context, secret);
  if (!shown) throw new Error('Not asked');
  return { secret, code: shown.code };
};

const left = async () => {
  const { db } = test.context;
  return {
    sessions: await db.$count(sessions),
    subscriptions: await db.$count(pushSubscriptions),
    requests: await db.$count(deviceRequests),
  };
};

describe('signOutEveryone (ADR-0017 §11)', () => {
  it('ends every session of everyone, and what waits for one, but only counts them first', async () => {
    const { context } = test;
    const [robin, alex, sam] = [await signedIn(), await signedIn(), await signedIn()];
    // One that expired already isn't counted, but goes too.
    const now = new Date(context.clock.now().epochMilliseconds);
    await context.db
      .update(sessions)
      .set({ expiresAt: now })
      .where(eq(sessions.id, sam.session.id));
    const [approved, waiting] = [await asking(), await asking()];
    const device = await findAskingDevice(context, robin.session, approved.code);
    if (!device.ok) throw new Error(device.error);
    const approving = { ...context, queue, logger: recordingLogger() };
    const input = { device: device.device.id, account: 'own' };
    expect(await approveDevice(approving, robin.session, input, client)).toEqual({ ok: true });

    const calendars = await Promise.all(
      [robin, alex].map(({ session }) => giveTestCalendar(context.db, session.accountId)),
    );
    const working = () => Promise.all(calendars.map((has) => has()));
    const ends = { sessions: 2, deviceRequests: 2, calendarAddresses: 2, accessKeys: 0 };
    expect(await signOutEveryone(context, { preview: true })).toEqual(ends);
    expect(await left()).toEqual({ sessions: 3, subscriptions: 3, requests: 2 });
    expect(await working()).toEqual([true, true]);
    expect(await signOutEveryone(context, { preview: false })).toEqual(ends);
    expect(await left()).toEqual({ sessions: 0, subscriptions: 0, requests: 0 });
    expect(await working()).toEqual([false, false]);
    for (const { headers } of [robin, alex]) {
      expect((await currentSession(context.auth, headers)).session).toBeNull();
    }
    for (const { secret } of [approved, waiting]) {
      expect(await collectSession(context, secret, client)).toEqual({
        ok: false,
        error: 'expired',
      });
    }
    // They sign in again as before.
    await signedIn();
    expect(await left()).toMatchObject({ sessions: 1 });
  });

  it('stops links to reset a password, but one asked for after it works', async () => {
    const { context } = test;
    const { session } = await signedIn();
    const reset = async () => {
      const id = await waitingAccountEmail(context.db, session.accountId);
      const email = await prepareAccountEmail(context, id);
      if (email?.kind !== 'password-reset') throw new Error('No link');
      return email.link.split('/').at(-1);
    };
    const works = { accountId: session.accountId, byCode: false };
    const before = await reset();
    await signOutEveryone(context, { preview: true });
    expect(await linkAccount(context, before)).toEqual(works);
    await signOutEveryone(context, { preview: false });
    expect(await linkAccount(context, before)).toBeNull();
    expect(await linkAccount(context, await reset())).toEqual(works);
  });

  it('ends a session that is just being made too (TEST-10)', async () => {
    const { db } = test.context;
    const { session } = await signedIn();
    let ending: ReturnType<typeof signOutEveryone> | undefined;
    await db.transaction(async (tx) => {
      await tx.select().from(accounts).where(eq(accounts.id, session.accountId)).for('update');
      ending = signOutEveryone(test.context, { preview: false });
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
      await tx.insert(sessions).values({
        userId: session.accountId,
        token: crypto.randomUUID(),
        expiresAt: new Date(test.context.clock.now().add({ hours: 1 }).epochMilliseconds),
      });
    });
    expect(await ending).toEqual({
      sessions: 2,
      deviceRequests: 0,
      calendarAddresses: 0,
      accessKeys: 0,
    });
    expect(await left()).toMatchObject({ sessions: 0 });
  });
});

// What docs/self-hosting.md says of changing SESSION_SECRET.
describe('another session secret', () => {
  it('signs everyone out, but leaves their sessions and push subscriptions', async () => {
    const { headers, session } = await signedIn();
    const other = createAuth({
      db: test.context.db,
      baseUrl: 'https://householdr.example.org',
      secret: 'another-secret-of-at-least-32-characters',
      totpKeys: test.totpKeys,
    });
    expect((await currentSession(other, headers)).session).toBeNull();
    expect(await left()).toMatchObject({ sessions: 1, subscriptions: 1 });
    expect((await currentSession(test.context.auth, headers)).session?.id).toBe(session.id);
  });
});
