import { assignments, members, occurrences, plans, tasks, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reportUnavailable } from '../availability/unavailability';
import { completeOccurrence } from '../completions/complete-occurrence';
import { leaveHousehold } from '../households/leave';
import { draftPlan } from './draft-plan';
import { publishPlan } from './publish-plan';
import { answerSwap, proposeSwap } from './swaps';
import { plannedHousehold, type PlannedHousehold } from './testing';

// Nobody gets a task that comes once a week three times in a row (ADR-0040 §1), on a real database
// with a clock the tests set (TEST-11). Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const [week1, week2, week3] = ['2026-10-12', '2026-10-19', '2026-10-26'] as const;
const reason = 'someone else had it twice';

/** Robin and Alex, with Robin so far behind that every task goes to Robin but for a rule. */
const household = async (on = true) => {
  const h = await plannedHousehold(db, { released: { 'not-three-times': on } });
  await h.correction(h.robin, -5000);
  return h;
};

/** Moves the clock, which only goes forward, to `day` at 10:00 in Brussels. */
const on = (h: PlannedHousehold, day: string) => {
  h.clock.advance(
    h.clock.now().until(Temporal.ZonedDateTime.from(`${day}T10:00[Europe/Brussels]`).toInstant()),
  );
};

const drafted = async (h: PlannedHousehold, week: string) => {
  const result = await draftPlan(h.scheduler, { week });
  if (!result.ok || !result.planned) throw new Error('Not drafted');
};

/** Publishes a plan of `week` in which `member` has `task`, or nobody. */
const had = async (h: PlannedHousehold, week: string, member: string | null, task = 'Vacuum') => {
  await drafted(h, week);
  await h.inIt((tx) =>
    tx
      .update(assignments)
      .set(
        member === null
          ? { memberId: null, cost: null, reason: null, unassignedCause: 'nobody eligible' }
          : { memberId: member, cost: 30, reason: 'lowest relative load' },
      )
      .where(
        and(
          inArray(
            assignments.planId,
            tx.select({ id: plans.id }).from(plans).where(eq(plans.weekStart, week)),
          ),
          inArray(
            assignments.occurrenceId,
            tx
              .select({ id: occurrences.id })
              .from(occurrences)
              .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
              .where(eq(tasks.name, task)),
          ),
        ),
      ),
  );
  await publishPlan(h.scheduler, { week });
};

/** Who has `task` in the plan of `week`, and why, by date. */
const whoHas = async (h: PlannedHousehold, week: string, task = 'Vacuum') =>
  ((await h.plan(week))?.rows ?? [])
    .filter((row) => row.task === task)
    .map((row) => [row.member, row.reason]);

/** Adds Sam, an adult who joined before any plan, and gives their id. */
const withSam = async (h: PlannedHousehold) => {
  const joinedAt = new Date('2026-10-01T00:00:00Z');
  const sam = { householdId: h.householdId, name: 'Sam', role: 'adult' as const, joinedAt };
  const [row] = await h.inIt((tx) => tx.insert(members).values(sam).returning({ id: members.id }));
  if (!row) throw new Error('No Sam');
  return row.id;
};

/** Robin does Laundry, open in the plan of `week`, on `day`. */
const done = async (h: PlannedHousehold, week: string, day: string) => {
  on(h, day);
  const row = (await h.plan(week))?.rows.find(({ status }) => status === 'open');
  const result = await completeOccurrence(h.head, { occurrence: row?.occurrence });
  expect(result).toMatchObject({ ok: true });
};

describe('drafting a plan (ADR-0040 §1)', () => {
  it('gives a weekly task to someone else after two times, and says why', async () => {
    const h = await household();
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await had(h, week1, h.robin);
    await drafted(h, week2);
    expect(await whoHas(h, week2)).toEqual([['Robin', expect.not.stringMatching(reason)]]);
    await publishPlan(h.scheduler, { week: week2 });
    await drafted(h, week3);
    expect(await whoHas(h, week3)).toEqual([['Alex', reason]]);
  });

  it('changes nothing until it is released (CODE-20)', async () => {
    const h = await household(false);
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await had(h, week1, h.robin);
    await had(h, week2, h.robin);
    await drafted(h, week3);
    expect(await whoHas(h, week3)).toEqual([['Robin', expect.not.stringMatching(reason)]]);
  });

  it('counts who had it in the end, after a swap', async () => {
    const h = await household();
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await had(h, week1, h.robin);
    on(h, '2026-10-12');
    const [give] = await h.inIt((tx) => tx.select({ id: assignments.id }).from(assignments));
    const swap = await proposeSwap(h.head, { from: h.robin, give: give?.id, to: h.alex });
    if (!swap.ok) throw new Error(swap.error);
    expect(await answerSwap(h.adult, { swap: swap.swapId, accept: true })).toEqual({ ok: true });
    await had(h, week2, h.robin);
    await drafted(h, week3);
    expect(await whoHas(h, week3)).toEqual([['Robin', expect.not.stringMatching(reason)]]);
  });

  it('counts a time nobody had it, so nobody had it the last two times', async () => {
    const h = await household();
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await had(h, week1, h.robin);
    await had(h, week2, null);
    await drafted(h, week3);
    expect(await whoHas(h, week3)).toEqual([['Robin', expect.not.stringMatching(reason)]]);
  });

  it('counts the last two plans it was in, for a monthly task', async () => {
    const h = await household();
    await h.task('Oven', 30, 'monthly', '2026-10-14');
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await had(h, week1, h.robin, 'Oven');
    // A plan without it in between.
    await had(h, week2, h.alex);
    await had(h, '2026-11-09', h.robin, 'Oven');
    await drafted(h, '2026-12-14');
    expect(await whoHas(h, '2026-12-14', 'Oven')).toEqual([['Alex', reason]]);
  });

  it('leaves a task that comes more often in the week to the points', async () => {
    const h = await household();
    await h.task('Dishes', 30, 'daily', '2026-10-12');
    await had(h, week1, h.robin, 'Dishes');
    await had(h, week2, h.robin, 'Dishes');
    await drafted(h, week3);
    expect(new Set((await whoHas(h, week3, 'Dishes')).map(([name]) => name))).toEqual(
      new Set(['Robin']),
    );
  });

  it('doesn’t count a plan that held only what was done before its week (ADR-0002 §2)', async () => {
    const h = await household();
    await h.sinceLastDone('Laundry', 30, { count: 14, unit: 'days' }, '2026-10-13');
    await had(h, week1, h.robin, 'Laundry');
    await done(h, week1, '2026-10-13');
    await had(h, week3, h.robin, 'Laundry');
    // The next plan gives it to Alex, as Robin had it twice, but Robin still does it before.
    on(h, '2026-10-31');
    await drafted(h, '2026-11-02');
    expect(await whoHas(h, '2026-11-02', 'Laundry')).toEqual([['Alex', reason]]);
    await done(h, week3, '2026-10-31');
    await publishPlan(h.scheduler, { week: '2026-11-02' });
    await drafted(h, '2026-11-09');
    expect(await whoHas(h, '2026-11-09', 'Laundry')).toEqual([['Alex', reason]]);
  });
});

describe('a plan already made (ADR-0040 §1, ADR-0006 §3)', () => {
  it('gives what someone can’t do to someone who didn’t have it the last two times', async () => {
    for (const released of [true, false]) {
      const h = await household(released);
      await withSam(h);
      await h.task('Vacuum', 30, 'weekly', '2026-10-14');
      await had(h, week1, h.robin);
      await had(h, week2, h.robin);
      await had(h, week3, h.alex);
      on(h, week3);
      const report = { member: h.alex, lastDay: '2026-11-01' };
      expect(await reportUnavailable(h.adult, report)).toEqual({ ok: true });
      expect(await whoHas(h, week3)).toEqual([
        [released ? 'Sam' : 'Robin', 're-allocated: member unavailable'],
      ]);
    }
  });

  it('gives what a leaver had to someone who didn’t have it the last two times', async () => {
    const h = await household();
    await withSam(h);
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await had(h, week1, h.robin);
    await had(h, week2, h.robin);
    await had(h, week3, h.alex);
    on(h, week3);
    const leaving = { shownAs: 'former member' };
    expect(await leaveHousehold(h.adult, leaving)).toMatchObject({ ok: true });
    expect(await whoHas(h, week3)).toEqual([['Sam', 're-allocated: member unavailable']]);
  });

  it('gives the next time of a chore just done to someone else after two times', async () => {
    const h = await household();
    await h.sinceLastDone('Laundry', 30, { count: 7, unit: 'days' }, '2026-10-13');
    await had(h, week1, h.robin, 'Laundry');
    await done(h, week1, '2026-10-13');
    await had(h, week2, h.robin, 'Laundry');
    // Week 3 is planned while it is still to do, so holds it too, and gets the next one once it is
    // done: what was done before week 3 is no work of it, so this one comes once (ADR-0002 §2).
    on(h, '2026-10-24');
    await drafted(h, week3);
    await done(h, week2, '2026-10-24');
    const next = (await h.plan(week3))?.rows.filter(({ status }) => status === 'open');
    expect(next).toMatchObject([{ date: '2026-10-31', member: 'Alex', reason }]);
  });
});
