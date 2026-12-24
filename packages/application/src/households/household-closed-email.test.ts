import { accounts, members, passkeys, suspensions, type Database, type Jobs } from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountDeletionOf, deleteAccount } from '../accounts/delete-account';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { agreeToDeletion } from './delete-household';
import { householdClosedEmail } from './household-closed-email';
import { leaveHousehold } from './leave';
import { closePausedHousehold } from './paused-households';
import { restoreHousehold } from './restore-household';
import { stepDown } from './step-down';
import { suspendInHouseholds } from './suspension';

// Telling members that their household closed (ADR-0035), on a real database and queue (TEST-11).

let db: Database;
let close: () => Promise<void>;
let queue: Awaited<ReturnType<typeof startTestQueue>>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
  queue = await startTestQueue(db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await close();
});

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.account) throw new Error('No account.');
  return row.account;
};

/**
 * Robin, its head, Alex, an adult, and Noor, a child, each with an account whose address is
 * confirmed, and Kim, a child without one. With `twoHeads`, Alex is a head too.
 */
async function household({ twoHeads = false } = {}) {
  const h = await plannedHousehold(db);
  const email = `noor-${crypto.randomUUID()}@example.org`;
  const [noor] = await db
    .insert(accounts)
    .values({ name: 'noor', email, culture: 'nl-BE' })
    .returning({ id: accounts.id });
  if (!noor) throw new Error('No account.');
  const { householdId } = h;
  await h.inIt(async (tx) => {
    await tx.insert(members).values([
      { householdId, name: 'Noor', role: 'child', birthDate: '2013-03-02', accountId: noor.id },
      { householdId, name: 'Kim', role: 'child', birthDate: '2018-06-11' },
    ]);
    if (twoHeads) await tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex));
  });
  const [robin, alex] = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
  await db
    .update(accounts)
    .set({ emailVerified: true })
    .where(inArray(accounts.id, [robin, alex, noor.id]));
  await db.insert(passkeys).values({
    userId: alex,
    publicKey: 'a-key',
    credentialID: crypto.randomUUID(),
    counter: 0,
    deviceType: 'singleDevice',
    backedUp: false,
  });
  const adult = twoHeads
    ? { ...h.adult.member, role: 'head' as const, twoFactor: true }
    : h.adult.member;
  return {
    h,
    accounts: { robin, alex, noor: noor.id },
    robin: { ...h.head, queue, recentSignIn: true },
    alex: { ...h.adult, queue, member: adult, recentSignIn: true },
  };
}
type Household = Awaited<ReturnType<typeof household>>;

/** The jobs that tell the members of `h`, whatever became of them, in the order they closed it. */
const jobsOf = async (h: PlannedHousehold) =>
  (await queue.findJobs<Jobs['household-closed-email']>('household-closed-email'))
    .filter(({ data }) => data.household === h.householdId)
    .sort((a, b) => a.data.closedAt.localeCompare(b.data.closedAt));

/** What the e-mails of `jobs` say, if they are made now: to whom, by name, in order. */
const said = async (
  { h, accounts: all }: Household,
  jobs: { data: Jobs['household-closed-email'] }[],
) => {
  const emails = await Promise.all(
    jobs.map(({ data }) => householdClosedEmail({ db, clock: h.clock }, data)),
  );
  const names = new Map<string, string>();
  for (const [name, id] of Object.entries(all)) {
    const [row] = await db
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, id));
    if (row) names.set(row.email, name);
  }
  return emails
    .flatMap((email) => (email ? [{ ...email, to: names.get(email.to) ?? 'someone else' }] : []))
    .sort((a, b) => a.to.localeCompare(b.to));
};

/** Who is told of `its` closing a day later. */
const toldOf = async (its: Household) => {
  its.h.clock.advance({ hours: 24 });
  return (await said(its, await jobsOf(its.h))).map(({ to }) => to);
};

const suspend = ({ h }: Household, accountId: string) =>
  db.transaction(async (tx) => {
    const suspendedAt = new Date(h.clock.now().epochMilliseconds);
    await tx
      .insert(suspensions)
      .values({ accountId, reason: 'taken-over', caseNumber: '1', suspendedAt });
    await suspendInHouseholds(tx, h.clock, accountId);
  });

const closed = { ok: true, closed: true };

/** Robin, its only head, deletes it. */
const deleteIt = async ({ robin }: Household) => {
  expect(await agreeToDeletion(robin, { step: 'start-closes' })).toEqual(closed);
};

/** Robin agrees to delete it, and it goes on until Alex, the other head, does something. */
const halfDeleted = async () => {
  const its = await household({ twoHeads: true });
  expect(await agreeToDeletion(its.robin, { step: 'start' })).toEqual({ ok: true, closed: false });
  expect(await jobsOf(its.h)).toEqual([]);
  return its;
};

describe('a household that closes tells its members (ADR-0035)', () => {
  it('a day later, each by a job of their own, but not whoever closed it', async () => {
    const its = await household();
    await deleteIt(its);
    const jobs = await jobsOf(its.h);
    const rows = await its.h.inIt((tx) =>
      tx.select({ id: members.id, name: members.name }).from(members),
    );
    const name = (id: string) => rows.find((row) => row.id === id)?.name;
    expect(jobs.map(({ data }) => name(data.member)).sort()).toEqual(['Alex', 'Kim', 'Noor']);
    for (const { startAfter } of jobs) expect(startAfter).toEqual(new Date('2026-10-09T08:00:00Z'));
    expect(await toldOf(its)).toEqual(['alex', 'noor']);
  });

  it('when the last head agrees to delete it, that head aside', async () => {
    const its = await halfDeleted();
    expect(await agreeToDeletion(its.alex, { step: 'confirm-closes' })).toEqual(closed);
    expect(await toldOf(its)).toEqual(['noor', 'robin']);
  });

  it('when someone leaves it', async () => {
    const its = await halfDeleted();
    const leaving = { shownAs: 'former member', expected: 'agreed' };
    expect(await leaveHousehold(its.alex, leaving)).toEqual(closed);
    expect(await toldOf(its)).toEqual(['noor', 'robin']);
  });

  it('when the last adult with an account leaves it', async () => {
    const its = await household();
    expect(await leaveHousehold(its.alex, { shownAs: 'former member' })).toEqual({ ok: true });
    expect(await jobsOf(its.h)).toEqual([]);
    const leaving = { shownAs: 'former member', expected: 'closes' };
    expect(await leaveHousehold(its.robin, leaving)).toEqual(closed);
    expect(await toldOf(its)).toEqual(['noor']);
  });

  it('when a head steps down, though they stay a member', async () => {
    const its = await halfDeleted();
    expect(await stepDown(its.alex, { expected: 'closes' })).toMatchObject(closed);
    expect(await toldOf(its)).toEqual(['noor', 'robin']);
  });

  it('when someone deletes their account', async () => {
    const its = await halfDeleted();
    const context = {
      ...{ db, clock: its.h.clock, queue },
      account: its.accounts.alex,
      recentSignIn: true,
      holdAccount: () => Promise.resolve('held' as const),
    };
    const page = await accountDeletionOf(context);
    const expected = page.ok ? page.expected : '';
    expect(await deleteAccount(context, { shownAs: 'former member', expected })).toEqual({
      ok: true,
    });
    expect(await toldOf(its)).toEqual(['noor', 'robin']);
  });

  it('once: not again as others leave it closed', async () => {
    const its = await halfDeleted();
    await agreeToDeletion(its.alex, { step: 'confirm-closes' });
    its.h.clock.advance({ hours: 1 });
    expect(await leaveHousehold(its.robin, { shownAs: 'former member' })).toMatchObject({
      ok: true,
    });
    expect(await jobsOf(its.h)).toHaveLength(3);
    // Robin, who left by then, isn't told either.
    expect(await toldOf(its)).toEqual(['noor']);
  });

  it('but not of a paused one the operator closes', async () => {
    const its = await household();
    await suspend(its, its.accounts.alex);
    await suspend(its, its.accounts.robin);
    const paused = { household: its.h.householdId };
    expect(
      await closePausedHousehold({ db, clock: its.h.clock }, paused, { preview: false }),
    ).toMatchObject({ ok: true, closed: false });
    expect(await jobsOf(its.h)).toEqual([]);
  });
});

describe('what the e-mail says (ADR-0035)', () => {
  it('the household and the day it is deleted in its own time zone, and whether a head can restore it', async () => {
    const its = await household();
    // 00:30 on 9 October in Brussels, still the 8th in UTC.
    its.h.clock.advance({ hours: 14, minutes: 30 });
    await deleteIt(its);
    its.h.clock.advance({ hours: 24 });
    const [alex, noor] = await said(its, await jobsOf(its.h));
    const says = { household: 'Ash Lane', deletionDay: '2026-10-23', restorable: true };
    expect(alex).toEqual({ to: 'alex', culture: 'en-BE', ...says });
    expect(noor).toEqual({ to: 'noor', culture: 'nl-BE', ...says });
  });

  it('that nobody can restore it, if no head agreed to delete it', async () => {
    const its = await household();
    await leaveHousehold(its.alex, { shownAs: 'former member' });
    await leaveHousehold(its.robin, { shownAs: 'former member', expected: 'closes' });
    expect(await said(its, await jobsOf(its.h))).toMatchObject([{ to: 'noor', restorable: false }]);
  });

  it('nor while every head who could is suspended', async () => {
    const its = await household();
    await deleteIt(its);
    await suspend(its, its.accounts.robin);
    expect(await said(its, await jobsOf(its.h))).toMatchObject([
      { to: 'alex', restorable: false },
      { to: 'noor', restorable: false },
    ]);
  });
});

describe('who counts is looked at as it is sent (ADR-0035)', () => {
  it('leaves out a suspended account and an address that wasn’t confirmed', async () => {
    const its = await household();
    await deleteIt(its);
    await suspend(its, its.accounts.alex);
    expect(await toldOf(its)).toEqual(['noor']);
    await db
      .update(accounts)
      .set({ emailVerified: false })
      .where(eq(accounts.id, its.accounts.noor));
    expect(await toldOf(its)).toEqual([]);
  });

  it('sends nothing for a household restored by then, and starts again as it closes again', async () => {
    const its = await household();
    await deleteIt(its);
    const restoring = { db, clock: its.h.clock, account: its.accounts.robin };
    its.h.clock.advance({ hours: 1 });
    expect(await restoreHousehold(restoring, its.h.householdId)).toEqual({ ok: true });
    const jobs = await jobsOf(its.h);
    expect(await said(its, jobs)).toEqual([]);
    its.h.clock.advance({ hours: 1 });
    await deleteIt(its);
    const all = await jobsOf(its.h);
    expect(all).toHaveLength(6);
    // The first three are of the time before, and say nothing any more.
    expect(await said(its, all.slice(0, 3))).toEqual([]);
    for (const { startAfter } of all.slice(3)) {
      expect(startAfter).toEqual(new Date('2026-10-09T10:00:00Z'));
    }
    expect(await toldOf(its)).toEqual(['alex', 'noor']);
  });

  it('sends nothing for a household that is gone', async () => {
    const [household, member] = [crypto.randomUUID(), crypto.randomUUID()];
    const job = { household, member, closedAt: '2026-10-08T08:00:00.000Z' };
    const clock = { now: () => Temporal.Instant.from('2026-10-09T08:00:00Z') };
    expect(await householdClosedEmail({ db, clock }, job)).toBeNull();
  });
});
