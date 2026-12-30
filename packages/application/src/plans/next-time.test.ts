import {
  assignments,
  awayPeriods,
  ledgerEntries,
  members,
  notifications,
  swaps,
  taskConstraints,
  tasks,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { undoCompletion } from '../completions/undo-completion';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { draftPlan } from './draft-plan';
import { closeDueOccurrences } from './closing';
import { moveAssignment } from './move-assignment';
import { publishPlan } from './publish-plan';
import { proposeSwap } from './swaps';
import { plannedHousehold, type PlannedHousehold } from './testing';

// The next time of a "since last done" task in plans already made (ADR-0004 §8, clarification of
// 2026-12-27; ADR-0006 §3), on a real database (TEST-11). Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const week1 = '2026-10-12';
const week2 = '2026-10-19';
const every = (count: number) => ({ count, unit: 'days' as const });

const drafted = async (h: PlannedHousehold, week: string) => {
  const result = await draftPlan(h.scheduler, { week });
  if (!result.ok || !result.planned) throw new Error('Not drafted');
};
const published = async (h: PlannedHousehold, week: string) => {
  await drafted(h, week);
  await publishPlan(h.scheduler, { week });
};
/** Moves the clock, which only goes forward, to `day` at 10:00 in Brussels. */
const on = (h: PlannedHousehold, day: string) => {
  h.clock.advance(
    h.clock.now().until(Temporal.ZonedDateTime.from(`${day}T10:00[Europe/Brussels]`).toInstant()),
  );
};
/** The dates of `task` in the plan of `week`, with their status. */
const times = async (h: PlannedHousehold, week: string, task = 'Laundry') =>
  ((await h.plan(week))?.rows ?? [])
    .filter((row) => row.task === task)
    .map((row) => `${row.date} ${row.status}`);
const rowOf = async (h: PlannedHousehold, week: string, date: string, task = 'Laundry') => {
  const row = (await h.plan(week))?.rows.find((r) => r.task === task && r.date === date);
  if (!row) throw new Error(`No ${task} on ${date}`);
  return row;
};
const done = async (h: PlannedHousehold, week: string, date: string, by = h.head) => {
  const { occurrence } = await rowOf(h, week, date);
  const result = await completeOccurrence(by, { occurrence });
  if (!result.ok) throw new Error(`Not done: ${result.error}`);
  return result.completionId;
};
const takenBack = async (h: PlannedHousehold, completion: string) => {
  expect(await undoCompletion(h.head, { completion })).toEqual({ ok: true });
};
/** Who was told their plan changed. */
const told = (h: PlannedHousehold) =>
  h.inIt(async (tx) =>
    (
      await tx
        .select({ member: notifications.memberId })
        .from(notifications)
        .where(eq(notifications.kind, 'plan.changed'))
    ).map(({ member }) => member),
  );

describe('a chore done in a week', () => {
  it('is in the same week’s plan again when it is due in it, given out on its own', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(3), '2026-10-13');
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    await published(h, week1);
    const others = (await h.plan(week1))?.rows.filter((row) => row.task === 'Dishes');
    on(h, '2026-10-13');
    await done(h, week1, '2026-10-13');
    expect(await times(h, week1)).toEqual(['2026-10-13 done', '2026-10-16 open']);
    expect((await h.plan(week1))?.rows.filter((row) => row.task === 'Dishes')).toEqual(others);
    const next = await rowOf(h, week1, '2026-10-16');
    expect(next).toMatchObject({ cost: 30, version: 1 });
    // The one after that is due next week.
    on(h, '2026-10-16');
    await done(h, week1, '2026-10-16');
    expect(await times(h, week1)).toEqual(['2026-10-13 done', '2026-10-16 done']);
    on(h, '2026-10-17');
    await drafted(h, week2);
    expect(await times(h, week2)).toEqual(['2026-10-19 open']);
  });

  it('is one at a time, in whatever order several are done and taken back in a day', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 10, every(2), week1);
    await published(h, week1);
    on(h, week1);
    const marked = new Map<string, string>();
    for (const date of [week1, '2026-10-14', '2026-10-15', '2026-10-16']) {
      marked.set(date, await done(h, week1, date));
    }
    const { length: ticked } = await times(h, week1);
    expect(ticked).toBe(5);
    for (const date of ['2026-10-14', week1, '2026-10-16']) {
      await takenBack(h, marked.get(date) ?? '');
      const open = (await times(h, week1)).filter((time) => time.endsWith('open'));
      // Monday's stays to do until the week ends, as the task was done that day again.
      const next = open.filter((time) => !time.startsWith(week1));
      expect(next).toHaveLength(1);
    }
    await takenBack(h, marked.get('2026-10-15') ?? '');
    expect(await times(h, week1)).toEqual([`${week1} open`]);
  });

  it('goes by the task’s rules, and tells whoever gets it, but not who did it', async () => {
    const h = await plannedHousehold(db);
    const task = await h.sinceLastDone('Laundry', 30, every(3), '2026-10-13');
    await h.inIt((tx) =>
      tx.insert(taskConstraints).values({
        householdId: h.householdId,
        taskId: task,
        memberId: h.robin,
        constraint: 'excluded',
      }),
    );
    await published(h, week1);
    on(h, '2026-10-13');
    const { occurrence } = await rowOf(h, week1, '2026-10-13');
    expect((await completeOccurrence(h.head, { occurrence, doers: [h.alex] })).ok).toBe(true);
    expect(await rowOf(h, week1, '2026-10-16')).toMatchObject({ member: 'Alex' });
    expect(await told(h)).toEqual([h.alex]);
    on(h, '2026-10-16');
    const second = await rowOf(h, week1, '2026-10-16');
    await completeOccurrence(h.adult, { occurrence: second.occurrence });
    expect(await told(h)).toEqual([h.alex]);
  });

  it('is a day later when it was done ahead and is due that day again', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(3), '2026-10-15');
    await published(h, week1);
    on(h, '2026-10-12');
    await done(h, week1, '2026-10-15');
    expect(await times(h, week1)).toEqual(['2026-10-15 done', '2026-10-16 open']);
    on(h, '2026-10-17');
    await drafted(h, week2);
    expect(await times(h, week2)).toEqual(['2026-10-16 open']);
  });

  it('waits for the days the household is away', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(3), '2026-10-13');
    await published(h, week1);
    await h.away('2026-10-15', '2026-10-16');
    on(h, '2026-10-13');
    await done(h, week1, '2026-10-13');
    expect(await times(h, week1)).toEqual(['2026-10-13 done', '2026-10-18 open']);
  });

  it('is one occurrence with that of next week’s draft, made while the household was to be away', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(3), '2026-10-13');
    await published(h, week1);
    on(h, '2026-10-13');
    // Due on Friday in the draft, as nobody is home up to then.
    await h.away('2026-10-13', '2026-10-15');
    await drafted(h, week2);
    expect(await times(h, week2)).toEqual(['2026-10-16 open']);
    await h.inIt((tx) => tx.delete(awayPeriods));
    await done(h, week1, '2026-10-13');
    expect(await times(h, week1)).toEqual(['2026-10-13 done', '2026-10-16 open']);
    expect(await times(h, week2)).toEqual(['2026-10-16 open']);
    expect(await h.occurrences()).toHaveLength(2);
  });

  it('comes back once when two mark it done at the same moment', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(3), '2026-10-13');
    await published(h, week1);
    on(h, '2026-10-13');
    const { occurrence } = await rowOf(h, week1, '2026-10-13');
    const both = await Promise.all([
      completeOccurrence(h.head, { occurrence }),
      completeOccurrence(h.adult, { occurrence }),
    ]);
    expect(both.filter(({ ok }) => ok)).toHaveLength(1);
    expect(await times(h, week1)).toEqual(['2026-10-13 done', '2026-10-16 open']);
  });

  it('follows its link: whoever has the one has the other', async () => {
    const h = await plannedHousehold(db);
    const laundry = await h.sinceLastDone('Laundry', 30, every(3), '2026-10-13');
    const fold = await h.sinceLastDone('Fold', 10, every(3), '2026-10-13');
    await h.inIt((tx) => tx.update(tasks).set({ linkedTo: fold }).where(eq(tasks.id, laundry)));
    await published(h, week1);
    on(h, '2026-10-13');
    await done(h, week1, '2026-10-13');
    const { member } = await rowOf(h, week1, '2026-10-16');
    const folding = await rowOf(h, week1, '2026-10-13', 'Fold');
    await completeOccurrence(h.head, { occurrence: folding.occurrence });
    expect(await rowOf(h, week1, '2026-10-16', 'Fold')).toMatchObject({ member, reason: 'linked' });
  });
});

describe('a chore done once next week has a plan', () => {
  it('is due again in its draft, which keeps what heads placed', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(7), '2026-10-14');
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await published(h, week1);
    on(h, '2026-10-17');
    await drafted(h, week2);
    expect(await times(h, week2)).toEqual(['2026-10-14 open']);
    // A head gives both to whoever doesn't have them.
    const placed = new Map<string, string>();
    for (const row of (await h.plan(week2))?.rows ?? []) {
      if (row.task === 'Vacuum' && row.date !== '2026-10-21') continue;
      const to = row.member === 'Robin' ? 'Alex' : 'Robin';
      placed.set(row.task, to);
      const moved = await moveAssignment(h.head, {
        assignment: await inPlan(h, week2, row.occurrence),
        version: 1,
        member: to === 'Robin' ? h.robin : h.alex,
      });
      expect(moved).toEqual({ ok: true });
    }
    const before = (await h.plan(week2))?.version ?? 0;
    await done(h, week1, '2026-10-14');
    expect(await times(h, week2)).toEqual(['2026-10-14 done', '2026-10-24 open']);
    const plan = await h.plan(week2);
    expect(plan).toMatchObject({ status: 'draft' });
    expect(plan?.version).toBeGreaterThan(before);
    for (const [task, member] of placed) {
      expect(plan?.rows.find((r) => r.task === task && r.date > '2026-10-19')).toMatchObject({
        member,
        reason: 'assigned by head',
      });
    }
    expect(await told(h)).toEqual([]);
  });

  it('is added to its published plan, where only the new one counts', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(3), '2026-10-14');
    await published(h, week1);
    on(h, '2026-10-17');
    await published(h, week2);
    on(h, '2026-10-18');
    await done(h, week1, '2026-10-14');
    expect(await times(h, week2)).toEqual(['2026-10-14 done', '2026-10-21 open']);
    on(h, '2026-10-21');
    await done(h, week2, '2026-10-21');
    on(h, '2026-10-26');
    await settlePlanWeek(h.scheduler, { week: week2 });
    const changes = await h.inIt((tx) =>
      tx
        .select({ change: ledgerEntries.change })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.week, week2)),
    );
    // Robin did its 30 points, of which Alex owes half.
    expect(changes.map(({ change }) => change).toSorted((a, b) => a - b)).toEqual([-15, 15]);
  });

  it('is carried over into a plan that was published early', async () => {
    const h = await plannedHousehold(db);
    await h.share(h.robin, 0);
    await h.sinceLastDone('Laundry', 30, every(3), '2026-10-13');
    await published(h, week1);
    on(h, '2026-10-13');
    await published(h, week2);
    await done(h, week1, '2026-10-13');
    expect(await times(h, week1)).toEqual(['2026-10-13 done', '2026-10-16 open']);
    expect(await times(h, week2)).toEqual(['2026-10-13 done', '2026-10-16 open']);
    // Whoever has it in both is told of one change.
    const news = await h.inIt((tx) =>
      tx
        .select({ changed: notifications.changed })
        .from(notifications)
        .where(eq(notifications.kind, 'plan.changed')),
    );
    expect(news.map(({ changed }) => changed?.length)).toEqual([1]);
  });
});

describe('the rest of a draft', () => {
  it('isn’t touched when the next time isn’t in its week, whoever joined since', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 60, every(60), '2026-10-13');
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    await published(h, week1);
    on(h, '2026-10-17');
    await drafted(h, week2);
    await join(h);
    const before = await h.plan(week2);
    const completion = await done(h, week1, '2026-10-13');
    const others = (plan: Awaited<ReturnType<typeof h.plan>>) =>
      plan?.rows.filter(({ task }) => task === 'Dishes');
    expect((await h.plan(week2))?.version).toBe(before?.version);
    expect(others(await h.plan(week2))).toEqual(others(before));
    await takenBack(h, completion);
    expect(await h.plan(week2)).toEqual(before);
  });

  it('stays as it is when the next time enters it, and when it leaves again', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 60, every(3), '2026-10-14');
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    await published(h, week1);
    on(h, '2026-10-17');
    await drafted(h, week2);
    await join(h);
    const others = async () => (await h.plan(week2))?.rows.filter(({ task }) => task === 'Dishes');
    const before = { dishes: await others(), version: (await h.plan(week2))?.version ?? 0 };
    const completion = await done(h, week1, '2026-10-14');
    expect(await times(h, week2)).toEqual(['2026-10-14 done', '2026-10-20 open']);
    expect(await others()).toEqual(before.dishes);
    const entered = (await h.plan(week2))?.version ?? 0;
    expect(entered).toBeGreaterThan(before.version);
    await takenBack(h, completion);
    expect(await times(h, week2)).toEqual(['2026-10-14 open']);
    expect(await others()).toEqual(before.dishes);
    // A head publishes the draft as it is now (ADR-0019 §5).
    expect((await h.plan(week2))?.version).toBeGreaterThan(entered);
  });
});

describe('taking back that a chore was done', () => {
  it('takes away the next one it brought, and the news of it', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(3), '2026-10-13');
    await published(h, week1);
    on(h, '2026-10-13');
    const before = await h.plan(week1);
    const completion = await done(h, week1, '2026-10-13');
    await takenBack(h, completion);
    expect(await h.plan(week1)).toEqual(before);
    expect(await h.occurrences()).toHaveLength(1);
    expect(await told(h)).toEqual([]);
    await done(h, week1, '2026-10-13');
    expect(await times(h, week1)).toEqual(['2026-10-13 done', '2026-10-16 open']);
  });

  it('puts it back in next week’s draft and published plan', async () => {
    for (const publish of [false, true]) {
      const h = await plannedHousehold(db);
      await h.sinceLastDone('Laundry', 30, every(3), '2026-10-13');
      await published(h, week1);
      on(h, '2026-10-16');
      const completion = await done(h, week1, '2026-10-13');
      await drafted(h, week2);
      if (publish) await publishPlan(h.scheduler, { week: week2 });
      expect(await times(h, week2)).toEqual(['2026-10-19 open']);
      await takenBack(h, completion);
      expect(await times(h, week1)).toEqual(['2026-10-13 open']);
      expect(await times(h, week2)).toEqual(['2026-10-13 open']);
      expect(await h.occurrences()).toHaveLength(1);
    }
  });

  it('closes an earlier one with its week, also when next week was planned before', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(3), '2026-10-13');
    await published(h, week1);
    on(h, '2026-10-13');
    const first = await done(h, week1, '2026-10-13');
    on(h, '2026-10-17');
    await done(h, week1, '2026-10-16');
    await published(h, week2);
    on(h, '2026-10-18');
    await takenBack(h, first);
    expect(await times(h, week1)).toEqual(['2026-10-13 open', '2026-10-16 done']);
    expect(await times(h, week2)).toEqual(['2026-10-20 open']);
    on(h, '2026-10-19');
    await closeDueOccurrences(h.scheduler);
    expect(await times(h, week1)).toEqual(['2026-10-13 missed', '2026-10-16 done']);
  });

  it('takes an earlier one out of the weeks after, which had carried it over', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(1), '2026-10-13');
    await published(h, week1);
    on(h, '2026-10-16');
    await published(h, week2);
    const first = await done(h, week1, '2026-10-13');
    on(h, '2026-10-17');
    await done(h, week1, '2026-10-17');
    expect(await times(h, week2)).toEqual([
      '2026-10-13 done',
      '2026-10-17 done',
      '2026-10-18 open',
    ]);
    await takenBack(h, first);
    expect(await times(h, week2)).toEqual(['2026-10-17 done', '2026-10-18 open']);
    expect(await times(h, week1)).toEqual([
      '2026-10-13 open',
      '2026-10-17 done',
      '2026-10-18 open',
    ]);
    on(h, '2026-10-19');
    await closeDueOccurrences(h.scheduler);
    expect((await h.occurrences()).map(({ date, status }) => `${date} ${status}`)).toEqual([
      '2026-10-13 missed',
      '2026-10-17 done',
      '2026-10-18 open',
    ]);
  });

  it('keeps with whom a head placed it in next week’s draft', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(3), '2026-10-14');
    await published(h, week1);
    on(h, '2026-10-17');
    const completion = await done(h, week1, '2026-10-14');
    await drafted(h, week2);
    const { occurrence, member } = await rowOf(h, week2, '2026-10-20');
    const to = member === 'Robin' ? 'Alex' : 'Robin';
    await moveAssignment(h.head, {
      assignment: await inPlan(h, week2, occurrence),
      version: 1,
      member: to === 'Robin' ? h.robin : h.alex,
    });
    await takenBack(h, completion);
    expect(await times(h, week2)).toEqual(['2026-10-14 open']);
    expect(await rowOf(h, week2, '2026-10-14')).toMatchObject({
      member: to,
      reason: 'assigned by head',
    });
  });

  it('keeps with nobody what a head took away from everyone in next week’s draft', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(7), '2026-10-14');
    await published(h, week1);
    on(h, '2026-10-17');
    await drafted(h, week2);
    const { occurrence } = await rowOf(h, week2, '2026-10-14');
    const moved = await moveAssignment(h.head, {
      assignment: await inPlan(h, week2, occurrence),
      version: 1,
      member: null,
    });
    expect(moved.ok).toBe(true);
    await done(h, week1, '2026-10-14');
    expect(await rowOf(h, week2, '2026-10-24')).toMatchObject({
      member: null,
      cause: 'unassigned by head',
    });
  });

  it('takes a swap waiting for an answer along, as removing a one-off does', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(3), '2026-10-13');
    await published(h, week1);
    on(h, '2026-10-13');
    const completion = await done(h, week1, '2026-10-13');
    const next = await rowOf(h, week1, '2026-10-16');
    const isAlex = next.member === 'Alex';
    const [context, from, to] = isAlex ? [h.adult, h.alex, h.robin] : [h.head, h.robin, h.alex];
    const give = await inPlan(h, week1, next.occurrence);
    expect((await proposeSwap(context, { from, give, to })).ok).toBe(true);
    await takenBack(h, completion);
    expect(await h.inIt((tx) => tx.select().from(swaps))).toEqual([]);
    expect(await times(h, week1)).toEqual(['2026-10-13 open']);
  });

  it('leaves the next one when it was done again since, and closes it with its week', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, every(3), '2026-10-12');
    await published(h, week1);
    on(h, '2026-10-12');
    const first = await done(h, week1, '2026-10-12');
    on(h, '2026-10-15');
    await done(h, week1, '2026-10-15');
    await takenBack(h, first);
    const both = ['2026-10-12 open', '2026-10-15 done', '2026-10-18 open'];
    expect(await times(h, week1)).toEqual(both);
    // Ticked again after all, it was last done now.
    on(h, '2026-10-16');
    const again = await done(h, week1, '2026-10-12');
    expect(await times(h, week1)).toEqual(['2026-10-12 done', '2026-10-15 done']);
    await takenBack(h, again);
    expect(await times(h, week1)).toEqual(both);
    on(h, '2026-10-17');
    await drafted(h, week2);
    expect(await times(h, week2)).toEqual(['2026-10-18 open']);
    on(h, '2026-10-19');
    await closeDueOccurrences(h.scheduler);
    expect((await h.occurrences()).map((o) => `${o.date} ${o.status}`)).toEqual([
      '2026-10-12 missed',
      '2026-10-15 done',
      '2026-10-18 open',
    ]);
  });
});

/** An adult who joins now. */
async function join(h: PlannedHousehold) {
  await h.inIt((tx) =>
    tx.insert(members).values({
      householdId: h.householdId,
      name: 'Sam',
      role: 'adult',
      joinedAt: new Date(h.clock.now().epochMilliseconds),
    }),
  );
  h.clock.advance({ minutes: 5 });
}

/** The assignment of `occurrence` in the plan of `week`. */
async function inPlan(h: PlannedHousehold, week: string, occurrence: string) {
  const plan = await h.plan(week);
  const rows = await h.inIt((tx) =>
    tx
      .select({ id: assignments.id, plan: assignments.planId })
      .from(assignments)
      .where(eq(assignments.occurrenceId, occurrence)),
  );
  return rows.find((row) => row.plan === plan?.id)?.id;
}
