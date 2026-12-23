import { assignments, occurrences, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { draftPlan } from '../plans/draft-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { addOneOff } from './add-one-off';
import { editTask } from './edit-task';
import { listTasks } from './list-tasks';
import { removeTask } from './remove-task';
import { writeRules } from './task-rules';
import { taskToEdit } from './task-to-edit';

// Same-person links (ADR-0001 §7 with its clarifications): set by heads on the task's page, shown
// in the list, and kept to when plans are drafted, also across weeks, on a real database (TEST-11).
// Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// Weeks start on Mondays; the clock reads Thursday 8 October 2026.
const week1 = '2026-10-12';
const week2 = '2026-10-19';

/** The task's form for a weekly task added by `h.task`, linked to `linkedTo` if given. */
const weekly = (taskId: string, name: string, start: string, linkedTo?: string) => ({
  taskId,
  version: 1,
  name,
  duration: 10,
  frequency: 'weekly',
  start,
  onMiss: 'roll over',
  ...(linkedTo && { linkedTo }),
});

/** Who the occurrence of task `taskId` on `date` went to, and why. */
const assignedOn = (h: PlannedHousehold, taskId: string, date: string) =>
  h.inIt((tx) =>
    tx
      .select({ memberId: assignments.memberId, reason: assignments.reason })
      .from(assignments)
      .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
      .where(and(eq(occurrences.taskId, taskId), eq(occurrences.date, date))),
  );

describe('same-person links (ADR-0001 §7, clarification)', () => {
  it('are set on the task’s page and shown in the list', async () => {
    const h = await plannedHousehold(db);
    const out = await h.task('Put the bins out', 10, 'weekly', '2026-10-13');
    const back = await h.task('Bring the bins in', 10, 'weekly', '2026-10-14');
    expect(await editTask(h.head, weekly(out, 'Put the bins out', '2026-10-13', back))).toEqual({
      ok: true,
    });
    expect(await taskToEdit(h.head, { taskId: out })).toMatchObject({
      task: { linkedTo: back },
      linkable: [{ id: back, name: 'Bring the bins in' }],
    });
    expect(await listTasks(h.adult)).toMatchObject({
      tasks: [
        { name: 'Bring the bins in' },
        { name: 'Put the bins out', linkedTo: { name: 'Bring the bins in' } },
      ],
    });
  });

  it('refuse a one-off task, the task itself, or one not of the household', async () => {
    const h = await plannedHousehold(db);
    const out = await h.task('Put the bins out', 10, 'weekly', '2026-10-13');
    const other = await plannedHousehold(db);
    const theirs = await other.task('Bring the bins in', 10, 'weekly', '2026-10-14');
    const shelf = await addOneOff(h.adult, {
      name: 'Fix the shelf',
      duration: 30,
      date: '2026-10-14',
      onMiss: 'roll over',
    });
    if (!shelf.ok) throw new Error('No one-off');
    for (const linkedTo of [shelf.taskId, out, theirs, crypto.randomUUID()]) {
      expect(
        await editTask(h.head, weekly(out, 'Put the bins out', '2026-10-13', linkedTo)),
      ).toEqual({ ok: false, error: 'invalid', fields: ['linkedTo'] });
    }
  });

  it('give the linked task’s next occurrence to the same member', async () => {
    const h = await plannedHousehold(db);
    const out = await h.task('Put the bins out', 10, 'weekly', '2026-10-13');
    const back = await h.task('Bring the bins in', 10, 'weekly', '2026-10-14');
    await editTask(h.head, weekly(out, 'Put the bins out', '2026-10-13', back));
    expect(await draftPlan(h.scheduler, { week: week1 })).toMatchObject({ ok: true });
    const [outBy] = await assignedOn(h, out, '2026-10-13');
    const [backBy] = await assignedOn(h, back, '2026-10-14');
    expect(outBy?.memberId).toBeTruthy();
    expect(backBy?.memberId).toBe(outBy?.memberId);
  });

  it('carry over into the next week, with the reason “linked”', async () => {
    const h = await plannedHousehold(db);
    // Out on Sundays, the last day of a plan week; in on Mondays, the first of the next.
    const out = await h.task('Put the bins out', 10, 'weekly', '2026-10-18');
    const back = await h.task('Bring the bins in', 10, 'weekly', '2026-10-19');
    await editTask(h.head, weekly(out, 'Put the bins out', '2026-10-18', back));
    expect(await draftPlan(h.scheduler, { week: week1 })).toMatchObject({ ok: true });
    const outBy = await h.inIt((tx) =>
      tx
        .select({ memberId: assignments.memberId })
        .from(assignments)
        .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
        .where(eq(occurrences.taskId, out)),
    );
    expect(outBy).toHaveLength(1);
    expect(await draftPlan(h.scheduler, { week: week2 })).toMatchObject({ ok: true });
    const backBy = await h.inIt((tx) =>
      tx
        .select({
          date: occurrences.date,
          memberId: assignments.memberId,
          reason: assignments.reason,
        })
        .from(assignments)
        .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
        .where(eq(occurrences.taskId, back)),
    );
    expect(backBy).toEqual([
      { date: '2026-10-19', memberId: outBy[0]?.memberId, reason: 'linked' },
    ]);
  });

  it('don’t carry over past the occurrence they belong with, when nobody has that one', async () => {
    const h = await plannedHousehold(db);
    const cook = await h.task('Cook', 30, 'daily', '2026-10-12');
    const dishes = await h.task('Dishes', 20, 'daily', '2026-10-12');
    await editTask(h.head, {
      ...weekly(cook, 'Cook', '2026-10-12', dishes),
      duration: 30,
      frequency: 'daily',
    });
    expect(await draftPlan(h.scheduler, { week: week1 })).toMatchObject({ ok: true });
    // Alex cooks on Sunday, nobody has that day's dishes, and Alex is away the week after.
    await h.inIt((tx) => tx.update(assignments).set({ memberId: h.alex }));
    const [sunday] = await h.inIt((tx) =>
      tx
        .select({ id: occurrences.id })
        .from(occurrences)
        .where(and(eq(occurrences.taskId, dishes), eq(occurrences.date, '2026-10-18'))),
    );
    if (!sunday) throw new Error('No dishes on Sunday');
    await h.inIt((tx) =>
      tx
        .update(assignments)
        .set({ memberId: null, cost: null, reason: null, unassignedCause: 'nobody eligible' })
        .where(eq(assignments.occurrenceId, sunday.id)),
    );
    await h.absent(h.alex, week2, '2026-10-25');
    expect(await draftPlan(h.scheduler, { week: week2 })).toMatchObject({ ok: true });
    for (const task of [cook, dishes]) {
      expect(await assignedOn(h, task, week2)).toEqual([
        { memberId: h.robin, reason: 'only eligible member' },
      ]);
    }
  });

  it.each([
    // Its own partner is in last week's plan, or in one before that.
    { often: 'daily', drafted: [week2], again: '2026-10-19' },
    { often: 'biweekly', drafted: [week2, '2026-10-26'], again: '2026-11-01' },
  ])(
    'don’t join one that rolled over to a later occurrence than its own ($often)',
    async ({ often, drafted, again }) => {
      const h = await plannedHousehold(db);
      const fridge = await h.task('Fridge', 30, 'monthly', '2026-10-18');
      const floor = await h.task('Floor', 5, often, often === 'daily' ? week1 : '2026-10-18');
      // Nobody may do both.
      const excluded = (memberId: string) => [{ memberId, constraint: 'excluded' as const }];
      await h.inIt(async (tx) => {
        await writeRules(tx, h.householdId, fridge, {
          constraints: excluded(h.robin),
          linkedTo: floor,
        });
        await writeRules(tx, h.householdId, floor, { constraints: excluded(h.alex) });
      });
      expect(await draftPlan(h.scheduler, { week: week1 })).toMatchObject({ ok: true });
      const nobody = [{ memberId: null, reason: null }];
      expect(await assignedOn(h, fridge, '2026-10-18')).toEqual(nobody);
      expect(await assignedOn(h, floor, '2026-10-18')).toEqual(nobody);
      // Robin does Sunday's floor after all, and the fridge rolls over.
      await h.inIt(async (tx) => {
        const [sunday] = await tx
          .update(occurrences)
          .set({ status: 'done' })
          .where(and(eq(occurrences.taskId, floor), eq(occurrences.date, '2026-10-18')))
          .returning({ id: occurrences.id });
        await tx
          .update(assignments)
          .set({ memberId: h.robin, cost: 5, reason: 'assigned by head', unassignedCause: null })
          .where(eq(assignments.occurrenceId, sunday?.id ?? ''));
      });
      for (const week of drafted) {
        expect(await draftPlan(h.scheduler, { week })).toMatchObject({ ok: true });
      }
      const rows = (await h.plan(drafted.at(-1) ?? ''))?.rows ?? [];
      expect(rows.find((row) => row.task === 'Fridge')).toMatchObject({
        date: '2026-10-18',
        member: 'Alex',
      });
      expect(rows.find((row) => row.date === again)?.member).toBe('Robin');
    },
  );

  it('don’t carry over from one that rolled over and was done, past its own partner', async () => {
    const h = await plannedHousehold(db);
    const fridge = await h.task('Fridge', 30, 'monthly', '2026-10-18');
    const floor = await h.task('Floor', 5, 'biweekly', '2026-10-18');
    await h.inIt(async (tx) => {
      await writeRules(tx, h.householdId, fridge, { constraints: [], linkedTo: floor });
      await writeRules(tx, h.householdId, floor, {
        constraints: [{ memberId: h.alex, constraint: 'excluded' }],
      });
    });
    const done = (taskId: string) =>
      h.inIt((tx) =>
        tx.update(occurrences).set({ status: 'done' }).where(eq(occurrences.taskId, taskId)),
      );
    // The floor is done on its Sunday; the fridge rolls over, and Alex does it the week after.
    expect(await draftPlan(h.scheduler, { week: week1 })).toMatchObject({ ok: true });
    await done(floor);
    expect(await draftPlan(h.scheduler, { week: week2 })).toMatchObject({ ok: true });
    expect((await h.plan(week2))?.rows.map((row) => row.task)).toEqual(['Fridge']);
    await h.inIt((tx) => tx.update(assignments).set({ memberId: h.alex }));
    await done(fridge);
    expect(await draftPlan(h.scheduler, { week: '2026-10-26' })).toMatchObject({ ok: true });
    expect(await assignedOn(h, floor, '2026-11-01')).toEqual([
      { memberId: h.robin, reason: 'only eligible member' },
    ]);
  });

  it('join one that floated to a later week to an occurrence of that week, also once it rolls over', async () => {
    const h = await plannedHousehold(db);
    // The garden keeps the first week busy, so the fridge is planned the week after.
    const garden = await h.task('Garden', 120, 'biweekly', '2026-10-12');
    const fridge = await h.task('Fridge', 30, 'monthly', '2026-10-18');
    const dishes = await h.task('Dishes', 5, 'daily', '2026-10-12');
    await h.inIt((tx) =>
      writeRules(tx, h.householdId, fridge, {
        constraints: [{ memberId: h.robin, constraint: 'excluded' }],
        linkedTo: dishes,
      }),
    );
    // With so small a share, Alex gets no dishes otherwise.
    await h.share(h.alex, 1);
    expect(await draftPlan(h.scheduler, { week: week1 })).toMatchObject({ ok: true });
    await h.inIt((tx) =>
      tx.update(occurrences).set({ status: 'done' }).where(eq(occurrences.taskId, garden)),
    );
    expect(await draftPlan(h.scheduler, { week: week2 })).toMatchObject({ ok: true });
    expect((await h.plan(week1))?.rows.some((row) => row.task === 'Fridge')).toBe(false);
    const alexHas = async (week: string) =>
      ((await h.plan(week))?.rows ?? [])
        .filter((row) => row.member === 'Alex')
        .map((row) => `${row.task} ${row.date}`)
        .toSorted();
    expect(await alexHas(week2)).toEqual(['Dishes 2026-10-19', 'Fridge 2026-10-18']);
    // Rolled over, it keeps that week's dishes as its partner, and takes none of the next one's.
    const week3 = '2026-10-26';
    expect(await draftPlan(h.scheduler, { week: week3 })).toMatchObject({ ok: true });
    expect(await alexHas(week3)).toEqual(['Fridge 2026-10-18']);
  });

  it('carry over from last week only, whatever else rolled over from before', async () => {
    const h = await plannedHousehold(db);
    const week3 = '2026-10-26';
    const out = await h.task('Put the bins out', 5, 'biweekly', '2026-10-18');
    const back = await h.task('Bring the bins in', 5, 'weekly', week3);
    await h.task('Fridge', 60, 'monthly', '2026-10-12');
    await h.inIt((tx) => writeRules(tx, h.householdId, out, { constraints: [], linkedTo: back }));
    expect(await draftPlan(h.scheduler, { week: week1 })).toMatchObject({ ok: true });
    await h.inIt((tx) =>
      tx.update(occurrences).set({ status: 'done' }).where(eq(occurrences.taskId, out)),
    );
    for (const week of [week2, week3]) {
      expect(await draftPlan(h.scheduler, { week })).toMatchObject({ ok: true });
    }
    // The fridge is still open from the week the bins went out, two weeks before they come in.
    const rows = (await h.plan(week3))?.rows ?? [];
    expect(rows.find((row) => row.task === 'Fridge')?.date).toBe('2026-10-12');
    const [backBy] = await assignedOn(h, back, week3);
    expect(backBy?.memberId).toBeTruthy();
    expect(backBy?.reason).not.toBe('linked');
  });

  it('go when the task linked to is removed', async () => {
    const h = await plannedHousehold(db);
    const out = await h.task('Put the bins out', 10, 'weekly', '2026-10-13');
    const back = await h.task('Bring the bins in', 10, 'weekly', '2026-10-14');
    await editTask(h.head, weekly(out, 'Put the bins out', '2026-10-13', back));
    expect(await removeTask(h.head, { taskId: back, version: 1 })).toMatchObject({ ok: true });
    const result = await taskToEdit(h.head, { taskId: out });
    expect(result.ok && result.task.linkedTo).toBeUndefined();
  });
});
