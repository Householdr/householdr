import {
  accounts,
  assignments,
  households,
  members,
  notifications,
  occurrences,
  taskConstraints,
  tasks,
  type Database,
  plans,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { and, asc, eq, gte, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reportUnavailable } from '../availability/unavailability';
import { leaveHousehold } from '../households/leave';
import { removeMember } from '../households/remove-member';
import { startHousehold } from '../households/start-household';
import { draftPlan } from '../plans/draft-plan';
import { moveAssignment } from '../plans/move-assignment';
import { publishPlan } from '../plans/publish-plan';
import { addOneOff } from '../tasks/add-one-off';
import { answerSwap, proposeSwap, withdrawSwap } from '../plans/swaps';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import type { HouseholdContext } from '../households/context';
import { recordingLogger, settableFlags } from '../testing';
import { deleteExpiredNotifications } from './expired';
import { householdNotifications } from './household-notifications';

// Notifications are written with the change that causes them, for whom the catalogue says
// (ADR-0014 §2, §7, clarifications), and deleted after 90 days, on a real database (TEST-11).

let db: Database;
let owner: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, owner, close } = await testDatabase());
});
afterAll(() => close());

// The week of Monday 12 October 2026.
const week = '2026-10-12';

/** Robin, a head, and Alex, an adult, with the dishes to do every day. */
const household = async (options?: Parameters<typeof plannedHousehold>[1]) => {
  const h = await plannedHousehold(db, options);
  await h.task('Dishes', 20, 'daily', '2026-10-08');
  return h;
};

/** The household's notifications, oldest first, by whom they are for. */
const kept = (h: PlannedHousehold) =>
  h.inIt(async (tx) => {
    const rows = await tx
      .select({
        to: members.name,
        kind: notifications.kind,
        at: notifications.at,
        week: notifications.week,
      })
      .from(notifications)
      .innerJoin(members, eq(members.id, notifications.memberId))
      .orderBy(asc(notifications.at), asc(members.name));
    return rows.map((row) => ({ ...row, at: row.at.toISOString() }));
  });

const makeHead = (h: PlannedHousehold, memberId: string) =>
  h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, memberId)));

const now = '2026-10-08T08:00:00.000Z';

/** The member's list, with the flags at their defaults (TEST-9). */
const listed = (context: HouseholdContext) =>
  householdNotifications({ ...context, flags: settableFlags() });

describe('a draft ready for review (ADR-0014 §2, ADR-0006 §5)', () => {
  it('is for the heads, when the scheduler first drafts the week', async () => {
    const h = await household();
    await draftPlan(h.scheduler, { week });
    expect(await kept(h)).toEqual([{ to: 'Robin', kind: 'plan.drafted', at: now, week }]);
  });

  it('is not sent again when a head drafts the week again (clarification)', async () => {
    const h = await household();
    await makeHead(h, h.alex);
    await draftPlan(h.scheduler, { week });
    h.clock.advance({ minutes: 10 });
    await draftPlan(h.head, { week });
    expect((await kept(h)).map((n) => n.to)).toEqual(['Alex', 'Robin']);
  });

  it('is for the other heads only, when a head made it (clarification)', async () => {
    const h = await household();
    await makeHead(h, h.alex);
    await draftPlan(h.head, { week });
    expect((await kept(h)).map((n) => n.to)).toEqual(['Alex']);
  });

  it('is for the other heads only, when a head starts the household now (ADR-0007 §3)', async () => {
    const lone = await household({ started: null });
    expect(await startHousehold(lone.head, { when: 'now' })).toMatchObject({ drafted: true });
    expect(await kept(lone)).toEqual([]);

    const h = await household({ started: null });
    await makeHead(h, h.alex);
    await startHousehold(h.head, { when: 'now' });
    expect(await kept(h)).toEqual([
      { to: 'Alex', kind: 'plan.drafted', at: now, week: '2026-10-05' },
    ]);
  });

  it('goes with the draft of a week the household turns out to be away for (ADR-0005 §5)', async () => {
    const h = await household();
    await draftPlan(h.scheduler, { week });
    await h.away('2026-10-12', '2026-10-18');
    expect(await draftPlan(h.head, { week })).toEqual({ ok: true, planned: false });
    expect(await kept(h)).toEqual([]);
  });
});

describe('a published plan (ADR-0014 §2, ADR-0006 §5)', () => {
  it('is for each member with an occurrence in it', async () => {
    const h = await household();
    await draftPlan(h.scheduler, { week });
    h.clock.advance({ hours: 1 });
    expect(await publishPlan(h.scheduler, { week })).toEqual({ ok: true });
    expect((await kept(h)).filter((n) => n.kind === 'plan.published')).toEqual([
      { to: 'Alex', kind: 'plan.published', at: '2026-10-08T09:00:00.000Z', week },
      { to: 'Robin', kind: 'plan.published', at: '2026-10-08T09:00:00.000Z', week },
    ]);
  });

  it('is not for a member with nothing in it, nor for a profile without an account', async () => {
    const h = await household();
    await h.share(h.alex, 0);
    await h.inIt((tx) =>
      tx.insert(members).values({ householdId: h.householdId, name: 'Jo', role: 'adult' }),
    );
    await draftPlan(h.scheduler, { week });
    await publishPlan(h.scheduler, { week });
    const published = (await kept(h)).filter((n) => n.kind === 'plan.published');
    expect(published.map((n) => n.to)).toEqual(['Robin']);
  });

  it('is not for the head who publishes it early (clarification), nor sent twice', async () => {
    const h = await household();
    await draftPlan(h.scheduler, { week });
    const plan = await h.plan(week);
    expect(await publishPlan(h.head, { week, version: plan?.version })).toEqual({ ok: true });
    expect(await publishPlan(h.scheduler, { week })).toEqual({ ok: true });
    const published = (await kept(h)).filter((n) => n.kind === 'plan.published');
    expect(published.map((n) => n.to)).toEqual(['Alex']);
  });

  it('is not written when nothing is published', async () => {
    const h = await household();
    await draftPlan(h.scheduler, { week });
    const plan = await h.plan(week);
    await draftPlan(h.head, { week });
    expect(await publishPlan(h.head, { week, version: plan?.version })).toEqual({
      ok: false,
      error: 'conflict',
    });
    expect((await kept(h)).map((n) => n.kind)).toEqual(['plan.drafted']);
  });
});

/** Kim, an adult with an account, who joined before any plan, as Robin and Alex did. */
const withKim = async (h: PlannedHousehold) => {
  const [account] = await db
    .insert(accounts)
    .values({ name: 'kim', email: `kim-${crypto.randomUUID()}@example.org`, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!account) throw new Error('No account');
  const [kim] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({
        householdId: h.householdId,
        name: 'Kim',
        role: 'adult',
        accountId: account.id,
        joinedAt: new Date('2026-10-01T00:00:00Z'),
      })
      .returning({ id: members.id }),
  );
  if (!kim) throw new Error('No member');
  return kim.id;
};

describe('a swap proposed or answered (ADR-0014 §2, ADR-0006 §5, clarification)', () => {
  /**
   * The household's plan for `week` published and under way, on its Wednesday, with an occurrence
   * of Alex's to offer and one of Robin's to take in return.
   */
  const swapping = async () => {
    const h = await household();
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await draftPlan(h.scheduler, { week });
    await publishPlan(h.scheduler, { week });
    h.clock.advance({ hours: 6 * 24 });
    const rows = await h.inIt((tx) =>
      tx
        .select({
          id: assignments.id,
          version: assignments.version,
          member: assignments.memberId,
          task: tasks.name,
        })
        .from(assignments)
        .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
        .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
        .orderBy(asc(occurrences.date)),
    );
    const give = rows.find((row) => row.member === h.alex);
    const take = rows.find((row) => row.member === h.robin);
    if (!give || !take) throw new Error('Not both have an occurrence');
    return { h, give, take };
  };
  const swaps = (h: PlannedHousehold) =>
    kept(h).then((rows) => rows.filter((n) => n.kind.startsWith('swap.')));

  it('tells the member it is proposed to, who sees who offers what', async () => {
    const { h, give, take } = await swapping();
    await proposeSwap(h.adult, { from: h.alex, give: give.id, to: h.robin, take: take.id });
    expect(await swaps(h)).toEqual([
      { to: 'Robin', kind: 'swap.proposed', at: '2026-10-14T08:00:00.000Z', week },
    ]);
    expect(await listed(h.head)).toMatchObject({
      notifications: [
        {
          about: {
            kind: 'swap.proposed',
            member: 'Alex',
            give: { name: give.task },
            take: { name: take.task },
            applies: true,
          },
        },
        {},
        {},
      ],
    });
  });

  it('names tasks from the catalogue too, also the one asked for in return', async () => {
    const { h, give, take } = await swapping();
    await h.inIt((tx) => tx.update(tasks).set({ name: null, template: 'vacuum' }));
    await proposeSwap(h.adult, { from: h.alex, give: give.id, to: h.robin, take: take.id });
    expect(await listed(h.head)).toMatchObject({
      notifications: [
        { about: { give: { template: 'vacuum' }, take: { template: 'vacuum' } } },
        {},
        {},
      ],
    });
  });

  it('tells its proposer once it is accepted or declined, never the one who answered', async () => {
    const accepted = await swapping();
    const proposed = await proposeSwap(accepted.h.adult, {
      from: accepted.h.alex,
      give: accepted.give.id,
      to: accepted.h.robin,
    });
    if (!proposed.ok) throw new Error(proposed.error);
    accepted.h.clock.advance({ minutes: 1 });
    await answerSwap(accepted.h.head, { swap: proposed.swapId, accept: true });
    expect((await swaps(accepted.h)).map(({ to, kind }) => ({ to, kind }))).toEqual([
      { to: 'Robin', kind: 'swap.proposed' },
      { to: 'Alex', kind: 'swap.accepted' },
    ]);
    expect(await listed(accepted.h.adult)).toMatchObject({
      notifications: [
        {
          about: {
            kind: 'swap.accepted',
            member: 'Robin',
            give: { name: accepted.give.task },
            take: null,
          },
        },
        {},
      ],
    });

    const declined = await swapping();
    const again = await proposeSwap(declined.h.head, {
      from: declined.h.robin,
      give: declined.take.id,
      to: declined.h.alex,
    });
    if (!again.ok) throw new Error(again.error);
    declined.h.clock.advance({ minutes: 1 });
    await answerSwap(declined.h.adult, { swap: again.swapId, accept: false });
    expect((await swaps(declined.h)).map(({ to, kind }) => ({ to, kind }))).toEqual([
      { to: 'Alex', kind: 'swap.proposed' },
      { to: 'Robin', kind: 'swap.declined' },
    ]);
  });

  it('tells its proposer, never why, when it no longer applies as it is accepted (ADR-0019 §6)', async () => {
    const { h, give, take } = await swapping();
    const proposed = await proposeSwap(h.adult, {
      from: h.alex,
      give: give.id,
      to: h.robin,
      take: take.id,
    });
    if (!proposed.ok) throw new Error(proposed.error);
    // Alex may no longer have what they asked for (ADR-0002 §5, clarification).
    await h.inIt(async (tx) => {
      const task = await tx.query.tasks.findFirst({ where: eq(tasks.name, take.task ?? '') });
      if (!task) throw new Error('No task');
      await tx.insert(taskConstraints).values({
        householdId: h.householdId,
        taskId: task.id,
        memberId: h.alex,
        constraint: 'excluded',
      });
    });
    h.clock.advance({ minutes: 1 });
    expect(await answerSwap(h.head, { swap: proposed.swapId, accept: true })).toEqual({
      ok: false,
      error: 'gone',
    });
    expect((await swaps(h)).map(({ to, kind }) => ({ to, kind }))).toEqual([
      { to: 'Robin', kind: 'swap.proposed' },
      { to: 'Alex', kind: 'swap.closed' },
    ]);
    expect(await listed(h.adult)).toMatchObject({
      notifications: [{ about: { kind: 'swap.closed', give: { name: give.task } } }, {}],
    });
    // Robin's offer says it no longer applies, never why (ADR-0014 §2, clarification).
    expect(await listed(h.head)).toMatchObject({
      notifications: [{ about: { kind: 'swap.proposed', applies: false } }, {}, {}],
    });
  });

  it('says that a withdrawn offer no longer applies, and tells nobody anew (ADR-0002 §5)', async () => {
    const { h, give } = await swapping();
    const proposed = await proposeSwap(h.adult, { from: h.alex, give: give.id, to: h.robin });
    if (!proposed.ok) throw new Error(proposed.error);
    expect(await withdrawSwap(h.adult, { swap: proposed.swapId })).toEqual({ ok: true });
    expect((await swaps(h)).map(({ to, kind }) => `${to} ${kind}`)).toEqual([
      'Robin swap.proposed',
    ]);
    expect(await listed(h.head)).toMatchObject({
      notifications: [{ about: { kind: 'swap.proposed', applies: false } }, {}, {}],
    });
  });

  it('closes a swap that lapsed with its week silently', async () => {
    const lapsed = await swapping();
    const untouched = await proposeSwap(lapsed.h.adult, {
      from: lapsed.h.alex,
      give: lapsed.give.id,
      to: lapsed.h.robin,
    });
    if (!untouched.ok) throw new Error(untouched.error);
    // Monday after the week: nothing in it changed, only the week ended.
    const after = Temporal.Instant.from('2026-10-19T08:00:00Z');
    lapsed.h.clock.advance(lapsed.h.clock.now().until(after));
    // Before anyone answers, its entry says it no longer applies (ADR-0002 §5, clarification).
    expect(await listed(lapsed.h.head)).toMatchObject({
      notifications: [{ about: { kind: 'swap.proposed', applies: false } }, {}, {}],
    });
    expect(await answerSwap(lapsed.h.head, { swap: untouched.swapId, accept: true })).toEqual({
      ok: false,
      error: 'gone',
    });
    expect((await swaps(lapsed.h)).map(({ to, kind }) => `${to} ${kind}`)).toEqual([
      'Robin swap.proposed',
    ]);
  });

  it('says that an offer whose task was moved no longer applies, telling only of the move (ADR-0002 §5)', async () => {
    const { h, give } = await swapping();
    expect(await proposeSwap(h.adult, { from: h.alex, give: give.id, to: h.robin })).toMatchObject({
      ok: true,
    });
    const moved = await moveAssignment(h.head, {
      assignment: give.id,
      version: give.version,
      member: h.robin,
    });
    expect(moved).toEqual({ ok: true });
    expect((await swaps(h)).map(({ to, kind }) => `${to} ${kind}`)).toEqual([
      'Robin swap.proposed',
    ]);
    const list = await listed(h.head);
    expect(list.ok && list.notifications.map(({ about }) => about)).toContainEqual(
      expect.objectContaining({ kind: 'swap.proposed', applies: false }),
    );
  });

  it('tells the proposer of a swap that accepting another one closes, but who accepted', async () => {
    const { h, give } = await swapping();
    const robins = await h.inIt((tx) =>
      tx
        .select({ id: assignments.id })
        .from(assignments)
        .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
        .where(and(eq(assignments.memberId, h.robin), gte(occurrences.date, '2026-10-15'))),
    );
    const [first, second] = robins;
    if (!first || !second) throw new Error('Robin has too little left');
    // Alex offers Robin a task; Robin asks Alex twice for that same task, in two trades.
    const propose = async (
      context: HouseholdContext,
      input: { from: string; give: string; to: string; take?: string },
    ) => {
      const proposed = await proposeSwap(context, input);
      if (!proposed.ok) throw new Error(proposed.error);
      h.clock.advance({ minutes: 1 });
      return proposed.swapId;
    };
    await propose(h.adult, { from: h.alex, give: give.id, to: h.robin });
    await propose(h.head, { from: h.robin, give: first.id, to: h.alex, take: give.id });
    const accepted = await propose(h.head, {
      from: h.robin,
      give: second.id,
      to: h.alex,
      take: give.id,
    });
    expect(await answerSwap(h.adult, { swap: accepted, accept: true })).toEqual({ ok: true });
    // Robin's other trade no longer applies, which Robin is told. Alex's own offer closed by their
    // own answer, which tells nobody.
    const answers = (await swaps(h)).filter((n) => n.at === '2026-10-14T08:03:00.000Z');
    expect(answers.map(({ to, kind }) => `${to} ${kind}`).sort()).toEqual([
      'Robin swap.accepted',
      'Robin swap.closed',
    ]);
    // Each member a closed swap was proposed to is told nothing new, but its entry says so.
    const offered = async (context: HouseholdContext) => {
      const list = await listed(context);
      if (!list.ok) throw new Error(list.error);
      return list.notifications.flatMap(({ about }) =>
        about.kind === 'swap.proposed' ? [about.applies] : [],
      );
    };
    expect(await offered(h.head)).toEqual([false]);
    expect(await offered(h.adult)).toEqual([true, false]);
  });

  it('closes the swaps of a member who leaves, telling nobody (ADR-0018 §8)', async () => {
    const { h, give, take } = await swapping();
    // Robin offers Alex a task, and Alex offers Robin one; then Alex leaves.
    const toAlex = await proposeSwap(h.head, { from: h.robin, give: take.id, to: h.alex });
    const toRobin = await proposeSwap(h.adult, { from: h.alex, give: give.id, to: h.robin });
    if (!toAlex.ok || !toRobin.ok) throw new Error('A swap isn’t proposed');
    h.clock.advance({ minutes: 1 });
    expect(await leaveHousehold(h.adult, { shownAs: 'former member' })).toEqual({ ok: true });
    expect((await swaps(h)).map(({ to, kind }) => `${to} ${kind}`)).toEqual([
      'Alex swap.proposed',
      'Robin swap.proposed',
    ]);
    // Robin's entry of Alex's offer says it no longer applies, when Robin opens it.
    expect(await listed(h.head)).toMatchObject({
      notifications: [
        { about: { kind: 'membership.ended' } },
        { about: { kind: 'swap.proposed', applies: false } },
        {},
        {},
      ],
    });
  });

  it('tells the proposer of a swap made to a member a head removes, but that head', async () => {
    const { h, give, take } = await swapping();
    const kim = await withKim(h);
    // Alex and Robin each offer Kim a task; then Robin removes Kim.
    const fromAlex = await proposeSwap(h.adult, { from: h.alex, give: give.id, to: kim });
    const fromRobin = await proposeSwap(h.head, { from: h.robin, give: take.id, to: kim });
    if (!fromAlex.ok || !fromRobin.ok) throw new Error('A swap isn’t proposed');
    h.clock.advance({ minutes: 1 });
    const removing = { ...h.head, recentSignIn: true };
    expect(await removeMember(removing, { member: kim })).toEqual({ ok: true });
    const closed = (await swaps(h)).filter(({ kind }) => kind === 'swap.closed');
    expect(closed.map(({ to }) => to)).toEqual(['Alex']);
    // It names only the task offered: never who was on the other side, nor why (ADR-0018 §8).
    const list = await listed(h.adult);
    if (!list.ok) throw new Error(list.error);
    const [told] = list.notifications.map(({ about }) => about);
    expect(told).toMatchObject({ kind: 'swap.closed', give: { name: give.task } });
    expect(told).not.toHaveProperty('member');
  });

  it('tells nobody of a swap whose week was over as a head removes its member (ADR-0002 §5)', async () => {
    const { h, give } = await swapping();
    const kim = await withKim(h);
    const proposed = await proposeSwap(h.adult, { from: h.alex, give: give.id, to: kim });
    expect(proposed.ok).toBe(true);
    // Monday after the week.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-19T08:00:00Z')));
    const removing = { ...h.head, recentSignIn: true };
    expect(await removeMember(removing, { member: kim })).toEqual({ ok: true });
    expect((await swaps(h)).map(({ kind }) => kind)).toEqual(['swap.proposed']);
  });

  it('names a member who has since left as the household’s history does (ADR-0012 §6)', async () => {
    const { h, give } = await swapping();
    await proposeSwap(h.adult, { from: h.alex, give: give.id, to: h.robin });
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ leftAt: new Date('2026-10-14T09:00:00Z'), accountId: null, showsName: false })
        .where(eq(members.id, h.alex)),
    );
    expect(await listed(h.head)).toMatchObject({
      notifications: [{ about: { kind: 'swap.proposed', member: null } }, {}, {}],
    });
  });
});

describe('a changed plan (ADR-0014 §2, §4, ADR-0006 §5, clarifications)', () => {
  /** The plan for `week` published, on its Wednesday, 10:00 in Brussels. */
  const underWay = async (h: PlannedHousehold) => {
    await draftPlan(h.scheduler, { week });
    await publishPlan(h.scheduler, { week });
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-14T08:00:00Z')));
  };

  /** `memberId`'s open assignments from Wednesday on, soonest first. */
  const openOf = (h: PlannedHousehold, memberId: string) =>
    h.inIt((tx) =>
      tx
        .select({ id: assignments.id, version: assignments.version })
        .from(assignments)
        .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
        .where(
          and(
            eq(assignments.memberId, memberId),
            eq(occurrences.status, 'open'),
            gte(occurrences.date, '2026-10-14'),
          ),
        )
        .orderBy(asc(occurrences.date)),
    );

  /** A head moves assignment `row` to `memberId`. */
  const move = async (
    h: PlannedHousehold,
    row: { id: string; version: number },
    memberId: string,
  ) => {
    const [current] = await h.inIt((tx) =>
      tx
        .select({ version: assignments.version })
        .from(assignments)
        .where(eq(assignments.id, row.id)),
    );
    const result = await moveAssignment(h.head, {
      assignment: row.id,
      version: current?.version ?? row.version,
      member: memberId,
    });
    expect(result).toEqual({ ok: true });
  };

  /** The household's plan changes: for whom, when, when they push, and how many tasks. */
  const changes = (h: PlannedHousehold) =>
    h.inIt(async (tx) => {
      const rows = await tx
        .select({
          to: members.name,
          at: notifications.at,
          pushAfter: notifications.pushAfter,
          emailAfter: notifications.emailAfter,
          changed: notifications.changed,
        })
        .from(notifications)
        .innerJoin(members, eq(members.id, notifications.memberId))
        .where(eq(notifications.kind, 'plan.changed'))
        .orderBy(asc(notifications.at), asc(members.name));
      return rows.map(({ to, at, pushAfter, emailAfter, changed }) => ({
        to,
        at: at.toISOString(),
        pushAfter: pushAfter?.toISOString(),
        emailAfter: emailAfter?.toISOString(),
        count: changed?.length,
      }));
    });

  it('tells both members of a head’s move, never the head', async () => {
    const h = await household();
    const kim = await withKim(h);
    await underWay(h);
    const [dishes] = await openOf(h, h.alex);
    if (!dishes) throw new Error('Alex has nothing left');
    await move(h, dishes, kim);
    // In the list at once; pushed, or e-mailed, once the 5 minutes are over.
    const at = '2026-10-14T08:00:00.000Z';
    const due = '2026-10-14T08:05:00.000Z';
    expect(await changes(h)).toEqual([
      { to: 'Alex', at, pushAfter: due, emailAfter: due, count: 1 },
      { to: 'Kim', at, pushAfter: due, emailAfter: due, count: 1 },
    ]);
    expect(await listed(h.adult)).toMatchObject({
      notifications: [
        {
          about: {
            kind: 'plan.changed',
            count: 1,
            week: {
              first: Temporal.PlainDate.from(week),
              last: Temporal.PlainDate.from('2026-10-18'),
            },
          },
        },
        {},
      ],
    });
  });

  it('tells nobody of a move in a draft, which only heads see (ADR-0006 §2)', async () => {
    const h = await household();
    await draftPlan(h.scheduler, { week });
    const plan = await h.plan(week);
    const row = plan?.rows.find((r) => r.member === 'Alex');
    const [stored] = await h.inIt((tx) =>
      tx
        .select({ id: assignments.id, version: assignments.version })
        .from(assignments)
        .where(eq(assignments.occurrenceId, row?.occurrence ?? '')),
    );
    if (!stored) throw new Error('Alex has nothing');
    await move(h, stored, h.robin);
    expect(await changes(h)).toEqual([]);
  });

  it('gathers the changes of 5 minutes into one, counting the net change (clarification)', async () => {
    const h = await household();
    await h.task('Vacuum', 30, 'daily', '2026-10-08');
    const kim = await withKim(h);
    await underWay(h);
    const [first, second] = await openOf(h, h.alex);
    if (!first || !second) throw new Error('Alex has too little left');
    const at = '2026-10-14T08:00:00.000Z';
    const due = '2026-10-14T08:05:00.000Z';
    await move(h, first, kim);
    h.clock.advance({ minutes: 2 });
    await move(h, second, kim);
    expect(await changes(h)).toEqual([
      { to: 'Alex', at, pushAfter: due, emailAfter: due, count: 2 },
      { to: 'Kim', at, pushAfter: due, emailAfter: due, count: 2 },
    ]);
    // Given back within them, it comes to nothing, and so does a notification of nothing.
    h.clock.advance({ minutes: 1 });
    await move(h, first, h.alex);
    expect((await changes(h)).map(({ count }) => count)).toEqual([1, 1]);
    h.clock.advance({ minutes: 1 });
    await move(h, second, h.alex);
    expect(await changes(h)).toEqual([]);
    // A change after them starts a notification of its own.
    h.clock.advance({ minutes: 2 });
    await move(h, first, kim);
    const later = '2026-10-14T08:06:00.000Z';
    const laterDue = '2026-10-14T08:11:00.000Z';
    expect(await changes(h)).toEqual([
      { to: 'Alex', at: later, pushAfter: laterDue, emailAfter: laterDue, count: 1 },
      { to: 'Kim', at: later, pushAfter: laterDue, emailAfter: laterDue, count: 1 },
    ]);
  });

  it('gathers changes to this week’s plan and next week’s into one, linked to the first', async () => {
    const h = await household();
    await underWay(h);
    const next = '2026-10-19';
    await draftPlan(h.scheduler, { week: next });
    await publishPlan(h.scheduler, { week: next });
    const robins = await h.inIt((tx) =>
      tx
        .select({ id: assignments.id, version: assignments.version, week: plans.weekStart })
        .from(assignments)
        .innerJoin(plans, eq(plans.id, assignments.planId))
        .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
        .where(
          and(
            eq(assignments.memberId, h.robin),
            eq(occurrences.status, 'open'),
            gte(occurrences.date, '2026-10-14'),
          ),
        ),
    );
    const later = robins.find((row) => row.week === next);
    const sooner = robins.find((row) => row.week === week);
    if (!later || !sooner) throw new Error('Robin has nothing to move in one of the weeks');
    // A head moves one of next week's, then one of this week's: one notification, of both.
    await move(h, later, h.alex);
    h.clock.advance({ minutes: 1 });
    await move(h, sooner, h.alex);
    expect((await changes(h)).map(({ to, count }) => ({ to, count }))).toEqual([
      { to: 'Alex', count: 2 },
    ]);
    const weeks = await h.inIt((tx) =>
      tx
        .select({ week: notifications.week })
        .from(notifications)
        .where(eq(notifications.kind, 'plan.changed')),
    );
    expect(weeks).toEqual([{ week }]);
  });

  it('gathers a removal’s re-allocation in both published weeks into one, linked to the first', async () => {
    const h = await household();
    await withKim(h);
    await h.share(h.robin, 0);
    await underWay(h);
    const next = '2026-10-19';
    await draftPlan(h.scheduler, { week: next });
    await publishPlan(h.scheduler, { week: next });
    /** Who has each of the open assignments, and in which week. */
    const open = () =>
      h.inIt((tx) =>
        tx
          .select({ id: assignments.id, member: assignments.memberId, week: plans.weekStart })
          .from(assignments)
          .innerJoin(plans, eq(plans.id, assignments.planId))
          .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
          .where(eq(occurrences.status, 'open')),
      );
    const alexs = (await open()).filter(({ member }) => member === h.alex);
    expect(new Set(alexs.map(({ week: w }) => w))).toEqual(new Set([week, next]));
    const removing = { ...h.head, recentSignIn: true };
    expect(await removeMember(removing, { member: h.alex })).toEqual({ ok: true });
    const theirs = new Set(alexs.map(({ id }) => id));
    const toKim = (await open()).filter(
      // Those of days gone by go to nobody (ADR-0038 §2).
      ({ id, member }) => theirs.has(id) && member !== h.robin && member !== null,
    );
    expect((await changes(h)).map(({ to, count }) => ({ to, count }))).toEqual([
      { to: 'Kim', count: toKim.length },
    ]);
    const weeks = await h.inIt((tx) =>
      tx
        .select({ week: notifications.week })
        .from(notifications)
        .where(eq(notifications.kind, 'plan.changed')),
    );
    expect(weeks).toEqual([{ week }]);
  });

  it('lets a head’s own move undo a change they were told of, but never be news', async () => {
    const h = await household();
    await underWay(h);
    const [own] = await openOf(h, h.robin);
    const [given] = await openOf(h, h.alex);
    if (!own || !given) throw new Error('Not both have a task left');
    // Alex can't for the rest of the week, so Robin gets their tasks.
    await reportUnavailable(h.adult, { member: h.alex, lastDay: '2026-10-18' });
    const [told] = await changes(h);
    if (!told?.count) throw new Error('Robin isn’t told');
    // Robin passes one of those on, then one of their own: only the first counts for them.
    h.clock.advance({ minutes: 1 });
    await move(h, given, h.alex);
    await move(h, own, h.alex);
    expect((await changes(h)).map(({ to, count }) => ({ to, count }))).toEqual([
      ...(told.count > 1 ? [{ to: 'Robin', count: told.count - 1 }] : []),
      { to: 'Alex', count: 2 },
    ]);
  });

  it('tells whoever gets a task when someone can’t today, never who said so (ADR-0005 §3)', async () => {
    const h = await household();
    await underWay(h);
    // Alex can't for the rest of the week; a daily task of a day gone by stays (ADR-0038 §2).
    const plan = await h.plan(week);
    const left =
      plan?.rows.filter(
        (r) => r.member === 'Alex' && r.status === 'open' && r.date >= '2026-10-14',
      ) ?? [];
    expect(await reportUnavailable(h.adult, { member: h.alex, lastDay: '2026-10-18' })).toEqual({
      ok: true,
    });
    expect((await changes(h)).map(({ to, count }) => ({ to, count }))).toEqual([
      { to: 'Robin', count: left.length },
    ]);
  });

  it('tells nobody when a member leaves, not even whoever gets their tasks (ADR-0018 §8)', async () => {
    const h = await household();
    await underWay(h);
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
    const plan = await h.plan(week);
    expect(plan?.rows.filter((r) => r.date === '2026-10-14').map((r) => r.member)).toEqual([
      'Robin',
    ]);
    expect(await changes(h)).toEqual([]);
  });

  it('tells whoever gets a task when a head removes a member, but the head (ADR-0005 §4)', async () => {
    const h = await household();
    await withKim(h);
    await h.share(h.robin, 0);
    await underWay(h);
    const removing = { ...h.head, recentSignIn: true };
    expect(await removeMember(removing, { member: h.alex })).toEqual({ ok: true });
    const told = await changes(h);
    expect(told.map(({ to }) => to)).toEqual(['Kim']);
  });

  it('tells whoever a one-off added after publishing goes to, but who added it (ADR-0006 §3)', async () => {
    const h = await household();
    await h.share(h.robin, 0);
    await underWay(h);
    const shelf = { name: 'Fix the shelf', duration: 30, date: '2026-10-15', onMiss: 'roll over' };
    expect(await addOneOff(h.adult, shelf)).toMatchObject({ ok: true });
    expect(await changes(h)).toEqual([]);
    expect(await addOneOff(h.head, { ...shelf, name: 'Oil the hinge' })).toMatchObject({
      ok: true,
    });
    expect((await changes(h)).map(({ to, count }) => ({ to, count }))).toEqual([
      { to: 'Alex', count: 1 },
    ]);
  });
});

describe('a member no longer in the household (ADR-0014 §2, ADR-0018 §8, clarifications)', () => {
  /** The plan for `week` published, on its Wednesday, so that its members have history. */
  const underWay = async (h: PlannedHousehold) => {
    await draftPlan(h.scheduler, { week });
    await publishPlan(h.scheduler, { week });
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-14T08:00:00Z')));
  };

  /** The household's notices that a member is no longer in it, with their push and e-mail. */
  const ended = (h: PlannedHousehold) =>
    h.inIt((tx) =>
      tx
        .select({
          to: members.name,
          push: notifications.pushAfter,
          email: notifications.emailAfter,
        })
        .from(notifications)
        .innerJoin(members, eq(members.id, notifications.memberId))
        .where(eq(notifications.kind, 'membership.ended'))
        .orderBy(asc(members.name)),
    );

  it('tells the heads, in their lists only, naming the member as they chose', async () => {
    const h = await household();
    await underWay(h);
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
    // Never pushed or e-mailed, so that leaving stays quiet.
    expect(await ended(h)).toEqual([{ to: 'Robin', push: null, email: null }]);
    expect(await listed(h.head)).toMatchObject({
      notifications: [{ about: { kind: 'membership.ended', member: 'Alex' } }, {}, {}],
    });
  });

  it('names a member who left as "a former member", or whose profile went with nothing to keep', async () => {
    const shownAsFormer = await household();
    await underWay(shownAsFormer);
    await leaveHousehold(shownAsFormer.adult, { shownAs: 'former member' });
    expect(await listed(shownAsFormer.head)).toMatchObject({
      notifications: [{ about: { kind: 'membership.ended', member: null } }, {}, {}],
    });
    // Before any plan, Alex has no history, so their profile goes as they leave.
    const gone = await household();
    await leaveHousehold(gone.adult, { shownAs: 'name' });
    expect(await listed(gone.head)).toMatchObject({
      notifications: [{ about: { kind: 'membership.ended', member: null } }],
    });
  });

  it('tells the other heads when a head leaves, in their lists only', async () => {
    const h = await household();
    await underWay(h);
    await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
    expect(await leaveHousehold(h.head, { shownAs: 'name' })).toEqual({ ok: true });
    expect(await ended(h)).toEqual([{ to: 'Alex', push: null, email: null }]);
    const named = await h.inIt((tx) =>
      tx.select().from(notifications).where(eq(notifications.kind, 'head.named')),
    );
    expect(named).toEqual([]);
  });

  it('tells whoever takes the role as the last head leaves, named or by the rule', async () => {
    for (const successor of ['alex', '']) {
      const h = await household();
      await underWay(h);
      const leaving = { shownAs: 'name', successor: successor && h.alex, expected: h.alex };
      expect(await leaveHousehold(h.head, leaving)).toEqual({ ok: true });
      expect(await ended(h)).toEqual([{ to: 'Alex', push: null, email: null }]);
    }
  });

  it('tells the adult the last head named head, by push with the fallback', async () => {
    const h = await household();
    await underWay(h);
    expect(await leaveHousehold(h.head, { shownAs: 'name', successor: h.alex })).toEqual({
      ok: true,
    });
    const named = await h.inIt((tx) =>
      tx
        .select({
          to: notifications.memberId,
          push: notifications.pushAfter,
          email: notifications.emailAfter,
        })
        .from(notifications)
        .where(eq(notifications.kind, 'head.named')),
    );
    const due = new Date('2026-10-14T08:00:00Z');
    expect(named).toEqual([{ to: h.alex, push: due, email: due }]);
    const alexs = { ...h.adult, member: { ...h.adult.member, role: 'head' as const } };
    const result = await listed(alexs);
    if (!result.ok) throw new Error(result.error);
    expect(result.notifications.map(({ about }) => about.kind)).toContain('head.named');
  });

  it('tells nobody that they are head when the role passes by the rule, who isn’t asked', async () => {
    const h = await household();
    await underWay(h);
    expect(await leaveHousehold(h.head, { shownAs: 'name', expected: h.alex })).toEqual({
      ok: true,
    });
    const named = await h.inIt((tx) =>
      tx.select().from(notifications).where(eq(notifications.kind, 'head.named')),
    );
    expect(named).toEqual([]);
  });

  it('tells nobody when leaving closes the household', async () => {
    const h = await household();
    await h.inIt((tx) => tx.update(members).set({ accountId: null }).where(eq(members.id, h.alex)));
    expect(await leaveHousehold(h.head, { shownAs: 'name', expected: 'closes' })).toEqual({
      ok: true,
      closed: true,
    });
    expect(await ended(h)).toEqual([]);
  });

  it('tells nobody when the household’s only head removes a member', async () => {
    const h = await household();
    const kim = await withKim(h);
    await underWay(h);
    const removing = { ...h.head, recentSignIn: true };
    expect(await removeMember(removing, { member: kim })).toEqual({ ok: true });
    expect(await ended(h)).toEqual([]);
  });

  it('tells the other heads of a member a head removes, but that head, never how it ended', async () => {
    const h = await household();
    const kim = await withKim(h);
    await makeHead(h, h.alex);
    await underWay(h);
    const removing = { ...h.head, recentSignIn: true };
    expect(await removeMember(removing, { member: kim })).toEqual({ ok: true });
    expect(await ended(h)).toEqual([{ to: 'Alex', push: null, email: null }]);
    const alexs = { ...h.adult, member: { ...h.adult.member, role: 'head' as const } };
    // Alex's own plan changed too, as Kim's work went to them (§2, clarification).
    const said = async () => {
      const list = await listed(alexs);
      if (!list.ok) throw new Error(list.error);
      return list.notifications
        .map(({ about }) => about)
        .filter(({ kind }) => kind === 'membership.ended');
    };
    // Shown as "Former member" until Kim chooses otherwise, which applies to what was said.
    expect(await said()).toEqual([{ kind: 'membership.ended', member: null }]);
    await h.inIt((tx) => tx.update(members).set({ showsName: true }).where(eq(members.id, kim)));
    expect(await said()).toEqual([{ kind: 'membership.ended', member: 'Kim' }]);
  });
});

describe('deleteExpiredNotifications (ADR-0014 §7, ADR-0012 §5)', () => {
  it('deletes those older than 90 days, in every household, and keeps the rest', async () => {
    const [h, other] = [await household(), await household()];
    await draftPlan(h.scheduler, { week });
    await draftPlan(other.scheduler, { week });
    h.clock.advance({ hours: 24 });
    await publishPlan(h.scheduler, { week });
    const at = (days: number) => ({
      db,
      clock: { now: () => Temporal.Instant.from(now).add({ hours: days * 24 }) },
      logger: recordingLogger(),
    });

    await deleteExpiredNotifications(at(90));
    expect(await kept(h)).toHaveLength(3);
    await deleteExpiredNotifications(at(90.5));
    expect((await kept(h)).map((n) => n.kind)).toEqual(['plan.published', 'plan.published']);
    expect(await kept(other)).toEqual([]);
    await deleteExpiredNotifications(at(91.5));
    expect(await kept(h)).toEqual([]);
  });

  it('deletes them in a household still in setup too, where a member may leave', async () => {
    const h = await household();
    await h.inIt((tx) => tx.update(households).set({ firstPlanWeek: null }));
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
    const at = (days: number) => ({
      db,
      logger: recordingLogger(),
      clock: { now: () => Temporal.Instant.from(now).add({ hours: days * 24 }) },
    });
    await deleteExpiredNotifications(at(89.5));
    expect((await kept(h)).map((n) => n.kind)).toEqual(['membership.ended']);
    await deleteExpiredNotifications(at(90.5));
    expect(await kept(h)).toEqual([]);
  });

  it('goes on to the others after an error in one household, logs it, and fails at the end (CODE-3)', async () => {
    const [one, two, three] = [await household(), await household(), await household()];
    for (const h of [one, two, three]) await draftPlan(h.scheduler, { week });
    // Whichever comes first, one that fails comes before another.
    const failing = [one.householdId, two.householdId];
    await owner.execute(
      sql.raw(`
        create function refuse_deletion() returns trigger language plpgsql as $$ begin
          if old.household_id in ('${failing.join("', '")}') then raise 'Not deleted.'; end if;
          return old;
        end $$;
        create trigger refuse_deletion before delete on notifications
          for each row execute function refuse_deletion();`),
    );
    const logger = recordingLogger();
    const clock = { now: () => Temporal.Instant.from(now).add({ hours: 91 * 24 }) };
    try {
      await expect(deleteExpiredNotifications({ db, clock, logger })).rejects.toThrow(
        /^expired-notifications\.failed: 2 of \d+ households$/,
      );
    } finally {
      await owner.execute(sql`drop function refuse_deletion cascade`);
    }
    expect(await kept(three)).toEqual([]);
    expect(await kept(one)).toHaveLength(1);
    expect(logger.lines.map(({ level, event }) => [level, event])).toEqual([
      ['error', 'expired-notifications.failed'],
      ['error', 'expired-notifications.failed'],
    ]);
    expect(new Set(logger.lines.map(({ fields }) => fields.household))).toEqual(new Set(failing));
  });
});

describe('householdNotifications (ADR-0014 §7, clarification)', () => {
  it('lists the member’s own, newest first, with the day they came and the plan’s week', async () => {
    const h = await household();
    await draftPlan(h.scheduler, { week });
    // Published on Sunday, and read on Monday.
    h.clock.advance({ hours: 72 });
    await publishPlan(h.scheduler, { week });
    h.clock.advance({ hours: 24 });
    const days = {
      first: Temporal.PlainDate.from(week),
      last: Temporal.PlainDate.from('2026-10-18'),
    };
    expect(await listed(h.head)).toEqual({
      ok: true,
      household: 'Ash Lane',
      notifications: [
        {
          id: expect.any(String) as string,
          about: { kind: 'plan.published', week: days },
          day: Temporal.PlainDate.from('2026-10-11'),
          when: 'yesterday',
        },
        {
          id: expect.any(String) as string,
          about: { kind: 'plan.drafted', week: days },
          day: Temporal.PlainDate.from('2026-10-08'),
          when: 'some-days-ago',
        },
      ],
    });
    // Alex, no head, hears of the published plan only.
    expect(await listed(h.adult)).toMatchObject({
      ok: true,
      notifications: [{ about: { kind: 'plan.published', week: days }, when: 'yesterday' }],
    });
  });

  it('says the day in the household’s time zone', async () => {
    const h = await household({ timeZone: 'Europe/Helsinki', country: 'FI' });
    // At 22:00 UTC on Thursday 8 October, it is Friday the 9th in Helsinki.
    h.clock.advance({ hours: 14 });
    await draftPlan(h.scheduler, { week });
    expect(await listed(h.head)).toMatchObject({
      notifications: [{ day: Temporal.PlainDate.from('2026-10-09'), when: 'today' }],
    });
  });

  it('gives nobody else’s, nor any from another household (TEST-4)', async () => {
    const [h, other] = [await household(), await household()];
    await draftPlan(h.scheduler, { week });
    await draftPlan(other.scheduler, { week });
    expect(await listed(h.adult)).toEqual({
      ok: true,
      household: 'Ash Lane',
      notifications: [],
    });
    expect(await listed({ ...h.head, householdId: other.householdId })).toMatchObject({
      ok: true,
      notifications: [],
    });
  });

  it('is for members with an account only, who are the ones told (ADR-0017 §2)', async () => {
    const h = await household();
    const profile = { ...h.adult.member, hasAccount: false };
    expect(await listed({ ...h.adult, member: profile })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
  });
});
