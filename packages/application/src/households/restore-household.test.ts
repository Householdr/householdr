import {
  accounts,
  activityLog,
  assignments,
  awayPeriods,
  households,
  invitations,
  ledgerEntries,
  members,
  notifications,
  occurrences,
  passkeys,
  suspensions,
  tasks,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { asc, eq, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { lockWaits, recordingLogger } from '../testing';
import { deleteClosedHouseholds } from './closed-households';
import { agreeToDeletion } from './delete-household';
import { leaveHousehold } from './leave';
import { membership } from './membership';
import { closePausedHousehold } from './paused-households';
import { closedHouseholdOf, closedHouseholdsOf, restoreHousehold } from './restore-household';
import { stepDown } from './step-down';
import { resumeInHouseholds, suspendInHouseholds } from './suspension';

// Restoring a closed household, and its 14 days standing still while everyone who can restore it is
// suspended (ADR-0012 §6, clarifications), on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// The clock reads Thursday 8 October 2026, 10:00 in Brussels; weeks start on Mondays.
const thisWeek = '2026-10-05';

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.account) throw new Error('No account.');
  return row.account;
};

/** Robin and Alex, both heads with a passkey, with what each acts with, now and once closed. */
async function twoHeads(options: Parameters<typeof plannedHousehold>[1] = {}) {
  const h = await plannedHousehold(db, options);
  const [robin, alex] = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
  await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
  await db.insert(passkeys).values({
    userId: alex,
    publicKey: 'a-key',
    credentialID: `credential-${crypto.randomUUID()}`,
    counter: 0,
    deviceType: 'singleDevice',
    backedUp: false,
  });
  const member = { ...h.adult.member, role: 'head' as const, twoFactor: true };
  return {
    h,
    heads: [
      { ...h.head, recentSignIn: true },
      { ...h.adult, member, recentSignIn: true },
    ] as const,
    robin: { db, clock: h.clock, account: robin },
    alex: { db, clock: h.clock, account: alex },
  };
}

type Two = Awaited<ReturnType<typeof twoHeads>>;

const alexAs = ({ heads: [, alex] }: Two) => alex;

/** Robin starts it and Alex confirms, which closes it. */
const closeBoth = async ({ heads: [robin, alex] }: Two) => {
  expect(await agreeToDeletion(robin, { step: 'start' })).toEqual({ ok: true, closed: false });
  expect(await agreeToDeletion(alex, { step: 'confirm-closes' })).toEqual({
    ok: true,
    closed: true,
  });
};

const suspend = async (h: PlannedHousehold, accountId: string) => {
  await db.transaction(async (tx) => {
    const suspendedAt = new Date(h.clock.now().epochMilliseconds);
    await tx
      .insert(suspensions)
      .values({ accountId, reason: 'taken-over', caseNumber: '1', suspendedAt });
    await suspendInHouseholds(tx, h.clock, accountId);
  });
};

const lift = (h: PlannedHousehold, accountId: string) =>
  db.transaction((tx) =>
    resumeInHouseholds(tx, h.clock, accountId, async () => {
      await tx
        .update(suspensions)
        .set({ endedAt: new Date(h.clock.now().epochMilliseconds) })
        .where(eq(suspensions.accountId, accountId));
    }),
  );

/** Someone gets back into the account with a recovery code now (ADR-0030 §2). */
const recovers = async (h: PlannedHousehold, account: string) => {
  const now = h.clock.now();
  const recoveredAt = new Date(now.epochMilliseconds);
  const waitsUntil = new Date(now.add({ hours: 7 * 24 }).epochMilliseconds);
  await db.update(accounts).set({ recoveredAt, waitsUntil }).where(eq(accounts.id, account));
};

const nightly = async ({ h }: Two) => {
  await deleteClosedHouseholds({ db, clock: h.clock, logger: recordingLogger() });
};

const exists = async ({ h }: Two) =>
  (await h.inIt((tx) => tx.select({ id: households.id }).from(households))).length > 0;

const logged = (h: PlannedHousehold) =>
  h.inIt(async (tx) => {
    const rows = await tx
      .select({ action: activityLog.action, actor: activityLog.actorId })
      .from(activityLog)
      .where(eq(activityLog.action, 'deletion.restored'));
    return rows.map(({ actor }) => actor);
  });

const notFound = { ok: false, error: 'not-found' };

describe('restoreHousehold (ADR-0012 §6, clarifications)', () => {
  it('opens it again as it was, tells the other heads, and takes back every agreement', async () => {
    const two = await twoHeads();
    const { h, robin, alex } = two;
    await closeBoth(two);
    h.clock.advance({ hours: 24 });
    const shown = { id: h.householdId, name: 'Ash Lane' };
    // Closed on 8 October, so its 14 days end on the 22nd.
    const deletedOn = Temporal.PlainDate.from('2026-10-22');
    expect(await closedHouseholdsOf(alex)).toEqual([{ ...shown, deletedOn }]);
    const page = await closedHouseholdOf(alex, h.householdId);
    expect(page).toEqual({ ...shown, deletedOn, mayRestore: true });
    expect(await restoreHousehold(alex, h.householdId)).toEqual({ ok: true });
    expect(await membership(robin, robin.account, h.householdId)).toMatchObject({ role: 'head' });
    expect(await closedHouseholdsOf(alex)).toEqual([]);
    // Restoring it again changes nothing (CODE-19).
    expect(await restoreHousehold(robin, h.householdId)).toEqual({ ok: true });
    expect(await logged(h)).toEqual([h.alex]);
    const told = await h.inIt((tx) =>
      tx
        .select({ member: notifications.memberId, push: notifications.pushAfter })
        .from(notifications)
        .where(eq(notifications.kind, 'deletion.restored')),
    );
    expect(told).toEqual([{ member: h.robin, push: new Date('2026-10-09T08:00:00Z') }]);
    const agreed = await h.inIt((tx) => tx.select({ yes: members.agreedToDelete }).from(members));
    expect(agreed.some(({ yes }) => yes)).toBe(false);
    // Nothing is deleted once its days would have been over.
    h.clock.advance({ hours: 20 * 24 });
    await nightly(two);
    expect(await exists(two)).toBe(true);
  });

  it('counts the days it was closed as away, with what passed meanwhile nobody’s', async () => {
    const two = await twoHeads({ started: thisWeek, startedNow: true });
    const { h, robin } = two;
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    // Each on its own day, from 18:00 to 20:00.
    await h.inIt((tx) =>
      tx.update(tasks).set({
        timing: 'fixed',
        ...{ windowFromDay: 0, windowFromTime: '18:00' },
        ...{ windowToDay: 0, windowToTime: '20:00' },
      }),
    );
    await draftPlan(h.head, { week: thisWeek });
    const version = (await h.plan(thisWeek))?.version;
    await publishPlan(h.head, { week: thisWeek, version });
    await closeBoth(two);
    // Saturday, 10:00: Thursday's and Friday's have passed.
    h.clock.advance({ hours: 48 });
    expect(await restoreHousehold(robin, h.householdId)).toEqual({ ok: true });
    const away = await h.inIt((tx) =>
      tx.select({ from: awayPeriods.firstDay, to: awayPeriods.lastDay }).from(awayPeriods),
    );
    expect(away).toEqual([{ from: '2026-10-08', to: '2026-10-09' }]);
    const rows = (await h.plan(thisWeek))?.rows ?? [];
    expect(rows.map(({ date, member }) => [date, member !== null])).toEqual([
      ['2026-10-08', false],
      ['2026-10-09', false],
      ['2026-10-10', true],
      ['2026-10-11', true],
    ]);
  });

  it('goes on where it was when restored the same day, its draft included', async () => {
    const two = await twoHeads({ started: thisWeek, startedNow: true });
    const { h, robin } = two;
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    await draftPlan(h.head, { week: thisWeek });
    const before = await h.plan(thisWeek);
    expect(before?.rows.length).toBeGreaterThan(0);
    await closeBoth(two);
    h.clock.advance({ hours: 1 });
    expect(await restoreHousehold(robin, h.householdId)).toEqual({ ok: true });
    expect(await h.plan(thisWeek)).toEqual(before);
    expect(await h.inIt((tx) => tx.select().from(awayPeriods))).toEqual([]);
  });

  it('owes nothing for what closed as missed meanwhile, and drops the drafts of weeks begun', async () => {
    const two = await twoHeads({ started: thisWeek, startedNow: true });
    const { h, heads, alex } = two;
    // Open until Sunday, and lapsing then.
    await h.oneOff('Fix the shelf', 30, '2026-10-08', { onMiss: 'lapse' });
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    await draftPlan(h.head, { week: thisWeek });
    await publishPlan(h.head, { week: thisWeek, version: (await h.plan(thisWeek))?.version });
    await draftPlan(h.head, { week: '2026-10-12' });
    await closeBoth(two);
    // On Tuesday of the next week, Robin deletes their account, which drafts that week again.
    h.clock.advance({ hours: 5 * 24 });
    const [robin] = heads;
    await leaveHousehold(robin, { shownAs: 'former member', expected: '' });
    const shelf = async () => (await h.plan(thisWeek))?.rows;
    expect(await shelf()).toMatchObject([{ status: 'missed' }]);
    h.clock.advance({ hours: 24 });
    expect(await restoreHousehold(alex, h.householdId)).toEqual({ ok: true });
    expect(await shelf()).toMatchObject([{ status: 'open', member: null }]);
    expect(await h.plan('2026-10-12')).toBeUndefined();
    // Nobody's balance changes for the week it closed in, and planning goes on with the next one.
    await settlePlanWeek(h.scheduler, { week: thisWeek });
    const changes = await h.inIt((tx) => tx.select().from(ledgerEntries));
    expect(changes.filter(({ change }) => change !== 0)).toEqual([]);
    expect(await draftPlan(alexAs(two), { week: '2026-10-19' })).toMatchObject({ planned: true });
  });

  it('drops the drafts of weeks over, and keeps what was done ahead for one', async () => {
    const two = await twoHeads({ started: thisWeek, startedNow: true });
    const { h, robin } = two;
    await h.oneOff('Fix the shelf', 30, '2026-10-08', { onMiss: 'lapse' });
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    await draftPlan(h.head, { week: thisWeek });
    await publishPlan(h.head, { week: thisWeek, version: (await h.plan(thisWeek))?.version });
    await draftPlan(h.head, { week: '2026-10-12' });
    // Done after the next week's draft marked it to close.
    await h.inIt((tx) =>
      tx.update(occurrences).set({ status: 'done' }).where(isNotNull(occurrences.closedByPlan)),
    );
    await closeBoth(two);
    h.clock.advance({ hours: 13 * 24 });
    expect(await restoreHousehold(robin, h.householdId)).toEqual({ ok: true });
    expect(await h.plan('2026-10-12')).toBeUndefined();
    expect((await h.plan(thisWeek))?.rows).toMatchObject([{ status: 'done' }]);
  });

  it('has nobody in its drafts who left while it was closed', async () => {
    const two = await twoHeads();
    const { h, heads, alex } = two;
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    expect((await draftPlan(h.head, { week: '2026-10-12' })).ok).toBe(true);
    await closeBoth(two);
    h.clock.advance({ hours: 1 });
    const [robin] = heads;
    // As deleting the account does, in every household.
    expect(await leaveHousehold(robin, { shownAs: 'former member', expected: '' })).toEqual({
      ok: true,
    });
    expect(await restoreHousehold(alex, h.householdId)).toEqual({ ok: true });
    const planned = await h.inIt((tx) =>
      tx.selectDistinct({ member: assignments.memberId }).from(assignments),
    );
    expect(planned).toEqual([{ member: h.alex }]);
  });

  it('is for the heads who agreed only, not whoever left or stepped down as it closed', async () => {
    const stepped = await twoHeads();
    const [robin, alex] = stepped.heads;
    await agreeToDeletion(robin, { step: 'start' });
    expect(await stepDown(alex, { expected: 'closes' })).toMatchObject({ closed: true });
    const left = await twoHeads();
    await agreeToDeletion(left.heads[0], { step: 'start' });
    await leaveHousehold(left.heads[1], { shownAs: 'name', expected: 'agreed' });
    for (const { h, alex: account, robin: other } of [stepped, left]) {
      expect(await closedHouseholdsOf(account)).toEqual([]);
      expect(await closedHouseholdOf(account, h.householdId)).toBeNull();
      expect(await restoreHousehold(account, h.householdId)).toEqual(notFound);
      expect(await restoreHousehold(other, h.householdId)).toEqual({ ok: true });
    }
  });

  it('is not found for another household’s head, in one that isn’t there, or that closed for good', async () => {
    const two = await twoHeads();
    await closeBoth(two);
    const other = await twoHeads();
    expect(await restoreHousehold(other.robin, two.h.householdId)).toEqual(notFound);
    expect(await closedHouseholdOf(other.robin, two.h.householdId)).toBeNull();
    for (const id of [crypto.randomUUID(), 'x', undefined]) {
      expect(await restoreHousehold(two.robin, id)).toEqual(notFound);
      expect(await closedHouseholdOf(two.robin, id)).toBeNull();
    }
    // The last adult with an account left: nobody can restore it.
    const h = await plannedHousehold(db);
    const alex = { db, clock: h.clock, account: await accountOf(h, h.alex) };
    await leaveHousehold(h.head, { shownAs: 'name', expected: h.alex });
    const member = { ...h.adult.member, role: 'head' as const };
    await leaveHousehold({ ...h.adult, member }, { shownAs: 'name', expected: 'closes' });
    expect(await restoreHousehold(alex, h.householdId)).toEqual(notFound);
  });

  it('waits for two factors, and for 7 days after a recovery with a code (ADR-0030 §2)', async () => {
    const two = await twoHeads();
    const { h, robin, alex } = two;
    await closeBoth(two);
    await db.delete(passkeys).where(eq(passkeys.userId, robin.account));
    await recovers(h, alex.account);
    for (const head of [robin, alex]) {
      const refused = { ok: false, error: 'not-allowed' };
      expect(await restoreHousehold(head, h.householdId)).toEqual(refused);
      expect(await closedHouseholdOf(head, h.householdId)).toMatchObject({ mayRestore: false });
    }
    h.clock.advance({ hours: 7 * 24 });
    expect(await restoreHousehold(alex, h.householdId)).toEqual({ ok: true });
  });

  it('either restores it or finds it deleted, when its days end at that moment (TEST-10)', async () => {
    const two = await twoHeads();
    const { h, robin } = two;
    await closeBoth(two);
    h.clock.advance({ hours: 14 * 24, seconds: 1 });
    const [, result] = await Promise.all([nightly(two), restoreHousehold(robin, h.householdId)]);
    expect(await exists(two)).toBe(result.ok);
  });

  it('is not found once it is deleted at that moment (TEST-10)', async () => {
    const two = await twoHeads();
    const { h, robin } = two;
    await closeBoth(two);
    let restoring!: ReturnType<typeof restoreHousehold>;
    await h.inIt(async (tx) => {
      await tx.delete(households);
      restoring = restoreHousehold(robin, h.householdId);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    expect(await restoring).toEqual(notFound);
  });

  it('is still possible when a head is suspended as the household closes (TEST-10)', async () => {
    const two = await twoHeads();
    const { h, robin, alex } = two;
    let suspending!: Promise<void>;
    await h.inIt(async (tx) => {
      await tx.update(households).set({ closedAt: new Date(h.clock.now().epochMilliseconds) });
      await tx.update(members).set({ agreedToDelete: true });
      suspending = suspend(h, robin.account);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    await suspending;
    expect(await restoreHousehold(alex, h.householdId)).toEqual({ ok: true });
  });

  it('passes the role on from a head who is suspended as another restores it (TEST-10)', async () => {
    const two = await twoHeads();
    const { h, robin } = two;
    await closeBoth(two);
    let suspending!: Promise<void>;
    // As restoring it leaves it, with the suspension waiting for that.
    await h.inIt(async (tx) => {
      await tx.update(households).set({ closedAt: null });
      await tx.update(members).set({ agreedToDelete: false });
      suspending = suspend(h, robin.account);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    await suspending;
    const heads = await h.inIt((tx) =>
      tx.select({ id: members.id }).from(members).where(eq(members.role, 'head')),
    );
    expect(heads).toEqual([{ id: h.alex }]);
  });

  it('no longer matters to a suspension once the household is deleted at that moment (TEST-10)', async () => {
    const two = await twoHeads();
    const { h, robin } = two;
    await closeBoth(two);
    let suspending!: Promise<void>;
    await h.inIt(async (tx) => {
      await tx.delete(households);
      suspending = suspend(h, robin.account);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    await suspending;
    expect(await exists(two)).toBe(false);
  });

  it('is refused to a head who is suspended at that moment (TEST-10)', async () => {
    const two = await twoHeads();
    const { h, robin } = two;
    await closeBoth(two);
    let restoring!: ReturnType<typeof restoreHousehold>;
    await db.transaction(async (tx) => {
      const suspendedAt = new Date(h.clock.now().epochMilliseconds);
      await tx
        .insert(suspensions)
        .values({ accountId: robin.account, reason: 'misuse', caseNumber: '1', suspendedAt });
      await suspendInHouseholds(tx, h.clock, robin.account);
      restoring = restoreHousehold(robin, h.householdId);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    expect(await restoring).toEqual({ ok: false, error: 'not-allowed' });
    expect(await logged(h)).toEqual([]);
  });

  it('is done once when two heads do it at the same moment (TEST-10)', async () => {
    const two = await twoHeads();
    const { h, robin, alex } = two;
    await closeBoth(two);
    const both = [robin, alex].map((head) => restoreHousehold(head, h.householdId));
    expect(await Promise.all(both)).toEqual([{ ok: true }, { ok: true }]);
    expect(await logged(h)).toHaveLength(1);
  });
});

describe('the 14 days of a closed household whose heads are suspended (ADR-0012 §6, clarifications)', () => {
  const standing = async ({ h }: Two) => {
    const [row] = await h.inIt((tx) =>
      tx
        .select({ since: households.deletionStoppedAt, stoodStill: households.deletionStoodStill })
        .from(households),
    );
    return row;
  };

  it('stand still until one of them can act as head again, however long', async () => {
    const two = await twoHeads();
    const { h, robin, alex } = two;
    await closeBoth(two);
    // One can still restore it.
    h.clock.advance({ hours: 24 });
    await suspend(h, robin.account);
    await nightly(two);
    expect(await standing(two)).toEqual({ since: null, stoodStill: 0 });
    // From ten days in, nobody can.
    h.clock.advance({ hours: 9 * 24 });
    await suspend(h, alex.account);
    h.clock.advance({ hours: 60 * 24 });
    await nightly(two);
    await nightly(two);
    expect(await standing(two)).toEqual({ since: new Date('2026-10-18T08:00:00Z'), stoodStill: 0 });
    // Lifted, but Alex has to recover the account first: head powers wait 7 days (ADR-0030 §2).
    await lift(h, alex.account);
    await recovers(h, alex.account);
    h.clock.advance({ hours: 6 * 24 });
    await nightly(two);
    expect(await standing(two)).toMatchObject({ stoodStill: 0 });
    h.clock.advance({ hours: 24 });
    // The 4 days left count from now, 24 December.
    expect(await closedHouseholdOf(alex, h.householdId)).toMatchObject({
      deletedOn: Temporal.PlainDate.from('2026-12-28'),
      mayRestore: true,
    });
    await nightly(two);
    expect(await standing(two)).toEqual({ since: null, stoodStill: 67 * 24 * 3600 });
    h.clock.advance({ hours: 4 * 24 });
    await nightly(two);
    expect(await exists(two)).toBe(true);
    h.clock.advance({ seconds: 1 });
    await nightly(two);
    expect(await exists(two)).toBe(false);
  });

  it('stand still from when the last head who could restore it left', async () => {
    const two = await twoHeads({ started: thisWeek, startedNow: true });
    const { h, heads, robin } = two;
    // Alex had tasks, so the profile stays.
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    await draftPlan(h.head, { week: thisWeek });
    await publishPlan(h.head, { week: thisWeek, version: (await h.plan(thisWeek))?.version });
    await closeBoth(two);
    await suspend(h, robin.account);
    h.clock.advance({ hours: 5 * 24 });
    await leaveHousehold(heads[1], { shownAs: 'former member', expected: '' });
    h.clock.advance({ hours: 3 * 24 });
    await nightly(two);
    expect(await standing(two)).toEqual({ since: new Date('2026-10-13T08:00:00Z'), stoodStill: 0 });
  });

  it('run on without a head who can restore it, such as once their account is deleted', async () => {
    const two = await twoHeads();
    const { h, heads, robin, alex } = two;
    await closeBoth(two);
    await suspend(h, robin.account);
    await suspend(h, alex.account);
    await nightly(two);
    expect(await standing(two)).toMatchObject({ since: new Date('2026-10-08T08:00:00Z') });
    for (const head of heads) {
      await leaveHousehold(head, { shownAs: 'former member', expected: '' });
    }
    h.clock.advance({ hours: 20 * 24 });
    await nightly(two);
    expect(await exists(two)).toBe(true);
    h.clock.advance({ hours: 14 * 24, seconds: 1 });
    await nightly(two);
    expect(await exists(two)).toBe(false);
  });

  it('end 14 days after the operator closes it, which nobody can undo (ADR-0030 §4)', async () => {
    const two = await twoHeads();
    const { h, robin, alex } = two;
    const input = { household: h.householdId };
    const context = { db, clock: h.clock };
    await closeBoth(two);
    const notPaused = { ok: false, error: 'not-paused' };
    expect(await closePausedHousehold(context, input, { preview: false })).toEqual(notPaused);
    await suspend(h, robin.account);
    await suspend(h, alex.account);
    h.clock.advance({ hours: 200 * 24 });
    const at = Temporal.Instant.from('2026-10-08T08:00:00Z');
    const since = { ok: true, since: at, closed: true };
    expect(await closePausedHousehold(context, input, { preview: true })).toEqual(since);
    expect(await closedHouseholdsOf(robin)).toHaveLength(1);
    expect(await closePausedHousehold(context, input, { preview: false })).toEqual(since);
    expect(await closedHouseholdsOf(robin)).toEqual([]);
    h.clock.advance({ hours: 14 * 24 });
    await nightly(two);
    expect(await exists(two)).toBe(true);
    h.clock.advance({ seconds: 1 });
    await nightly(two);
    expect(await exists(two)).toBe(false);
  });

  it('have no open invitations once one of its heads is suspended (ADR-0018 §8)', async () => {
    const two = await twoHeads();
    const { h, robin, alex } = two;
    await h.inIt(async (tx) => {
      const [kim] = await tx
        .insert(members)
        .values({ householdId: h.householdId, name: 'Kim', role: 'adult' })
        .returning({ id: members.id });
      if (!kim) throw new Error('No member.');
      await tx.insert(invitations).values({
        ...{ memberId: kim.id, householdId: h.householdId, tokenHash: `hash-${kim.id}` },
        expiresAt: new Date('2026-10-15T08:00:00Z'),
      });
    });
    await closeBoth(two);
    expect(await h.inIt((tx) => tx.select().from(invitations))).toHaveLength(1);
    await suspend(h, robin.account);
    expect(await restoreHousehold(alex, h.householdId)).toEqual({ ok: true });
    expect(await h.inIt((tx) => tx.select().from(invitations))).toEqual([]);
  });

  it('leave a suspended head without the role once another restored it (ADR-0018 §8)', async () => {
    const two = await twoHeads();
    const { h, robin, alex } = two;
    await closeBoth(two);
    await suspend(h, robin.account);
    expect(await restoreHousehold(alex, h.householdId)).toEqual({ ok: true });
    const rows = await h.inIt((tx) =>
      tx
        .select({ name: members.name, role: members.role })
        .from(members)
        .orderBy(asc(members.name)),
    );
    expect(rows).toEqual([
      { name: 'Alex', role: 'head' },
      { name: 'Robin', role: 'adult' },
    ]);
  });
});
