import {
  accounts,
  activityLog,
  assignments,
  awayPeriods,
  householdPaused,
  households,
  invitations,
  ledgerEntries,
  members,
  profileGuardians,
  startedHouseholds,
  suspensions,
  tasks,
  type Database,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { asc, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { managedTestAccount } from '../testing';
import { addAdult } from './add-adult';
import { acceptInvitation, invite as inviteAdult } from './invitations';
import { leaveHousehold, leaveOptions } from './leave';
import { viewHousehold } from './membership';
import { stepDownOptions } from './step-down';
import { answerHeadRole } from './succession';
import { resumeInHouseholds, suspendInHouseholds } from './suspension';

// What a suspension does in a household (ADR-0018 §8, clarifications), on a real database (TEST-11).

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

// The clock reads Thursday 8 October 2026, 10:00 in Brussels; weeks start on Mondays.
const thisWeek = '2026-10-05';

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.account) throw new Error('No account.');
  return row.account;
};

const suspend = async (h: PlannedHousehold, member: string) => {
  const accountId = await accountOf(h, member);
  return db.transaction(async (tx) => {
    const suspendedAt = new Date(h.clock.now().epochMilliseconds);
    await tx
      .insert(suspensions)
      .values({ accountId, reason: 'taken-over', caseNumber: '2026-1', suspendedAt });
    return suspendInHouseholds(tx, h.clock, accountId);
  });
};

const lift = async (h: PlannedHousehold, member: string) => {
  const accountId = await accountOf(h, member);
  await db.transaction((tx) =>
    resumeInHouseholds(tx, h.clock, accountId, async () => {
      await tx
        .update(suspensions)
        .set({ endedAt: new Date(h.clock.now().epochMilliseconds) })
        .where(eq(suspensions.accountId, accountId));
    }),
  );
};

const paused = (h: PlannedHousehold) => h.inIt((tx) => householdPaused(tx, h.householdId));

/** The role of each member with an account, by name. */
const roles = async (h: PlannedHousehold) =>
  Object.fromEntries(
    (
      await h.inIt((tx) =>
        tx
          .select({ name: members.name, role: members.role })
          .from(members)
          .where(isNull(members.leftAt)),
      )
    ).map(({ name, role }) => [name, role]),
  );

const log = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx
      .select({
        action: activityLog.action,
        actor: activityLog.actorId,
        subject: activityLog.subjectId,
      })
      .from(activityLog)
      .orderBy(activityLog.id),
  );

const invite = (h: PlannedHousehold) =>
  h.inIt(async (tx) => {
    const [kim] = await tx
      .insert(members)
      .values({ householdId: h.householdId, name: 'Kim', role: 'adult' })
      .returning({ id: members.id });
    if (!kim) throw new Error('No member.');
    await tx.insert(invitations).values({
      memberId: kim.id,
      householdId: h.householdId,
      tokenHash: `hash-${kim.id}`,
      expiresAt: new Date('2026-10-15T08:00:00Z'),
    });
  });

const openInvitations = (h: PlannedHousehold) => h.inIt((tx) => tx.select().from(invitations));

describe('a head whose account is suspended (ADR-0018 §2, §8)', () => {
  it('becomes an adult member, and the longest-standing adult head, by nobody’s doing', async () => {
    const h = await plannedHousehold(db);
    await invite(h);
    expect(await suspend(h, h.robin)).toEqual({
      effects: [{ household: h.householdId, newHead: h.alex, paused: false, onlyGuardianOf: [] }],
      onlyGuardianOf: [],
    });
    expect(await roles(h)).toEqual({ Robin: 'adult', Alex: 'head', Kim: 'adult' });
    expect(await log(h)).toEqual([{ action: 'member.succeeded', actor: null, subject: h.alex }]);
    expect(await openInvitations(h)).toEqual([]);
    expect(await paused(h)).toBe(false);
    // Lifting leaves the role where it is.
    await lift(h, h.robin);
    expect(await roles(h)).toEqual({ Robin: 'adult', Alex: 'head', Kim: 'adult' });
  });

  it('beside another head, only stops being one', async () => {
    const h = await plannedHousehold(db);
    await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
    expect(await suspend(h, h.robin)).toMatchObject({
      effects: [{ newHead: null, paused: false }],
    });
    expect(await roles(h)).toEqual({ Robin: 'adult', Alex: 'head' });
    expect(await log(h)).toEqual([]);
  });

  it('is told of as the only guardian of a child, without another one', async () => {
    const h = await plannedHousehold(db);
    const [robin, alex] = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
    const [alone] = await h.inIt(async (tx) => {
      const { householdId } = h;
      const children = await tx
        .insert(members)
        .values(
          ['Mia', 'Noah'].map((name) => ({
            householdId,
            name,
            role: 'child' as const,
            birthDate: '2018-03-02',
          })),
        )
        .returning({ id: members.id });
      const [mia, noah] = children.map(({ id }) => id);
      if (!mia || !noah) throw new Error('No children.');
      await tx.insert(profileGuardians).values([
        { householdId, memberId: mia, accountId: robin },
        { householdId, memberId: noah, accountId: robin },
        { householdId, memberId: noah, accountId: alex },
      ]);
      return [mia];
    });
    expect(await suspend(h, h.robin)).toMatchObject({
      effects: [{ onlyGuardianOf: [alone] }],
      onlyGuardianOf: [],
    });
  });

  it('is told of as the only guardian of a child’s account, each child once (ADR-0010 §9)', async () => {
    const h = await plannedHousehold(db);
    const [robin, alex] = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
    const [linked, alone] = [
      await managedTestAccount(db, { guardians: [robin] }),
      await managedTestAccount(db, { guardians: [robin] }),
    ];
    await managedTestAccount(db, { guardians: [robin, alex] });
    const mia = await h.inIt(async (tx) => {
      const { householdId } = h;
      const [child] = await tx
        .insert(members)
        .values({
          householdId,
          name: 'Mia',
          role: 'child',
          birthDate: '2014-03-02',
          accountId: linked,
        })
        .returning({ id: members.id });
      if (!child) throw new Error('No child.');
      await tx
        .insert(profileGuardians)
        .values({ householdId, memberId: child.id, accountId: robin });
      return child.id;
    });
    expect(await suspend(h, h.robin)).toMatchObject({
      effects: [{ onlyGuardianOf: [mia] }],
      onlyGuardianOf: [alone],
    });
  });
});

describe('an adult member whose account is suspended', () => {
  it('changes nothing for the household, and isn’t who the role passes to', async () => {
    const h = await plannedHousehold(db);
    await invite(h);
    expect(await suspend(h, h.alex)).toMatchObject({ effects: [{ newHead: null, paused: false }] });
    expect(await openInvitations(h)).toHaveLength(1);
    const [sam] = await db
      .insert(accounts)
      .values({ name: 'Sam', email: `sam-${h.householdId}@example.org`, culture: 'en-BE' })
      .returning({ id: accounts.id });
    await h.inIt((tx) =>
      tx.insert(members).values({
        householdId: h.householdId,
        name: 'Sam',
        role: 'adult',
        accountId: sam?.id,
      }),
    );
    const options = await leaveOptions(h.head);
    expect(options.ok && options.successors?.map(({ name }) => name)).toEqual(['Sam']);
  });

  it('can’t be passed the head role by one who declines it or steps down', async () => {
    const h = await plannedHousehold(db);
    await suspend(h, h.alex);
    expect(await stepDownOptions({ ...h.head, recentSignIn: true })).toMatchObject({
      successors: [],
    });
    await h.inIt((tx) =>
      tx.update(members).set({ namedHead: true }).where(eq(members.id, h.robin)),
    );
    expect(await viewHousehold(h.head)).toMatchObject({ namedHead: { mayDecline: false } });
    expect(await answerHeadRole(h.head, { answer: 'decline' })).toEqual({
      ok: false,
      error: 'only-adult',
    });
    expect(await roles(h)).toEqual({ Robin: 'head', Alex: 'adult' });
  });

  it('becomes head of a paused household when the last head leaves it', async () => {
    const h = await plannedHousehold(db);
    await suspend(h, h.alex);
    const options = await leaveOptions(h.head);
    expect(options).toMatchObject({ expected: h.alex });
    expect(await leaveHousehold(h.head, { shownAs: 'name', expected: h.alex })).toEqual({
      ok: true,
    });
    expect(await roles(h)).toEqual({ Alex: 'head' });
    expect(await paused(h)).toBe(true);
    const [household] = await h.inIt((tx) =>
      tx.select({ closedAt: households.closedAt }).from(households),
    );
    expect(household).toEqual({ closedAt: null });
  });
});

describe('a household nobody can run (ADR-0018 §8, clarifications)', () => {
  it('is paused: its head stays, its invitations end, and nothing is planned', async () => {
    const h = await plannedHousehold(db);
    await suspend(h, h.alex);
    await invite(h);
    expect(await startedHouseholds(db)).toContain(h.householdId);
    expect(await suspend(h, h.robin)).toMatchObject({ effects: [{ newHead: null, paused: true }] });
    expect(await roles(h)).toMatchObject({ Robin: 'head', Alex: 'adult' });
    expect(await openInvitations(h)).toEqual([]);
    expect(await startedHouseholds(db)).not.toContain(h.householdId);
  });

  it('is paused beside an adult whose account has no address of its own, until it has (ADR-0010 §7)', async () => {
    const h = await plannedHousehold(db);
    const accountId = await managedTestAccount(db);
    await db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, accountId));
    await h.inIt((tx) => tx.update(members).set({ accountId }).where(eq(members.id, h.alex)));
    expect(await suspend(h, h.robin)).toMatchObject({ effects: [{ newHead: null, paused: true }] });
    expect(await roles(h)).toEqual({ Robin: 'head', Alex: 'adult' });
    // As taking the account over does.
    await db.transaction((tx) =>
      resumeInHouseholds(tx, h.clock, accountId, async () => {
        const own = { managed: false, email: `${accountId}@example.org`, emailVerified: true };
        await tx.update(accounts).set(own).where(eq(accounts.id, accountId));
      }),
    );
    expect(await paused(h)).toBe(false);
    expect(await roles(h)).toEqual({ Robin: 'adult', Alex: 'head' });
  });

  it('lets nobody in with an invitation it still had when its last adult left', async () => {
    const h = await plannedHousehold(db);
    await suspend(h, h.alex);
    const kim = await addAdult(h.head, { name: 'Kim' });
    if (!kim.ok) throw new Error('No profile.');
    const invited = await inviteAdult(h.head, { member: kim.memberId });
    if (!invited.ok) throw new Error('Not invited.');
    expect(await leaveHousehold(h.head, { shownAs: 'name', expected: h.alex })).toEqual({
      ok: true,
    });
    const [sam] = await db
      .insert(accounts)
      .values({ name: 'Sam', email: 'sam@example.org', emailVerified: true, culture: 'en-BE' })
      .returning({ id: accounts.id });
    const context = { db, clock: h.clock, queue };
    expect(await acceptInvitation(context, sam?.id ?? '', invited.token)).toEqual({
      ok: false,
      error: 'expired',
    });
    expect(await paused(h)).toBe(true);
  });

  it('resumes with its head, or with whoever’s suspension is lifted first', async () => {
    for (const first of ['robin', 'alex'] as const) {
      const h = await plannedHousehold(db);
      await suspend(h, h.alex);
      await suspend(h, h.robin);
      await lift(h, h[first]);
      expect(await paused(h)).toBe(false);
      expect(await startedHouseholds(db)).toContain(h.householdId);
      expect(await roles(h)).toEqual(
        first === 'robin' ? { Robin: 'head', Alex: 'adult' } : { Robin: 'adult', Alex: 'head' },
      );
    }
  });

  /** This week's plan published, with the dishes every day from today; then paused. */
  const pausedInAWeek = async () => {
    const h = await plannedHousehold(db, { started: thisWeek, startedNow: true });
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    // Each on its own day, from 18:00 to 20:00.
    await h.inIt((tx) =>
      tx.update(tasks).set({
        timing: 'fixed',
        windowFromDay: 0,
        windowFromTime: '18:00',
        windowToDay: 0,
        windowToTime: '20:00',
      }),
    );
    await draftPlan(h.head, { week: thisWeek });
    const plan = await h.plan(thisWeek);
    await publishPlan(h.head, { week: thisWeek, version: plan?.version });
    await suspend(h, h.alex);
    await suspend(h, h.robin);
    return h;
  };
  const away = (h: PlannedHousehold) =>
    h.inIt((tx) =>
      tx
        .select({ from: awayPeriods.firstDay, to: awayPeriods.lastDay })
        .from(awayPeriods)
        .orderBy(asc(awayPeriods.firstDay)),
    );

  it('was away meanwhile: what passed is nobody’s, and what is still open goes on', async () => {
    const h = await pausedInAWeek();
    // Saturday, 10:00: Thursday's and Friday's have passed.
    h.clock.advance({ hours: 48 });
    await lift(h, h.robin);
    expect(await away(h)).toEqual([{ from: '2026-10-08', to: '2026-10-09' }]);
    const rows = (await h.plan(thisWeek))?.rows ?? [];
    expect(rows.map(({ date, member }) => [date, member !== null])).toEqual([
      ['2026-10-08', false],
      ['2026-10-09', false],
      ['2026-10-10', true],
      ['2026-10-11', true],
    ]);
  });

  it('owes nothing for a week it was paused for, and plans the first full one', async () => {
    const h = await pausedInAWeek();
    // Wednesday 21 October: that week has no plan.
    h.clock.advance({ hours: 13 * 24 });
    await lift(h, h.robin);
    expect(await away(h)).toEqual([{ from: '2026-10-08', to: '2026-10-25' }]);
    expect(await settlePlanWeek(h.scheduler, { week: thisWeek })).toEqual({
      ok: true,
      settled: true,
    });
    const changes = await h.inIt((tx) => tx.select().from(ledgerEntries));
    expect(changes.map(({ change }) => change).filter((change) => change !== 0)).toEqual([]);
    const given = await h.inIt((tx) =>
      tx.select({ member: assignments.memberId }).from(assignments),
    );
    expect(given.every(({ member }) => member === null)).toBe(true);
  });

  it('leaves no trace in the activity log', async () => {
    const h = await pausedInAWeek();
    const before = await log(h);
    h.clock.advance({ hours: 48 });
    await lift(h, h.robin);
    expect(await log(h)).toEqual(before);
  });
});
