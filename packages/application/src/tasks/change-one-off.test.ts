import {
  assignments,
  households,
  notifications,
  occurrences,
  swaps,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { undoCompletion } from '../completions/undo-completion';
import { closeDueOccurrences } from '../plans/closing';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { addOneOff } from './add-one-off';
import { editOneOff } from './edit-one-off';
import { oneOffToEdit } from './one-off-to-edit';

// What another date or deadline of a one-off does to the plans (ADR-0006 §3, clarification of
// 2026-12-29), on a real database (TEST-11). Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const [week1, week2, week3] = ['2026-10-12', '2026-10-19', '2026-10-26'] as const;
const shelf = { name: 'Fix the shelf', duration: 30, date: '2026-10-14', onMiss: 'roll over' };

const plan = async (h: PlannedHousehold, week: string) => {
  await draftPlan(h.scheduler, { week });
  await publishPlan(h.scheduler, { week });
};
/** Ash Lane with daily dishes, its first week published, on Wednesday 14 October. */
const household = async () => {
  const h = await plannedHousehold(db);
  await h.task('Dishes', 20, 'daily', week1);
  await plan(h, week1);
  h.clock.advance({ hours: 6 * 24 });
  return h;
};
const added = async (h: PlannedHousehold, fields: object = shelf) => {
  const result = await addOneOff(h.adult, fields);
  if (!result.ok) throw new Error(`Not added: ${result.error}`);
  return result.taskId;
};
/** Saves the one-off with `fields`, as Robin, a head. */
const changed = async (h: PlannedHousehold, taskId: string, version: number, fields: object) =>
  editOneOff(h.head, { ...shelf, ...fields, taskId, version });

/** The shelf in the plan of `week`. */
const shelfIn = async (h: PlannedHousehold, week: string) =>
  (await h.plan(week))?.rows.filter((row) => row.task === shelf.name) ?? [];
/** The day it has in each week's plan, and its status there. */
const where = async (h: PlannedHousehold) => {
  const weeks = await Promise.all([week1, week2, week3].map((week) => shelfIn(h, week)));
  return weeks.map((rows) => rows.map(({ date, status }) => `${date} ${status}`).join());
};
const told = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx
      .select({ member: notifications.memberId, week: notifications.week })
      .from(notifications)
      .where(eq(notifications.kind, 'plan.changed')),
  );

describe('a one-off in no plan', () => {
  it('goes into the plan already made for its new day, a draft or published', async () => {
    for (const status of ['draft', 'published']) {
      const h = await household();
      const taskId = await added(h, { ...shelf, date: '2026-10-28' });
      await draftPlan(h.scheduler, { week: week2 });
      if (status === 'published') await publishPlan(h.scheduler, { week: week2 });
      const before = (await h.plan(week2))?.rows;
      const result = await changed(h, taskId, 1, { date: '2026-10-21' });
      expect(result).toMatchObject({
        ok: true,
        placed: { place: { in: status === 'draft' ? 'later' : 'published' } },
      });
      expect(await where(h)).toEqual(['', '2026-10-21 open', '']);
      const after = (await h.plan(week2))?.rows.filter((row) => row.task !== shelf.name);
      expect(after).toEqual(before);
    }
  });

  it('goes into a week of another length by its days (§1)', async () => {
    const h = await household();
    const taskId = await added(h, { ...shelf, date: '2026-11-11' });
    // Weeks start on Thursday from then on, so next week lasts until Wednesday 28 October.
    await h.inIt((tx) =>
      tx.update(households).set({
        weekStartDay: 4,
        weekStartChangeFrom: week2,
        weekStartPreviousDay: 1,
      }),
    );
    await plan(h, week2);
    await changed(h, taskId, 1, { date: '2026-10-28' });
    expect(await shelfIn(h, week2)).toMatchObject([{ date: '2026-10-28', status: 'open' }]);
  });
});

describe('a one-off in a plan', () => {
  it('stays with whoever has it if the week still fits', async () => {
    const h = await household();
    const taskId = await added(h);
    const [before] = await shelfIn(h, week1);
    const news = await told(h);
    const result = await changed(h, taskId, 1, { date: '2026-10-16' });
    expect(result).toMatchObject({
      placed: { place: { in: 'published', member: { name: before?.member } } },
    });
    expect(await shelfIn(h, week1)).toEqual([{ ...before, date: '2026-10-16' }]);
    expect(await told(h)).toEqual(news);
    // A completion made offline before it changed still counts.
    const done = await completeOccurrence(h.adult, { occurrence: before?.occurrence });
    expect(done).toMatchObject({ ok: true });
  });

  it('leaves it if not, for the plan already made, and tells who had it and who gets it', async () => {
    const h = await household();
    // Alex isn't here next week.
    await h.absent(h.alex, week2, '2026-10-25');
    await plan(h, week2);
    // It lapses, so next week’s plan doesn’t carry it over.
    const lapses = { ...shelf, onMiss: 'lapse' };
    const taskId = await added(h, lapses);
    await h.inIt((tx) => tx.delete(notifications));
    const [before] = await shelfIn(h, week1);
    const rest = (await h.plan(week1))?.rows.filter((row) => row.task !== shelf.name);
    // Alex has it.
    await h.inIt((tx) =>
      tx
        .update(assignments)
        .set({ memberId: h.alex })
        .where(eq(assignments.occurrenceId, before?.occurrence ?? '')),
    );
    const result = await editOneOff(h.adult, { ...lapses, date: '2026-10-21', taskId, version: 1 });
    expect(result).toMatchObject({ placed: { place: { member: { name: 'Robin' } } } });
    expect(await where(h)).toEqual(['', '2026-10-21 open', '']);
    expect((await h.plan(week1))?.rows).toEqual(rest);
    // Alex changed it, so only Robin hears of it.
    expect(await told(h)).toEqual([{ member: h.robin, week: week2 }]);
    // A completion made offline before it changed is refused, as of a removed task.
    expect(await completeOccurrence(h.adult, { occurrence: before?.occurrence })).toEqual({
      ok: false,
      error: 'not-found',
    });
    // Back again, by Robin: Alex, or Robin, has it this week.
    await changed(h, taskId, 2, lapses);
    expect(await where(h)).toEqual(['2026-10-14 open', '', '']);
  });

  it('tells who had it when someone else moves it', async () => {
    const h = await household();
    const taskId = await added(h);
    await h.inIt(async (tx) => {
      await tx.delete(notifications);
      const [row] = await tx.select().from(occurrences).where(eq(occurrences.taskId, taskId));
      await tx
        .update(assignments)
        .set({ memberId: h.alex })
        .where(eq(assignments.occurrenceId, row?.id ?? ''));
    });
    await changed(h, taskId, 1, { date: '2026-10-28' });
    expect(await told(h)).toEqual([{ member: h.alex, week: week1 }]);
  });

  it('stays only in next week’s plan, which had carried it over, once it is for that week', async () => {
    const h = await household();
    const taskId = await added(h);
    await plan(h, week2);
    const [carried] = await shelfIn(h, week2);
    await changed(h, taskId, 1, { date: '2026-10-21' });
    expect(await shelfIn(h, week2)).toEqual([{ ...carried, date: '2026-10-21' }]);
    expect(await where(h)).toEqual(['', '2026-10-21 open', '']);
  });

  it('comes only in the week it moved to, not in the ones before', async () => {
    const h = await household();
    const taskId = await added(h);
    expect(await changed(h, taskId, 1, { date: '2026-10-28' })).toMatchObject({
      placed: { place: { in: 'later' } },
    });
    await plan(h, week2);
    h.clock.advance({ hours: 7 * 24 });
    await plan(h, week3);
    expect(await where(h)).toEqual(['', '', '2026-10-28 open']);
  });

  it('that lapses moves too, instead of closing as missed', async () => {
    const h = await household();
    const lapses = { ...shelf, onMiss: 'lapse' };
    const taskId = await added(h, lapses);
    await plan(h, week2);
    await changed(h, taskId, 1, { ...lapses, date: '2026-10-21' });
    h.clock.advance({ hours: 7 * 24 });
    await plan(h, week3);
    expect(await where(h)).toEqual(['', '2026-10-21 open', '']);
  });

  it('comes in next week’s plan as well when it can wait until then, as carried over', async () => {
    const h = await household();
    const lapses = { ...shelf, onMiss: 'lapse' };
    const taskId = await added(h, lapses);
    await plan(h, week2);
    await changed(h, taskId, 1, { ...lapses, deadline: '2026-10-20' });
    expect(await where(h)).toEqual(['2026-10-14 open', '2026-10-14 open', '']);
    // One occurrence, so once done it is done in both.
    const [row] = await shelfIn(h, week1);
    await completeOccurrence(h.adult, { occurrence: row?.occurrence });
    expect(await where(h)).toEqual(['2026-10-14 done', '2026-10-14 done', '']);
  });

  it('that was carried over leaves the plan of a week gone by as it was', async () => {
    for (const [date, plans] of [
      ['2026-10-23', ['2026-10-14 open', '2026-10-23 open', '']],
      ['2026-10-28', ['2026-10-14 open', '', '2026-10-28 open']],
    ] as const) {
      const h = await household();
      const taskId = await added(h);
      await plan(h, week2);
      // Wednesday 21 October.
      h.clock.advance({ hours: 7 * 24 });
      expect(await changed(h, taskId, 1, { date })).toMatchObject({ ok: true });
      if (date === '2026-10-28') await plan(h, week3);
      expect(await where(h)).toEqual(plans);
    }
  });

  it('goes back into no plan of a week gone by', async () => {
    const h = await household();
    const taskId = await added(h);
    // Wednesday 21 October, in a week without a plan.
    h.clock.advance({ hours: 7 * 24 });
    expect(await changed(h, taskId, 1, { deadline: '2026-10-23' })).toMatchObject({ ok: true });
    await plan(h, week2);
    expect(await where(h)).toEqual(['2026-10-14 open', '2026-10-14 open', '']);
  });

  it('takes a swap that waits for an answer along when it leaves, not when it stays', async () => {
    const h = await household();
    const taskId = await added(h);
    await h.inIt(async (tx) => {
      const [row] = await tx
        .select({ id: assignments.id })
        .from(assignments)
        .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
        .where(eq(occurrences.taskId, taskId));
      if (!row) throw new Error('Not planned');
      const { householdId } = h;
      await tx.insert(swaps).values({
        householdId,
        fromMember: h.robin,
        toMember: h.alex,
        give: row.id,
        proposedAt: new Date(),
      });
    });
    const waiting = () => h.inIt((tx) => tx.select({ status: swaps.status }).from(swaps));
    await changed(h, taskId, 1, { date: '2026-10-16' });
    expect(await waiting()).toEqual([{ status: 'pending' }]);
    await changed(h, taskId, 2, { date: '2026-10-28' });
    expect(await waiting()).toEqual([]);
  });
});

describe('once next week’s plan is made (ADR-0002 §2)', () => {
  const lapses = { ...shelf, onMiss: 'lapse' };
  /** The status the shelf has once next week began, and what closes as a week begins did. */
  const nextWeek = async (h: PlannedHousehold, taskId: string) => {
    h.clock.advance({ hours: 7 * 24 });
    await closeDueOccurrences(h.scheduler);
    const rows = await h.inIt((tx) =>
      tx.select().from(occurrences).where(eq(occurrences.taskId, taskId)),
    );
    return rows.map(({ status }) => status);
  };

  it('a lapsing one with another day this week still closes as next week begins', async () => {
    const h = await household();
    const taskId = await added(h, lapses);
    await plan(h, week2);
    await changed(h, taskId, 1, { ...lapses, date: '2026-10-16' });
    expect(await nextWeek(h, taskId)).toEqual(['missed']);
  });

  it('so does one that could wait until next week, and no longer can', async () => {
    const h = await household();
    const taskId = await added(h, lapses);
    await plan(h, week2);
    await changed(h, taskId, 1, { ...lapses, deadline: '2026-10-20' });
    await changed(h, taskId, 2, lapses);
    expect(await where(h)).toEqual(['2026-10-14 open', '', '']);
    expect(await nextWeek(h, taskId)).toEqual(['missed']);
  });

  it('so does a lapsing one added to this week', async () => {
    const h = await household();
    await plan(h, week2);
    const taskId = await added(h, lapses);
    expect(await where(h)).toEqual(['2026-10-14 open', '', '']);
    expect(await nextWeek(h, taskId)).toEqual(['missed']);
  });

  it('one added to this week that rolls over is carried into it, on its own', async () => {
    for (const status of ['draft', 'published']) {
      const h = await household();
      await draftPlan(h.scheduler, { week: week2 });
      if (status === 'published') await publishPlan(h.scheduler, { week: week2 });
      const before = (await h.plan(week2))?.rows;
      const news = (await told(h)).length;
      const taskId = await added(h);
      expect(await where(h)).toEqual(['2026-10-14 open', '2026-10-14 open', '']);
      const after = (await h.plan(week2))?.rows.filter((row) => row.task !== shelf.name);
      expect(after).toEqual(before);
      // Whoever has it both weeks hears of it once.
      const holders = [...(await shelfIn(h, week1)), ...(await shelfIn(h, week2))];
      const members = new Set(
        holders.slice(0, status === 'draft' ? 1 : 2).map(({ member }) => member),
      );
      members.delete('Alex');
      expect((await told(h)).length - news).toBe(members.size);
      expect(await nextWeek(h, taskId)).toEqual(['open']);
    }
  });

  it('goes by what happens now if it isn’t done in time', async () => {
    const h = await household();
    const taskId = await added(h, lapses);
    await plan(h, week2);
    await changed(h, taskId, 1, {});
    expect(await where(h)).toEqual(['2026-10-14 open', '2026-10-14 open', '']);
    await changed(h, taskId, 2, lapses);
    expect(await where(h)).toEqual(['2026-10-14 open', '', '']);
    expect(await nextWeek(h, taskId)).toEqual(['missed']);
  });

  it('one that no longer rolls over closes at once if its days are over', async () => {
    const h = await household();
    const taskId = await added(h);
    await plan(h, week2);
    h.clock.advance({ hours: 5 * 24 });
    expect(await changed(h, taskId, 1, lapses)).toEqual({ ok: true, closed: true });
    expect(await where(h)).toEqual(['2026-10-14 missed', '', '']);

    // It can't be planned again, so nothing is saved any more.
    const day = { ...lapses, name: 'Fix it', date: '2026-10-21' };
    expect(await changed(h, taskId, 2, day)).toEqual({ ok: false, error: 'closed' });
    const opened = await oneOffToEdit(h.head, { taskId });
    expect(opened).toMatchObject({ closed: true, oneOff: { name: shelf.name, version: 2 } });
    expect(await where(h)).toEqual(['2026-10-14 missed', '', '']);
  });

  it('back from done after its last day, it is there all week, or closes if it lapses', async () => {
    for (const onMiss of ['roll over', 'lapse']) {
      const h = await household();
      const taskId = await added(h);
      await plan(h, week2);
      // Monday 19 October: its own days are over, and next week's plan carries it over.
      h.clock.advance({ hours: 5 * 24 });
      const [row] = await shelfIn(h, week2);
      const done = await completeOccurrence(h.adult, { occurrence: row?.occurrence });
      await changed(h, taskId, 1, { onMiss });
      await undoCompletion(h.adult, { completion: done.ok && done.completionId });
      expect(await where(h)).toEqual(
        onMiss === 'lapse'
          ? ['2026-10-14 missed', '', '']
          : ['2026-10-14 open', '2026-10-14 open', ''],
      );
    }
  });

  it('a draft that has it on another day moves on to a new version (ADR-0019 §5)', async () => {
    const h = await household();
    const taskId = await added(h, { ...shelf, date: '2026-10-21' });
    await draftPlan(h.scheduler, { week: week2 });
    const { version = 0 } = (await h.plan(week2)) ?? {};
    await changed(h, taskId, 1, { date: '2026-10-23' });
    expect(await h.plan(week2)).toMatchObject({ version: version + 1 });
  });

  it('so does one that carries it over, once it lapses on its deadline there', async () => {
    const h = await household();
    const taskId = await added(h);
    await changed(h, taskId, 1, { deadline: '2026-10-20' });
    await draftPlan(h.scheduler, { week: week2 });
    // Carried over it has all week, and lapsing only until its deadline.
    const { version = 0 } = (await h.plan(week2)) ?? {};
    await changed(h, taskId, 2, { ...lapses, deadline: '2026-10-20' });
    expect(await where(h)).toEqual(['2026-10-14 open', '2026-10-14 open', '']);
    expect(await h.plan(week2)).toMatchObject({ version: version + 1 });
  });
});

describe('a one-off that is done', () => {
  /** Done this week, then given a day in week 3. */
  const doneThenMoved = async () => {
    const h = await household();
    const taskId = await added(h);
    const [row] = await shelfIn(h, week1);
    const done = await completeOccurrence(h.adult, { occurrence: row?.occurrence });
    if (!done.ok) throw new Error('Not done');
    expect(await changed(h, taskId, 1, { date: '2026-10-28' })).toEqual({ ok: true });
    return { h, completion: done.completionId };
  };

  it('isn’t planned again, whatever its day', async () => {
    const { h } = await doneThenMoved();
    await plan(h, week2);
    h.clock.advance({ hours: 7 * 24 });
    await plan(h, week3);
    expect(await where(h)).toEqual(['2026-10-14 done', '', '']);
  });

  it('goes where its new day is once that is taken back', async () => {
    const { h, completion } = await doneThenMoved();
    await plan(h, week2);
    await plan(h, week3);
    expect(await undoCompletion(h.adult, { completion })).toEqual({ ok: true });
    expect(await where(h)).toEqual(['', '', '2026-10-28 open']);
  });

  it('is also in a plan made while it was done, if it can wait until then', async () => {
    const h = await household();
    const taskId = await added(h);
    await changed(h, taskId, 1, { deadline: '2026-10-20' });
    const [row] = await shelfIn(h, week1);
    const done = await completeOccurrence(h.adult, { occurrence: row?.occurrence });
    await plan(h, week2);
    expect(await where(h)).toEqual(['2026-10-14 done', '', '']);
    await undoCompletion(h.adult, { completion: done.ok && done.completionId });
    expect(await where(h)).toEqual(['2026-10-14 open', '2026-10-14 open', '']);
  });
});

it('passes over a draft of a week the household is away for by now (ADR-0005 §5)', async () => {
  const h = await household();
  await draftPlan(h.scheduler, { week: week2 });
  await h.away(week2, '2026-10-25');
  await added(h, { ...shelf, deadline: '2026-10-20' });
  expect(await where(h)).toEqual(['2026-10-14 open', '', '']);
});
