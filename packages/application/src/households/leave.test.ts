import {
  absences,
  availabilityPatterns,
  accounts,
  activityLog,
  assignments,
  comparisons,
  ledgerEntries,
  members,
  unavailabilities,
  type Database,
  type Transaction,
  households,
  startedHouseholds,
  swaps,
  temporaryShares,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reportUnavailable } from '../availability/unavailability';
import { completeOccurrence } from '../completions/complete-occurrence';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { proposeSwap } from '../plans/swaps';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { viewPlan } from '../plans/view-plan';
import { changeShare } from '../shares/shares';
import { settableFlags } from '../testing';
import { householdActivity } from './activity';
import { managedTestAccount } from '../testing';
import { endOwnMembership } from './end-own-membership';
import { leaveHousehold, leaveOptions } from './leave';
import { membership, viewHousehold } from './membership';
import { removeMember } from './remove-member';

// Leaving (ADR-0005 §4, ADR-0018 §2, §8, with their clarifications), on a real database (TEST-11)
// with a clock the tests set (TEST-2).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// The household's clock reads Thursday 8 October 2026, 10:00 in Brussels; weeks start on Mondays,
// and this one is the household's first.
const thisWeek = '2026-10-05';
const nextWeek = '2026-10-12';

/** Robin and Alex, with this week's plan published: the dishes every day from today, Alex's. */
async function published() {
  const h = await plannedHousehold(db, { started: thisWeek, startedNow: true });
  await h.task('Dishes', 20, 'daily', '2026-10-08');
  const drafted = await draftPlan(h.head, { week: thisWeek });
  if (!drafted.ok) throw new Error('Not drafted');
  await h.inIt((tx) => tx.update(assignments).set({ memberId: h.alex, reason: 'bound' }));
  const plan = await h.plan(thisWeek);
  await publishPlan(h.head, { week: thisWeek, version: plan?.version });
  h.clock.advance({ hours: 1 });
  return h;
}

/** Who has each occurrence of the plan of `week`, and why. */
const whoHas = async (h: PlannedHousehold, week = thisWeek) =>
  ((await h.plan(week))?.rows ?? []).map(
    (row) => `${row.date}: ${row.member ?? '-'} (${row.reason ?? row.cause ?? ''})`,
  );

/** Alex's member record. */
const alexRow = async (h: PlannedHousehold) => {
  const [row] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, h.alex)));
  return row;
};

/** Leaves from a page opened just before. */
const leave = async (context: Parameters<typeof leaveHousehold>[0], shownAs = 'former member') => {
  const options = await leaveOptions(context);
  return leaveHousehold(context, { shownAs, expected: options.ok ? options.expected : '' });
};

/** The assignments of household `h`, earliest first. */
const assignmentsOf = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx.select({ id: assignments.id }).from(assignments).orderBy(asc(assignments.windowStart)),
  );

/** Where household `h`'s swaps stand. */
const swapsOf = (h: PlannedHousehold) =>
  h.inIt((tx) => tx.select({ status: swaps.status, answeredAt: swaps.answeredAt }).from(swaps));

describe('leaveHousehold (ADR-0005 §4, ADR-0018 §2)', () => {
  it('makes the member a former member at once, without an account or share', async () => {
    const h = await published();
    await h.share(h.alex, 50);
    const accountId = (await alexRow(h))?.accountId;
    expect(await leave(h.adult)).toEqual({ ok: true });
    expect(await alexRow(h)).toMatchObject({
      leftAt: new Date('2026-10-08T09:00:00Z'),
      accountId: null,
      // Kept for that account's own pages alone (ADR-0018 §2, clarification).
      formerAccountId: accountId,
      sharePercent: null,
      showsName: false,
    });
    // Their account is no longer in it, and the household sees only that.
    if (!accountId) throw new Error('No account');
    expect(await membership({ db, clock: h.clock }, accountId, h.householdId)).toBeNull();
    const view = await viewHousehold(h.head);
    expect(view.ok && view.members.map((m) => m.name)).toEqual(['Robin']);
    // Not logged (ADR-0018 §8).
    expect(await h.inIt((tx) => tx.select().from(activityLog))).toEqual([]);
  });

  it('shows them as they chose in the household’s history', async () => {
    for (const [shownAs, name] of [
      ['former member', null],
      ['name', 'Alex'],
    ] as const) {
      const h = await published();
      const [first] = (await h.plan(thisWeek))?.rows ?? [];
      // Robin logs Alex's dishes for them, which the log shows with Alex's name.
      await completeOccurrence(h.head, { occurrence: first?.occurrence, doers: [h.alex] });
      expect(await leave(h.adult, shownAs)).toEqual({ ok: true });
      const log = await householdActivity(h.head);
      expect(log.ok && log.entries.map((e) => e.subject)).toEqual([name]);
    }
  });

  it('moves their open work this week to others, and leaves what nobody can do unassigned', async () => {
    const h = await published();
    // Robin is away on Saturday; the dishes of Monday to Wednesday were never theirs to do.
    await h.absent(h.robin, '2026-10-10', '2026-10-10');
    const [today] = (await h.plan(thisWeek))?.rows ?? [];
    await completeOccurrence(h.adult, { occurrence: today?.occurrence });
    await h.inIt(async (tx) => {
      const rows = (await h.plan(thisWeek))?.rows ?? [];
      const saturday = rows.find((row) => row.date === '2026-10-10');
      // Saturday's dishes have to be done on Saturday; Friday's had to be done by this morning.
      const friday = rows.find((row) => row.date === '2026-10-09');
      if (!saturday || !friday) throw new Error('No dishes');
      await tx
        .update(assignments)
        .set({
          windowStart: new Date('2026-10-09T22:00:00Z'),
          windowEnd: new Date('2026-10-10T22:00:00Z'),
        })
        .where(eq(assignments.occurrenceId, saturday.occurrence));
      await tx
        .update(assignments)
        .set({
          windowStart: new Date('2026-10-07T22:00:00Z'),
          windowEnd: new Date('2026-10-08T06:00:00Z'),
        })
        .where(eq(assignments.occurrenceId, friday.occurrence));
    });
    expect(await leave(h.adult)).toEqual({ ok: true });
    expect(await whoHas(h)).toEqual([
      // Done work stays theirs, under a former member's record.
      '2026-10-08: Alex (bound)',
      '2026-10-09: - (nobody eligible)',
      '2026-10-10: - (nobody eligible)',
      '2026-10-11: Robin (re-allocated: member unavailable)',
    ]);
  });

  it('leaves next week’s published plan and draft too', async () => {
    for (const publish of [true, false]) {
      const h = await published();
      const drafted = await draftPlan(h.head, { week: nextWeek });
      if (!drafted.ok || !drafted.planned) throw new Error('Not drafted');
      await h.inIt((tx) =>
        tx
          .update(assignments)
          .set({ memberId: h.alex })
          .where(eq(assignments.planId, drafted.planId)),
      );
      const before = await h.plan(nextWeek);
      if (publish) await publishPlan(h.head, { week: nextWeek, version: before?.version });
      expect(await leave(h.adult)).toEqual({ ok: true });
      const after = await h.plan(nextWeek);
      expect(new Set(after?.rows.map((row) => row.member))).toEqual(new Set(['Robin']));
      expect(new Set(after?.rows.map((row) => row.reason))).toEqual(
        new Set([publish ? 're-allocated: member unavailable' : 'only eligible member']),
      );
      // A draft drafted again moves on a version, so a head publishes it as it is now.
      if (!publish) expect(after?.version).toBeGreaterThan(before?.version ?? 0);
    }
  });

  it('counts their fair portion of the week up to the moment they left', async () => {
    const h = await published();
    expect(await leave(h.adult)).toEqual({ ok: true });
    h.clock.advance({ hours: 96 });
    expect(await settlePlanWeek(h.scheduler, { week: thisWeek })).toEqual({
      ok: true,
      settled: true,
    });
    const entries = await h.inIt((tx) =>
      tx
        .select({ member: ledgerEntries.memberId, change: ledgerEntries.change })
        .from(ledgerEntries),
    );
    const change = new Map(entries.map((e) => [e.member, e.change]));
    // The plan is for Thursday on, 96 hours, all at home; Alex was there for 11 of them, Robin for
    // all, and nobody did the 80 points of dishes yet.
    expect(change.get(h.alex)).toBeCloseTo((-80 * 11) / 107, 6);
    expect(change.get(h.robin)).toBeCloseTo((-80 * 96) / 107, 6);
  });

  it('counts their portion of what was done, which the others share (ADR-0040 §2)', async () => {
    const h = await published();
    const open = (await h.plan(thisWeek))?.rows.find((row) => row.status === 'open');
    const logged = await completeOccurrence(h.head, { occurrence: open?.occurrence });
    expect(logged).toMatchObject({ ok: true });
    expect(await leave(h.adult)).toEqual({ ok: true });
    h.clock.advance({ hours: 96 });
    const flags = settableFlags({ 'owed-by-done': true });
    await settlePlanWeek({ ...h.scheduler, flags }, { week: thisWeek });
    const entries = await h.inIt((tx) => tx.select().from(ledgerEntries));
    const change = new Map(entries.map((e) => [e.memberId, e.change]));
    // One of the dishes of 20 points; Alex was there for 11 of the 107 hours of both.
    expect(change.get(h.alex)).toBeCloseTo((-20 * 11) / 107, 6);
    expect(change.get(h.robin)).toBeCloseTo((20 * 11) / 107, 6);
  });

  it('counts that portion by the share they had, one set before the start too (ADR-0002 §1)', async () => {
    for (const end of [
      (h: PlannedHousehold) => leave(h.adult),
      // A head removing them ends the membership the same way.
      (h: PlannedHousehold) => removeMember({ ...h.head, recentSignIn: true }, { member: h.alex }),
    ]) {
      const h = await published();
      // As set during setup: on the member alone, without a change to a share kept.
      await h.share(h.alex, 25);
      expect(await end(h)).toEqual({ ok: true });
      h.clock.advance({ hours: 96 });
      await settlePlanWeek(h.scheduler, { week: thisWeek });
      const entries = await h.inIt((tx) => tx.select().from(ledgerEntries));
      const change = new Map(entries.map((e) => [e.memberId, e.change]));
      // A quarter of the 11 hours Alex was there, and all of Robin's 96.
      expect(change.get(h.alex)).toBeCloseTo((-80 * 2.75) / 98.75, 6);
      expect(change.get(h.robin)).toBeCloseTo((-80 * 96) / 98.75, 6);
    }
  });

  it('settles the week with the share before one changed since it was published', async () => {
    const h = await published();
    await h.share(h.alex, 25);
    // From the next unpublished plan on, so not in this week (ADR-0001 §4).
    const changed = await changeShare(h.head, { member: h.alex, percent: 80, version: 1 });
    expect(changed).toMatchObject({ ok: true });
    expect(await leave(h.adult)).toEqual({ ok: true });
    h.clock.advance({ hours: 96 });
    await settlePlanWeek(h.scheduler, { week: thisWeek });
    const entries = await h.inIt((tx) => tx.select().from(ledgerEntries));
    const change = new Map(entries.map((e) => [e.memberId, e.change]));
    expect(change.get(h.alex)).toBeCloseTo((-80 * 2.75) / 98.75, 6);
  });

  it('removes their answers, and their days away and temporary shares once no settlement needs them', async () => {
    const h = await published();
    const [harder, easier] = [
      await h.task('Windows', 15, 'weekly', '2026-10-09'),
      await h.task('Oven', 30, 'monthly', '2026-10-09'),
    ];
    await h.inIt((tx) =>
      tx.insert(comparisons).values({
        householdId: h.householdId,
        memberId: h.alex,
        harderTaskId: harder,
        easierTaskId: easier,
        answeredAt: new Date('2026-10-07T10:00:00Z'),
      }),
    );
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ firstRoundOver: true, weekSummaryOf: new Date('2026-10-09T08:00:00Z') }),
    );
    // Away on Monday and from today to Friday, and next week; can't today too.
    await h.absent(h.alex, '2026-10-05', '2026-10-05');
    await h.absent(h.alex, '2026-10-08', '2026-10-09');
    await h.absent(h.alex, '2026-10-13', '2026-10-14');
    const evening = Temporal.PlainTime.from('18:00');
    await h.usually(
      h.alex,
      { kind: 'week', fromDay: 5, from: evening, toDay: 4, to: evening },
      '2026-10-01',
    );
    const patterns = () => h.inIt((tx) => tx.select().from(availabilityPatterns));
    // One that counts this week, and one that starts later.
    await h.temporaryShare(h.alex, '2026-10-07', '2026-10-14', 50);
    await h.temporaryShare(h.alex, '2026-10-19', '2026-10-25', 50);
    const shares = () =>
      h.inIt((tx) => tx.select({ first: temporaryShares.firstDay }).from(temporaryShares));
    expect(await reportUnavailable(h.adult, { member: h.alex, lastDay: '2026-10-08' })).toEqual({
      ok: true,
    });
    h.clock.advance({ minutes: 30 });
    const days = () =>
      h.inIt((tx) =>
        tx.select({ first: absences.firstDay }).from(absences).orderBy(absences.firstDay),
      );
    expect(await leave(h.adult)).toEqual({ ok: true });
    expect(await h.inIt((tx) => tx.select().from(comparisons))).toEqual([]);
    expect(await alexRow(h)).toMatchObject({ firstRoundOver: false, weekSummaryOf: null });
    expect(await days()).toEqual([{ first: '2026-10-05' }, { first: '2026-10-08' }]);
    expect(await h.inIt((tx) => tx.select().from(unavailabilities))).toHaveLength(1);
    expect(await patterns()).toHaveLength(1);
    expect(await shares()).toEqual([{ first: '2026-10-07' }]);
    h.clock.advance({ hours: 96 });
    await settlePlanWeek(h.scheduler, { week: thisWeek });
    expect(await days()).toEqual([]);
    expect(await h.inIt((tx) => tx.select().from(unavailabilities))).toEqual([]);
    expect(await patterns()).toEqual([]);
    expect(await shares()).toEqual([]);
  });

  it('keeps the record of someone who added a one-off task, without other history', async () => {
    const h = await published();
    // Alex joined after this week's plan was drafted, and nothing in it is theirs.
    await h.inIt(async (tx) => {
      await tx.update(assignments).set({ memberId: h.robin });
      await tx
        .update(members)
        .set({ joinedAt: new Date('2026-10-08T08:30:00Z') })
        .where(eq(members.id, h.alex));
    });
    await h.oneOff('Fix the shelf', 30, '2026-10-08', { deadline: '2026-10-30' });
    expect(await leave(h.adult)).toEqual({ ok: true });
    expect(await alexRow(h)).toMatchObject({ accountId: null, showsName: false });
  });

  it('deletes a profile with nothing to keep, as of a household that hasn’t started', async () => {
    const h = await plannedHousehold(db, { started: null });
    expect(await leave(h.adult)).toEqual({ ok: true });
    expect(await alexRow(h)).toBeUndefined();
  });

  it('keeps their membership of another household', async () => {
    const h = await published();
    const accountId = (await alexRow(h))?.accountId;
    if (!accountId) throw new Error('No account');
    const other = await plannedHousehold(db);
    await other.inIt((tx) =>
      tx
        .insert(members)
        .values({ householdId: other.householdId, name: 'Alex', role: 'adult', accountId }),
    );
    expect(await leave(h.adult)).toEqual({ ok: true });
    expect(
      await membership({ db, clock: other.clock }, accountId, other.householdId),
    ).not.toBeNull();
  });

  it('closes their pending swaps, those they proposed and those proposed to them (ADR-0019 §6)', async () => {
    const h = await published();
    const [, , saturday, sunday] = await assignmentsOf(h);
    if (!saturday || !sunday) throw new Error('No dishes');
    await h.inIt((tx) =>
      tx.update(assignments).set({ memberId: h.robin }).where(eq(assignments.id, sunday.id)),
    );
    // Alex offers Robin Saturday's dishes, and Robin offers Alex Sunday's.
    const offered = await proposeSwap(h.adult, { from: h.alex, give: saturday.id, to: h.robin });
    const asked = await proposeSwap(h.head, { from: h.robin, give: sunday.id, to: h.alex });
    if (!offered.ok || !asked.ok) throw new Error('Not proposed');
    const before = await viewPlan(h.head);
    expect(before.ok && before.swaps.map((swap) => swap.id)).toHaveLength(2);

    expect(await leave(h.adult)).toEqual({ ok: true });
    const leftAt = new Date('2026-10-08T09:00:00Z');
    expect(await swapsOf(h)).toEqual([
      { status: 'void', answeredAt: leftAt },
      { status: 'void', answeredAt: leftAt },
    ]);
    // Nobody is asked to answer one from someone who left, nor shown that they did.
    const after = await viewPlan(h.head);
    expect(after.ok && after.swaps).toEqual([]);
  });

  it('leaves the pending swaps of their membership of another household alone', async () => {
    const h = await published();
    const accountId = (await alexRow(h))?.accountId;
    if (!accountId) throw new Error('No account');
    // Alex is in another household too, with a swap there waiting for an answer.
    const other = await published();
    await other.inIt((tx) =>
      tx.update(members).set({ accountId }).where(eq(members.id, other.alex)),
    );
    const [give] = (await assignmentsOf(other)).toReversed();
    if (!give) throw new Error('No dishes');
    const proposed = await proposeSwap(other.adult, {
      from: other.alex,
      give: give.id,
      to: other.robin,
    });
    if (!proposed.ok) throw new Error('Not proposed');

    expect(await leave(h.adult)).toEqual({ ok: true });
    expect(await swapsOf(other)).toEqual([{ status: 'pending', answeredAt: null }]);
  });

  it('is for the member themselves, never a child', async () => {
    const h = await published();
    expect(await leave({ ...h.adult, member: { ...h.adult.member, role: 'child' } })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    expect(await leave({ ...h.adult, member: { ...h.adult.member, hasAccount: false } })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    expect(await leaveHousehold(h.adult, { shownAs: 'nickname' })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(await alexRow(h)).toMatchObject({ leftAt: null });
    // A head who isn't the last can leave.
    await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
    expect(await leave(h.head)).toEqual({ ok: true });
    // Once gone, they can't leave again.
    expect(await leave(h.head)).toEqual({ ok: false, error: 'not-allowed' });
  });
});

/** Adds a member to `h` who joined on `joinedAt`, with an account of their own if `account`. */
const addMember = async (
  h: PlannedHousehold,
  name: string,
  { role = 'adult', account = true, joinedAt = '2026-10-02T00:00:00Z' } = {},
) => {
  const accountId = account
    ? (
        await db
          .insert(accounts)
          .values({ name, email: `${name}-${crypto.randomUUID()}@example.org`, culture: 'en-BE' })
          .returning({ id: accounts.id })
      )[0]?.id
    : undefined;
  const [row] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({
        householdId: h.householdId,
        name,
        role: role as 'adult' | 'child',
        birthDate: role === 'child' ? '2016-03-01' : null,
        accountId,
        joinedAt: new Date(joinedAt),
      })
      .returning({ id: members.id }),
  );
  if (!row) throw new Error('No member');
  return row.id;
};

/** Each current member's name and role, and whether they were named head, by name. */
const roles = async (h: PlannedHousehold) =>
  (
    await h.inIt((tx) =>
      tx
        .select({ name: members.name, role: members.role, namedHead: members.namedHead })
        .from(members)
        .where(isNull(members.leftAt)),
    )
  ).sort((a, b) => a.name.localeCompare(b.name));

describe('leaveHousehold, as the last head (ADR-0018 §2, clarification)', () => {
  it('passes the role at once to the adult they name, who is asked later', async () => {
    const h = await published();
    await addMember(h, 'Sam', { joinedAt: '2026-10-02T00:00:00Z' });
    expect(await leaveHousehold(h.head, { shownAs: 'name', successor: h.alex })).toEqual({
      ok: true,
    });
    expect(await roles(h)).toEqual([
      { name: 'Alex', role: 'head', namedHead: true },
      { name: 'Sam', role: 'adult', namedHead: false },
    ]);
    // Robin left all the same, and nothing is logged (ADR-0018 §8).
    const view = await viewHousehold(h.adult);
    expect(view.ok && view.members.map((m) => m.name)).toEqual(['Alex', 'Sam']);
    expect(await h.inIt((tx) => tx.select().from(activityLog))).toEqual([]);
  });

  it('passes it to the adult with an account longest in the household when they name no one', async () => {
    const h = await published();
    // Sam's profile is older than Alex's, though their account was linked later; Kim has no account
    // and Jo is a child, so neither can be head.
    const sam = await addMember(h, 'Sam', { joinedAt: '2026-09-01T00:00:00Z' });
    await addMember(h, 'Kim', { account: false, joinedAt: '2026-01-01T00:00:00Z' });
    await addMember(h, 'Jo', { role: 'child', joinedAt: '2026-01-01T00:00:00Z' });
    expect(await leave(h.head)).toEqual({ ok: true });
    expect((await roles(h)).filter(({ role }) => role === 'head')).toEqual([
      { name: 'Sam', role: 'head', namedHead: false },
    ]);
    // Sam acts as head once their account has two factors (ADR-0010 §3).
    const [account] = await h.inIt((tx) =>
      tx.select({ id: members.accountId }).from(members).where(eq(members.id, sam)),
    );
    if (!account?.id) throw new Error('No account');
    expect(await membership({ db, clock: h.clock }, account.id, h.householdId)).toMatchObject({
      role: 'head',
      twoFactor: false,
    });
  });

  it('orders profiles added at the same moment by their id, so the same one always gets it', async () => {
    const h = await published();
    const sam = await addMember(h, 'Sam', { joinedAt: '2026-10-01T00:00:00Z' });
    const first = [h.alex, sam].sort()[0];
    expect(await leave(h.head)).toEqual({ ok: true });
    // Robin keeps the role as a former member, so only current members count.
    const heads = await h.inIt((tx) =>
      tx
        .select({ id: members.id })
        .from(members)
        .where(and(eq(members.role, 'head'), isNull(members.leftAt))),
    );
    expect(heads.map((head) => head.id)).toEqual([first]);
  });

  it('can only name a current adult with an account', async () => {
    const h = await published();
    const kim = await addMember(h, 'Kim', { account: false });
    const jo = await addMember(h, 'Jo', { role: 'child' });
    for (const successor of [kim, jo, h.robin, crypto.randomUUID()]) {
      expect(await leaveHousehold(h.head, { shownAs: 'name', successor })).toEqual({
        ok: false,
        error: 'successor',
      });
    }
    expect(await leaveHousehold(h.head, { shownAs: 'name', successor: 'Alex' })).toEqual({
      ok: false,
      error: 'invalid',
    });
    // Alex has gone meanwhile; Sam is still there to name.
    await addMember(h, 'Sam');
    expect(await leave(h.adult)).toEqual({ ok: true });
    expect(await leaveHousehold(h.head, { shownAs: 'name', successor: h.alex })).toEqual({
      ok: false,
      error: 'successor',
    });
    expect((await roles(h)).find(({ name }) => name === 'Robin')).toMatchObject({ role: 'head' });
  });

  it('passes over an adult whose account has no address of its own yet (ADR-0010 §7)', async () => {
    const h = await published();
    const accountId = await managedTestAccount(db);
    await db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, accountId));
    await h.inIt((tx) => tx.update(members).set({ accountId }).where(eq(members.id, h.alex)));
    // Nobody else could follow Robin, so the household would close.
    expect(await leaveOptions(h.head)).toMatchObject({ ok: true, expected: 'closes' });
    // Alex has been there longest, but Sam follows.
    await addMember(h, 'Sam', { joinedAt: '2026-10-07T00:00:00Z' });
    expect(await leaveHousehold(h.head, { shownAs: 'name', successor: h.alex })).toEqual({
      ok: false,
      error: 'successor',
    });
    expect(await leave(h.head)).toMatchObject({ ok: true });
    expect((await roles(h)).filter(({ role }) => role === 'head')).toMatchObject([{ name: 'Sam' }]);
  });

  it('closes the household when no adult with an account is left (ADR-0018 §2, clarification)', async () => {
    const h = await published();
    await addMember(h, 'Kim', { account: false });
    expect(await leave(h.adult)).toEqual({ ok: true });
    expect(await leaveHousehold(h.head, { shownAs: 'name', expected: 'closes' })).toEqual({
      ok: true,
      closed: true,
    });
    // Whatever was sent, as nobody can see it (ADR-0018 §2, clarification).
    const [robin] = await h.inIt((tx) =>
      tx.select({ showsName: members.showsName }).from(members).where(eq(members.id, h.robin)),
    );
    expect(robin).toEqual({ showsName: false });
    // Nobody opens it any more, it is in nobody's list, and the scheduler doesn't find it.
    const [household] = await h.inIt((tx) =>
      tx.select({ closedAt: households.closedAt }).from(households),
    );
    expect(household?.closedAt).toEqual(new Date(h.clock.now().epochMilliseconds));
    expect(await startedHouseholds(db)).not.toContain(h.householdId);
  });

  describe('does what the page said, or changes nothing', () => {
    const changed = { ok: false, error: 'changed' };
    /** What the page of Robin, the head, says leaving does now. */
    const said = async (h: PlannedHousehold) => {
      const options = await leaveOptions(h.head);
      if (!options.ok) throw new Error(options.error);
      return options.expected;
    };
    const send = (h: PlannedHousehold, expected: string, successor = '') =>
      leaveHousehold(h.head, { shownAs: 'name', successor, expected });
    const everyone = (h: PlannedHousehold) => h.inIt((tx) => tx.select().from(members));

    it('when it closes the household by now', async () => {
      const h = await published();
      const before = await said(h);
      expect(before).toBe(h.alex);
      expect(await leave(h.adult)).toEqual({ ok: true });
      const rows = await everyone(h);
      expect(await send(h, before)).toEqual(changed);
      // Nor when they had named who left.
      expect(await send(h, before, h.alex)).toEqual(changed);
      expect(await everyone(h)).toEqual(rows);
      expect(await said(h)).toBe('closes');
      expect(await send(h, 'closes')).toEqual({ ok: true, closed: true });
    });

    it('when it no longer closes the household', async () => {
      const h = await published();
      expect(await leave(h.adult)).toEqual({ ok: true });
      expect(await said(h)).toBe('closes');
      const sam = await addMember(h, 'Sam');
      expect(await send(h, 'closes')).toEqual(changed);
      expect(await said(h)).toBe(sam);
      expect(await send(h, sam)).toEqual({ ok: true });
      expect(await roles(h)).toEqual([{ name: 'Sam', role: 'head', namedHead: false }]);
    });

    it('when someone else becomes head by the rule, unless they name who does', async () => {
      const h = await published();
      const sam = await addMember(h, 'Sam');
      const before = await said(h);
      expect(await leave(h.adult)).toEqual({ ok: true });
      expect(await send(h, before)).toEqual(changed);
      expect(await send(h, before, sam)).toEqual({ ok: true });
      expect(await roles(h)).toEqual([{ name: 'Sam', role: 'head', namedHead: true }]);
    });

    it('when another head stays by now, or none does any more', async () => {
      const h = await published();
      const before = await said(h);
      const alexIs = (role: 'adult' | 'head') =>
        h.inIt((tx) => tx.update(members).set({ role }).where(eq(members.id, h.alex)));
      await alexIs('head');
      expect(await send(h, before)).toEqual(changed);
      expect(await said(h)).toBe('');
      await alexIs('adult');
      expect(await send(h, '')).toEqual(changed);
      expect(await send(h, h.alex)).toEqual({ ok: true });
    });
  });

  it('passes nothing on when another head stays, whoever they named', async () => {
    const h = await published();
    await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
    const sam = await addMember(h, 'Sam');
    expect(await leaveHousehold(h.head, { shownAs: 'name', successor: sam })).toEqual({
      ok: true,
    });
    expect(await roles(h)).toEqual([
      { name: 'Alex', role: 'head', namedHead: false },
      { name: 'Sam', role: 'adult', namedHead: false },
    ]);
  });

  it('leaves a named head who leaves in turn as an ordinary former member', async () => {
    const h = await published();
    await addMember(h, 'Sam');
    await leaveHousehold(h.head, { shownAs: 'name', successor: h.alex });
    const asHead = { ...h.adult, member: { ...h.adult.member, role: 'head' as const } };
    expect(await leave(asHead)).toEqual({ ok: true });
    expect(await alexRow(h)).toMatchObject({ role: 'head', namedHead: false });
    expect(await roles(h)).toEqual([{ name: 'Sam', role: 'head', namedHead: false }]);
  });
});

describe('endOwnMembership, in another use case’s transaction', () => {
  it('ends the membership with that transaction, or not at all', async () => {
    const h = await published();
    const ending = (tx: Transaction) =>
      endOwnMembership(tx, h.head, h.robin, {
        showsName: true,
        successor: null,
        expected: h.alex,
      });
    await expect(
      h.inIt(async (tx) => {
        expect(await ending(tx)).toEqual({ ok: true });
        throw new Error('Something after it fails.');
      }),
    ).rejects.toThrow('Something after it fails.');
    expect(await roles(h)).toEqual([
      { name: 'Alex', role: 'adult', namedHead: false },
      { name: 'Robin', role: 'head', namedHead: false },
    ]);
    await h.inIt(ending);
    expect(await roles(h)).toEqual([{ name: 'Alex', role: 'head', namedHead: false }]);
  });

  it('refuses who can’t become head without changing anything, so that transaction goes on', async () => {
    const h = await published();
    await h.inIt(async (tx) => {
      const ending = (successor: string | null) =>
        endOwnMembership(tx, h.head, h.robin, {
          showsName: false,
          successor,
          expected: h.alex,
        });
      expect(await ending(crypto.randomUUID())).toEqual({ ok: false, error: 'successor' });
      expect(await ending(null)).toEqual({ ok: true });
    });
    expect(await roles(h)).toEqual([{ name: 'Alex', role: 'head', namedHead: false }]);
  });
});

describe('leaveOptions (ADR-0018 §2, §8)', () => {
  it('gives the household, the member’s name and the support line of its country', async () => {
    const h = await plannedHousehold(db);
    expect(await leaveOptions(h.adult)).toEqual({
      ok: true,
      household: 'Ash Lane',
      name: 'Alex',
      successors: null,
      expected: '',
      support: { name: '1712', phone: '1712', website: 'https://www.1712.be' },
    });
  });

  it('gives the last head who can become head, longest in the household first', async () => {
    const h = await plannedHousehold(db);
    expect(await leaveOptions(h.head)).toMatchObject({
      ok: true,
      successors: [{ id: h.alex, name: 'Alex' }],
    });
    const sam = await addMember(h, 'Sam', { joinedAt: '2026-09-01T00:00:00Z' });
    await addMember(h, 'Kim', { account: false, joinedAt: '2026-01-01T00:00:00Z' });
    expect(await leaveOptions(h.head)).toMatchObject({
      successors: [
        { id: sam, name: 'Sam' },
        { id: h.alex, name: 'Alex' },
      ],
    });
    await leave(h.adult);
    await h.inIt((tx) => tx.delete(members).where(eq(members.id, sam)));
    expect(await leaveOptions(h.head)).toMatchObject({ successors: [] });
  });

  it('has no support line yet for a country without one', async () => {
    const h = await plannedHousehold(db, { country: 'DE', timeZone: 'Europe/Berlin' });
    expect(await leaveOptions(h.adult)).toMatchObject({ ok: true, support: null });
  });

  it('is not for a child, nor for someone who left', async () => {
    const h = await plannedHousehold(db);
    expect(
      await leaveOptions({ ...h.adult, member: { ...h.adult.member, role: 'child' } }),
    ).toEqual({ ok: false, error: 'not-allowed' });
    await leave(h.adult);
    expect(await leaveOptions(h.adult)).toEqual({ ok: false, error: 'not-allowed' });
  });
});
