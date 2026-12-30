import { createHousehold, ownCalendar } from '@householdr/application';
import { lockWaits } from '@householdr/application/testing';
import {
  accountEmails,
  accounts,
  calendarAddresses,
  rateLimits,
  sessions,
  type JobQueue,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prepareAccountEmail } from './account-emails';
import { calendarAddressOf, endCalendarAddress, makeCalendarAddress } from './calendar-address';
import { holdAccount } from './holds';
import { currentSession, endOtherSessions, signOutOtherDevices, type Session } from './sessions';
import { signInWithPassword } from './sign-in';
import { addTestChild, createTestAccount, startTestQueue, testSignInContext } from './testing';

// Making and ending the address of someone's own calendar (ADR-0041 §2), on a real database (TEST-11).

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

const made = async (session: Session) => {
  const result = await makeCalendarAddress(context, session);
  if (!result.ok) throw new Error(result.error);
  return result.token;
};

const works = async (token: string) => (await ownCalendar(context, token)) !== null;
const emailsOf = async (id: string) =>
  (await context.db.select().from(accountEmails).where(eq(accountEmails.accountId, id))).map(
    ({ kind }) => kind,
  );

describe('making an address (ADR-0041 §2)', () => {
  it('gives it once, keeps its hash and the day, and e-mails the holder', async () => {
    const { id, email } = await newAccount();
    const session = await signIn(email);
    expect(await calendarAddressOf(context, session)).toEqual({ madeOn: null, confirm: false });
    const token = await made(session);
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(await works(token)).toBe(true);
    const [row] = await context.db
      .select()
      .from(calendarAddresses)
      .where(eq(calendarAddresses.accountId, id));
    expect(row).toMatchObject({ madeOn: '2026-10-08' });
    expect(JSON.stringify(row)).not.toContain(token);
    expect((await calendarAddressOf(context, session))?.madeOn?.toString()).toBe('2026-10-08');
    expect(await emailsOf(id)).toEqual(['calendar-address-made']);
  });

  it('e-mails a link to the page that ends it', async () => {
    const { id, email } = await newAccount();
    await made(await signIn(email));
    const [row] = await context.db
      .select()
      .from(accountEmails)
      .where(eq(accountEmails.accountId, id));
    expect(await prepareAccountEmail(context, row?.id ?? '')).toMatchObject({
      kind: 'calendar-address-made',
      link: 'https://householdr.example.org/account/calendar',
    });
  });

  it('ends the one there was, and only that account’s', async () => {
    const [one, other] = [await newAccount(), await newAccount()];
    const session = await signIn(one.email);
    const [first, theirs] = [await made(session), await made(await signIn(other.email))];
    const second = await made(session);
    expect([await works(first), await works(second), await works(theirs)]).toEqual([
      false,
      true,
      true,
    ]);
    await endCalendarAddress(context, session);
    expect([await works(second), await works(theirs)]).toEqual([false, true]);
    expect(await calendarAddressOf(context, session)).toMatchObject({ madeOn: null });
  });

  it('needs a sign-in in the last 10 minutes, which ending it doesn’t', async () => {
    const { email } = await newAccount();
    const session = await signIn(email);
    const token = await made(session);
    await signedInAgo(session, 11);
    expect(await calendarAddressOf(context, session)).toMatchObject({ confirm: true });
    expect(await makeCalendarAddress(context, session)).toEqual({ ok: false, error: 'not-recent' });
    expect(await works(token)).toBe(true);
    await endCalendarAddress(context, session);
    expect(await works(token)).toBe(false);
  });

  it('waits during the 7 days after a recovery with a code (ADR-0030 §2)', async () => {
    const { id, email } = await newAccount();
    const session = await signIn(email);
    const set = (days: number) => {
      const until = context.clock.now().add({ hours: days * 24 });
      const waitsUntil = new Date(until.epochMilliseconds);
      return context.db
        .update(accounts)
        .set({ recoveredAt: new Date(0), waitsUntil })
        .where(eq(accounts.id, id));
    };
    await set(1);
    expect(await makeCalendarAddress(context, session)).toEqual({
      ok: false,
      error: 'recovery-wait',
    });
    await set(-1);
    expect(await makeCalendarAddress(context, session)).toMatchObject({ ok: true });
  });

  it('is for an adult, never for a child (§3)', async () => {
    const { id, email } = await newAccount();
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
    expect(await works(await made(await signIn(email)))).toBe(true);
    const child = await addTestChild(context.db, created.householdId);
    const session = {
      ...{ id: crypto.randomUUID(), accountId: child, name: 'Robin', culture: 'en-BE' },
      ...{ managed: true, approved: true, keepsTasks: false },
    };
    expect(await calendarAddressOf(context, session)).toBeNull();
    expect(await makeCalendarAddress(context, session)).toEqual({
      ok: false,
      error: 'not-allowed',
    });
  });

  it('stops after 3 in an hour, keeping the last one (SEC-9)', async () => {
    const { id, email } = await newAccount();
    const session = await signIn(email);
    await made(session);
    await made(session);
    const last = await made(session);
    expect(await makeCalendarAddress(context, session)).toEqual({ ok: false, error: 'later' });
    expect(await works(last)).toBe(true);
    expect(await emailsOf(id)).toHaveLength(3);
    await context.db.delete(rateLimits);
  });
});

describe('an address being made as the other devices are signed out (TEST-10)', () => {
  it('isn’t there afterwards, when the sign-out came first', async () => {
    const { id, email } = await newAccount();
    const [here, elsewhere] = [await signIn(email), await signIn(email)];
    let making: ReturnType<typeof makeCalendarAddress> | undefined;
    await context.db.transaction(async (tx) => {
      await holdAccount(tx, id);
      making = makeCalendarAddress(context, elsewhere);
      await expect.poll(() => lockWaits(context.db)).toBeGreaterThan(0);
      await endOtherSessions(tx, here);
    });
    expect(await making).toEqual({ ok: false, error: 'not-recent' });
    expect(await calendarAddressOf(context, here)).toMatchObject({ madeOn: null });
    expect(await emailsOf(id)).toEqual([]);
  });

  it('ends with it, when it came first', async () => {
    const { email } = await newAccount();
    const [here, elsewhere] = [await signIn(email), await signIn(email)];
    const token = await made(elsewhere);
    await signOutOtherDevices(context, here);
    expect(await works(token)).toBe(false);
  });
});
