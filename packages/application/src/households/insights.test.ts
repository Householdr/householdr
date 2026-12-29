import { assignments, households, members, tasks, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moveAssignment } from '../plans/move-assignment';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { catalogueArea, followTemplate } from '../testing';
import { householdInsights } from './insights';

// How much time a household's work takes, from its published plans (ADR-0052 §1, §2), on a real
// database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const first = Temporal.PlainDate.from('2026-10-12');
const weekAfter = (weeks: number) => first.add({ weeks }).toString();
/** Noon on `day`, as the household's clock reads it. */
const until = (h: PlannedHousehold, day: string) => {
  h.clock.advance(h.clock.now().until(Temporal.Instant.from(`${day}T10:00:00Z`)));
};
const publish = async (h: PlannedHousehold, week: string) => {
  await draftPlan(h.scheduler, { week });
  expect(await publishPlan(h.scheduler, { week })).toEqual({ ok: true });
};
const insights = async (h: PlannedHousehold, context = h.head) => {
  const result = await householdInsights(context);
  if (!result.ok) throw new Error(result.error);
  return {
    weeks: result.weeks.map(({ start, minutes }) => [start.toString(), minutes]),
    areas: result.areas.map(({ area, minutes }) => [area?.area ?? area?.name ?? null, minutes]),
    tasks: result.tasks.map(({ task, minutes }) => [task.name ?? task.template, minutes]),
  };
};

describe('householdInsights (ADR-0052)', () => {
  it('adds up what the plans of finished weeks gave, per week, area and task', async () => {
    const h = await plannedHousehold(db);
    const dinner = await h.task('Dinner', 30, 'daily', weekAfter(0), 'lapse');
    const oven = await h.task('Oven', 45, 'weekly', weekAfter(0), 'lapse');
    await h.task('Bins', 5, 'weekly', weekAfter(0), 'lapse');
    const kitchen = await catalogueArea(h.head, 'kitchen');
    await h.inIt((tx) => tx.update(tasks).set({ areaId: kitchen }).where(eq(tasks.id, dinner)));
    await followTemplate(h.head, oven, 'clean-oven');
    await publish(h, weekAfter(0));
    // Not before the week is over.
    until(h, '2026-10-18');
    expect(await insights(h)).toEqual({ weeks: [], areas: [], tasks: [] });
    until(h, '2026-10-19');
    const all = {
      weeks: [['2026-10-12', 260]],
      areas: [
        ['kitchen', 210],
        [null, 50],
      ],
      tasks: [
        ['Dinner', 210],
        ['clean-oven', 45],
        ['Bins', 5],
      ],
    };
    expect(await insights(h)).toEqual(all);
    // Every member sees the same, also a child (§1), and one more changes nothing.
    await h.inIt((tx) =>
      tx.insert(members).values({ householdId: h.householdId, name: 'Kim', role: 'adult' }),
    );
    expect(await insights(h)).toEqual(all);
    expect(await insights(h, h.adult)).toEqual(all);
    const child = { ...h.adult, member: { ...h.adult.member, role: 'child' as const } };
    expect(await insights(h, child)).toEqual(all);
  });

  it('is the same whoever had the work, and whether it was done or not (§2)', async () => {
    const h = await plannedHousehold(db);
    await h.task('Dinner', 30, 'daily', weekAfter(0), 'lapse');
    await publish(h, weekAfter(0));
    until(h, '2026-10-18');
    const [row] = (await h.plan(weekAfter(0)))?.rows ?? [];
    const [assignment] = await h.inIt((tx) =>
      tx
        .select()
        .from(assignments)
        .where(eq(assignments.occurrenceId, row?.occurrence ?? '')),
    );
    if (!assignment) throw new Error('Nothing planned');
    const other = assignment.memberId === h.robin ? h.alex : h.robin;
    const move = { assignment: assignment.id, version: assignment.version, member: other };
    expect(await moveAssignment(h.head, move)).toEqual({ ok: true });
    const undone = await plannedHousehold(db);
    await undone.task('Dinner', 30, 'daily', weekAfter(0), 'lapse');
    await publish(undone, weekAfter(0));
    until(undone, '2026-10-18');
    await h.doEverything(weekAfter(0));
    for (const one of [h, undone]) until(one, '2026-10-19');
    expect(await insights(h)).toEqual(await insights(undone));
  });

  it('counts work carried over once, so it doesn’t tell what was left undone', async () => {
    const h = await plannedHousehold(db);
    await h.oneOff('Fix the shelf', 60, weekAfter(0));
    await publish(h, weekAfter(0));
    until(h, '2026-10-19');
    await publish(h, weekAfter(1));
    // It is in both plans.
    expect((await h.plan(weekAfter(1)))?.rows.map(({ task }) => task)).toEqual(['Fix the shelf']);
    until(h, '2026-10-26');
    expect(await insights(h)).toEqual({
      weeks: [
        ['2026-10-19', 0],
        ['2026-10-12', 60],
      ],
      areas: [[null, 60]],
      tasks: [['Fix the shelf', 60]],
    });
  });

  it('leaves out drafts, and what was given to nobody', async () => {
    const h = await plannedHousehold(db);
    await h.task('Dinner', 30, 'daily', weekAfter(0), 'lapse');
    await h.absent(h.robin, '2026-10-14', '2026-10-14');
    await h.absent(h.alex, '2026-10-14', '2026-10-14');
    await publish(h, weekAfter(0));
    await draftPlan(h.scheduler, { week: weekAfter(1) });
    until(h, '2026-10-26');
    expect((await insights(h)).weeks).toEqual([['2026-10-12', 180]]);
  });

  it('shows the last 12 finished weeks and the ten tasks that take the most', async () => {
    const h = await plannedHousehold(db);
    for (const minutes of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
      await h.task(`Task ${String(minutes)}`, minutes, 'weekly', weekAfter(0), 'lapse');
    }
    for (let week = 0; week < 13; week++) {
      await publish(h, weekAfter(week));
      until(h, weekAfter(week + 1));
    }
    const { weeks, areas, tasks: most } = await insights(h);
    expect(weeks).toHaveLength(12);
    expect(weeks[0]).toEqual([weekAfter(12), 66]);
    expect(weeks.at(-1)).toEqual([weekAfter(1), 66]);
    expect(areas).toEqual([[null, 12 * 66]]);
    expect(most).toHaveLength(10);
    expect(most[0]).toEqual(['Task 11', 132]);
    expect(most.at(-1)).toEqual(['Task 2', 24]);
  });

  it('starts with the week the reader joined in, whose plan they could see (§2)', async () => {
    const h = await plannedHousehold(db);
    await h.task('Dinner', 30, 'daily', weekAfter(0), 'lapse');
    for (const week of [0, 1, 2]) {
      await publish(h, weekAfter(week));
      until(h, weekAfter(week + 1));
    }
    const joined = (at: string) =>
      h.inIt((tx) =>
        tx
          .update(members)
          .set({ joinedAt: new Date(at) })
          .where(eq(members.id, h.alex)),
      );
    // On the Sunday of the second week, just before the third in Brussels.
    await joined('2026-10-25T22:59:00Z');
    expect(await insights(h, h.adult)).toEqual({
      weeks: [
        [weekAfter(2), 210],
        [weekAfter(1), 210],
      ],
      areas: [[null, 420]],
      tasks: [['Dinner', 420]],
    });
    await joined('2026-10-25T23:00:00Z');
    expect((await insights(h, h.adult)).weeks).toEqual([[weekAfter(2), 210]]);
    expect((await insights(h)).weeks).toHaveLength(3);
    // Only who misses some of them is told so.
    expect(await householdInsights(h.adult)).toMatchObject({ sinceJoined: true });
    expect(await householdInsights(h.head)).toMatchObject({ sinceJoined: false });
  });

  it('goes by the household’s own day', async () => {
    const h = await plannedHousehold(db);
    await h.task('Dinner', 30, 'daily', weekAfter(0), 'lapse');
    await publish(h, weekAfter(0));
    // In Brussels it is Monday already, in Los Angeles still Sunday.
    until(h, '2026-10-19');
    h.clock.advance({ hours: -9 });
    expect((await insights(h)).weeks).toHaveLength(1);
    await h.inIt((tx) => tx.update(households).set({ timeZone: 'America/Los_Angeles' }));
    expect((await insights(h)).weeks).toEqual([]);
  });

  it('works for someone alone, and shows nothing of another household', async () => {
    const h = await plannedHousehold(db);
    await h.inIt((tx) => tx.delete(members).where(eq(members.id, h.alex)));
    await h.task('Dinner', 30, 'daily', weekAfter(0), 'lapse');
    await publish(h, weekAfter(0));
    until(h, '2026-10-19');
    expect((await insights(h)).tasks).toEqual([['Dinner', 210]]);
    const other = await plannedHousehold(db);
    until(other, '2026-10-19');
    expect(await insights(other)).toEqual({ weeks: [], areas: [], tasks: [] });
  });
});
