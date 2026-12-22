import { occurrences, schedules, tasks, type Database, type Transaction } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { draftPlan } from '../plans/draft-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { addTask } from './add-task';
import { addArea, listAreas, removeArea } from './areas';
import { editTask } from './edit-task';
import { listTasks } from './list-tasks';
import { removeTask } from './remove-task';
import { taskToEdit } from './task-to-edit';

// Tasks that share a schedule (ADR-0004 §1, clarification): one schedule, each task with its own
// timing, its dates changed for all or given apart, on a real database (TEST-11). Invented data
// (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// The week of Monday 12 October 2026, the household's first; the clock reads Thursday 8 October.
const week1 = '2026-10-12';

/** The bins go out the evening before collection, every Wednesday from 14 October. */
const out = {
  name: 'Put the bins out',
  duration: 5,
  frequency: 'weekly',
  start: '2026-10-14',
  onMiss: 'lapse',
  when: 'set',
  fromDay: -1,
  fromTime: '18:00',
  toDay: 0,
  toTime: '07:00',
};

/** And come back in on the day itself, any time from noon. */
const back = (sharedWith: string) => ({
  name: 'Bring the bins in',
  duration: 5,
  frequency: 'shared',
  sharedWith,
  onMiss: 'roll over',
  when: 'set',
  fromDay: 0,
  fromTime: '12:00',
  toDay: 0,
  toTime: '22:00',
});

/** Adds `fields` as a task, by the household's head, and gives its id. */
const added = async (h: PlannedHousehold, fields: object) => {
  const result = await addTask(h.head, fields);
  if (!result.ok) throw new Error(`Not added: ${JSON.stringify(result)}`);
  return result.taskId;
};

/** The schedule and timing of task `taskId`, as stored. */
const storedOf = async (h: PlannedHousehold, taskId: string) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({ scheduleId: tasks.scheduleId, timing: tasks.timing, rules: schedules.rules })
      .from(tasks)
      .leftJoin(schedules, eq(schedules.id, tasks.scheduleId))
      .where(eq(tasks.id, taskId)),
  );
  if (!row) throw new Error('No such task.');
  return row;
};

/** How many schedules the household has. */
const schedulesOf = async (h: PlannedHousehold) =>
  (await h.inIt((tx) => tx.select({ id: schedules.id }).from(schedules))).length;

/** The version task `taskId` is at now. */
const versionOf = async (h: PlannedHousehold, taskId: string) => {
  const result = await taskToEdit(h.head, { taskId });
  if (!result.ok) throw new Error('No such task.');
  return result.task.version;
};

describe('tasks that share a schedule (ADR-0004 §1, clarification)', () => {
  it('follow one schedule, each with its own timing, and the list says which', async () => {
    const h = await plannedHousehold(db);
    const outId = await added(h, out);
    const backId = await added(h, back(outId));
    const [outRow, backRow] = [await storedOf(h, outId), await storedOf(h, backId)];
    expect(backRow.scheduleId).toBe(outRow.scheduleId);
    expect(await schedulesOf(h)).toBe(1);
    expect(await listTasks(h.adult)).toMatchObject({
      tasks: [
        { name: 'Bring the bins in', frequency: 'weekly', sharedWith: ['Put the bins out'] },
        { name: 'Put the bins out', frequency: 'weekly', sharedWith: ['Bring the bins in'] },
      ],
      shareable: [
        { id: backId, name: 'Bring the bins in' },
        { id: outId, name: 'Put the bins out' },
      ],
    });
    expect(await taskToEdit(h.head, { taskId: backId })).toMatchObject({
      task: { sharedWith: [{ id: outId, name: 'Put the bins out' }] },
      shareable: [],
    });
  });

  it('are planned on the same dates, each in its own window', async () => {
    const h = await plannedHousehold(db);
    const outId = await added(h, out);
    const backId = await added(h, back(outId));
    expect(await draftPlan(h.scheduler, { week: week1 })).toMatchObject({ ok: true });
    const planned = await h.inIt((tx) =>
      tx.select({ taskId: occurrences.taskId, date: occurrences.date }).from(occurrences),
    );
    const datesOf = (taskId: string) =>
      planned.filter((o) => o.taskId === taskId).map(({ date }) => date);
    expect(datesOf(outId)).toEqual(['2026-10-14']);
    expect(datesOf(backId)).toEqual(['2026-10-14']);
  });

  it('take the timing of the dates they share any time that week', async () => {
    const h = await plannedHousehold(db);
    const fridge = await added(h, { ...out, frequency: 'monthly', when: 'week' });
    const freezer = await added(h, { ...back(fridge), when: 'week' });
    expect(await storedOf(h, freezer)).toMatchObject({ timing: 'floating' });
  });

  it('refuse a task that has no schedule to share, or isn’t the household’s', async () => {
    const h = await plannedHousehold(db);
    const oven = await added(h, {
      name: 'Clean the oven',
      duration: 40,
      frequency: 'since-last-done',
      everyCount: 6,
      everyUnit: 'weeks',
      start: '2026-10-10',
    });
    const other = await plannedHousehold(db);
    const theirs = await added(other, out);
    for (const sharedWith of [oven, theirs, crypto.randomUUID()]) {
      expect(await addTask(h.head, back(sharedWith))).toEqual({
        ok: false,
        error: 'invalid',
        fields: ['sharedWith'],
      });
    }
    expect(await addTask(h.head, { ...back(oven), sharedWith: undefined })).toEqual({
      ok: false,
      error: 'invalid',
      fields: ['sharedWith'],
    });
  });

  it('change their dates together, or give one dates of its own', async () => {
    const h = await plannedHousehold(db);
    const outId = await added(h, out);
    const backId = await added(h, back(outId));
    // The collection moves to Thursdays: for both.
    const thursdays = { ...out, start: '2026-10-15', taskId: outId };
    const version = await versionOf(h, outId);
    expect(await editTask(h.head, { ...thursdays, version })).toEqual({ ok: true });
    expect(await storedOf(h, backId)).toMatchObject({
      rules: [{ rrule: 'FREQ=WEEKLY', start: '2026-10-15' }],
    });
    // Bringing them in moves to Fridays alone.
    const fridays = {
      ...out,
      ...back(outId),
      frequency: 'weekly',
      start: '2026-10-16',
      ownDates: true,
      taskId: backId,
      version: await versionOf(h, backId),
    };
    expect(await editTask(h.head, fridays)).toEqual({ ok: true });
    expect(await storedOf(h, backId)).toMatchObject({
      rules: [{ rrule: 'FREQ=WEEKLY', start: '2026-10-16' }],
    });
    expect(await storedOf(h, outId)).toMatchObject({
      rules: [{ rrule: 'FREQ=WEEKLY', start: '2026-10-15' }],
    });
    expect(await schedulesOf(h)).toBe(2);
  });

  it('refuse a form of one loaded before their dates changed through the other (ADR-0019 §5)', async () => {
    const h = await plannedHousehold(db);
    const outId = await added(h, out);
    const backId = await added(h, back(outId));
    const loaded = await versionOf(h, backId);
    const thursdays = { ...out, start: '2026-10-15', taskId: outId };
    expect(await editTask(h.head, { ...thursdays, version: await versionOf(h, outId) })).toEqual({
      ok: true,
    });
    // It showed Wednesdays, and sends them back with another name.
    const renamed = {
      ...{ ...back(outId), frequency: 'weekly', start: '2026-10-14' },
      ...{ name: 'Fetch the bins', taskId: backId },
    };
    const late = await editTask(h.head, { ...renamed, version: loaded });
    expect(late).toMatchObject({
      ok: false,
      error: 'conflict',
      current: { name: 'Bring the bins in', start: Temporal.PlainDate.from('2026-10-15') },
    });
    expect(await storedOf(h, outId)).toMatchObject({ rules: [{ start: '2026-10-15' }] });
    // From the version they have now, the head has seen the change, and may undo it.
    const version = late.ok || late.error !== 'conflict' ? 0 : late.current.version;
    expect(await editTask(h.head, { ...renamed, version })).toEqual({ ok: true });
    expect(await storedOf(h, outId)).toMatchObject({ rules: [{ start: '2026-10-14' }] });
  });

  it('don’t get in each other’s way while the dates they share stay (ADR-0019 §5)', async () => {
    const h = await plannedHousehold(db);
    const outId = await added(h, out);
    const backId = await added(h, back(outId));
    const third = await added(h, { ...back(outId), name: 'Wash the bins' });
    const loaded = await versionOf(h, backId);
    // Another name for one, and dates of its own for another.
    const version = await versionOf(h, outId);
    const renamed = { ...out, name: 'Take the bins out', taskId: outId, version };
    expect(await editTask(h.head, renamed)).toEqual({ ok: true });
    const apart = {
      ...{ ...back(outId), name: 'Wash the bins', frequency: 'weekly', start: '2026-10-16' },
      ...{ ownDates: true, taskId: third, version: await versionOf(h, third) },
    };
    expect(await editTask(h.head, apart)).toEqual({ ok: true });
    const longer = { ...back(outId), frequency: 'weekly', start: '2026-10-14', duration: 10 };
    expect(await editTask(h.head, { ...longer, taskId: backId, version: loaded })).toEqual({
      ok: true,
    });
  });

  it('ask again before one is removed, once their dates changed through the other (ADR-0019 §5)', async () => {
    const h = await plannedHousehold(db);
    const outId = await added(h, out);
    const backId = await added(h, back(outId));
    const confirmed = await versionOf(h, backId);
    const thursdays = { ...out, start: '2026-10-15', taskId: outId };
    await editTask(h.head, { ...thursdays, version: await versionOf(h, outId) });
    const refused = await removeTask(h.head, { taskId: backId, version: confirmed });
    expect(refused).toMatchObject({
      ok: false,
      error: 'conflict',
      current: { start: Temporal.PlainDate.from('2026-10-15') },
    });
    const version = await versionOf(h, backId);
    expect(await removeTask(h.head, { taskId: backId, version })).toEqual({ ok: true });
  });

  it('join another task’s schedule, leaving their own to go', async () => {
    const h = await plannedHousehold(db);
    const outId = await added(h, out);
    const backId = await added(h, { ...back(outId), frequency: 'weekly', start: '2026-10-16' });
    expect(await schedulesOf(h)).toBe(2);
    const version = await versionOf(h, backId);
    expect(await editTask(h.head, { ...back(outId), taskId: backId, version })).toEqual({
      ok: true,
    });
    expect((await storedOf(h, backId)).scheduleId).toBe((await storedOf(h, outId)).scheduleId);
    expect(await schedulesOf(h)).toBe(1);
    // Saved again unchanged, it keeps its version.
    const now = await versionOf(h, backId);
    expect(await editTask(h.head, { ...back(outId), taskId: backId, version: now })).toEqual({
      ok: true,
    });
    expect(await versionOf(h, backId)).toBe(now);
  });

  it('keep the schedule while a task is on it, and let it go with the last', async () => {
    const h = await plannedHousehold(db);
    const outId = await added(h, out);
    const backId = await added(h, back(outId));
    const counted = {
      ...back(outId),
      frequency: 'since-last-done',
      everyCount: 1,
      everyUnit: 'weeks',
      start: '2026-10-14',
      taskId: backId,
      version: await versionOf(h, backId),
    };
    expect(await editTask(h.head, counted)).toEqual({ ok: true });
    expect(await schedulesOf(h)).toBe(1);
    expect(
      await removeTask(h.head, { taskId: outId, version: await versionOf(h, outId) }),
    ).toMatchObject({ ok: true });
    expect(await schedulesOf(h)).toBe(0);
  });
});

/** Waits until `count` connections to this database wait for another one's lock. */
const blocked = (count: number) =>
  expect
    .poll(
      async () => {
        const { rows } = await db.execute(
          sql`select pid from pg_stat_activity
          where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
        );
        return rows.length;
      },
      { timeout: 4_000 },
    )
    .toBe(count);

describe('new dates for tasks that share them, at the same moment as another change (TEST-10)', () => {
  /**
   * Sends `first`, then `second`, while another transaction holds what `hold` locks, and lets go
   * once both wait, so the two overlap every time.
   */
  const overlapping = async <A, B>(
    h: PlannedHousehold,
    hold: (tx: Transaction) => Promise<unknown>,
    first: () => Promise<A>,
    second: () => Promise<B>,
  ) => {
    let both!: Promise<[PromiseSettledResult<A>, PromiseSettledResult<B>]>;
    await h.inIt(async (tx) => {
      await hold(tx);
      const one = first();
      one.catch(() => undefined);
      await blocked(1);
      both = Promise.allSettled([one, second()]);
      await blocked(2);
    });
    return both;
  };

  /** Holds the household's schedules, or task `taskId`. */
  const theSchedules = (tx: Transaction) => tx.select().from(schedules).for('update');
  const theTask = (taskId: string) => (tx: Transaction) =>
    tx.select().from(tasks).where(eq(tasks.id, taskId)).for('update');

  const saved = { status: 'fulfilled', value: { ok: true } };
  const told = { status: 'fulfilled', value: { ok: false, error: 'conflict' } };

  /** The bins' two tasks, and what puts them out, and so both, on Thursdays. */
  const bins = async (h: PlannedHousehold, fields: object = {}) => {
    const outId = await added(h, { ...out, ...fields });
    const backId = await added(h, { ...back(outId), ...fields });
    const version = await versionOf(h, outId);
    const thursdays = { ...out, ...fields, start: '2026-10-15', taskId: outId, version };
    return { outId, backId, toThursdays: () => editTask(h.head, thursdays) };
  };

  it('are saved, and other new dates through the other task are told', async () => {
    const h = await plannedHousehold(db);
    const { outId, backId, toThursdays } = await bins(h);
    const fridays = {
      ...{ ...back(outId), frequency: 'weekly', start: '2026-10-16' },
      ...{ taskId: backId, version: await versionOf(h, backId) },
    };
    const results = await overlapping(h, theSchedules, toThursdays, () =>
      editTask(h.head, fridays),
    );
    expect(results).toMatchObject([saved, told]);
  });

  it('are saved, and another name for the other task is told', async () => {
    const h = await plannedHousehold(db);
    const { outId, backId, toThursdays } = await bins(h);
    const renamed = {
      ...{ ...back(outId), name: 'Fetch the bins', taskId: backId },
      version: await versionOf(h, backId),
    };
    const results = await overlapping(h, theSchedules, toThursdays, () =>
      editTask(h.head, renamed),
    );
    expect(results).toMatchObject([saved, told]);
  });

  it('are saved, and removing the same task asks again', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h, out);
    const seen = { taskId, version: await versionOf(h, taskId) };
    const results = await overlapping(
      h,
      theSchedules,
      () => editTask(h.head, { ...out, ...seen, start: '2026-10-15' }),
      () => removeTask(h.head, seen),
    );
    expect(results).toMatchObject([saved, told]);
  });

  it('are saved, and removing the task it links to, on the same schedule, asks again', async () => {
    const h = await plannedHousehold(db);
    const { outId, backId } = await bins(h);
    const linked = { ...out, taskId: outId, linkedTo: backId };
    const version = await versionOf(h, outId);
    expect(await editTask(h.head, { ...linked, version })).toEqual({ ok: true });
    const seen = { taskId: backId, version: await versionOf(h, backId) };
    const now = await versionOf(h, outId);
    const results = await overlapping(
      h,
      theTask(outId),
      () => editTask(h.head, { ...linked, version: now, start: '2026-10-15' }),
      () => removeTask(h.head, seen),
    );
    expect(results).toMatchObject([saved, told]);
  });

  it('are saved, and so is removing the area both tasks are in', async () => {
    const h = await plannedHousehold(db);
    await addArea(h.head, { name: 'Outdoor' });
    const listed = await listAreas(h.head);
    const [area] = listed.ok ? listed.areas : [];
    if (!area) throw new Error('No area');
    await bins(h, { areaId: area.id });
    const inArea = await h.inIt((tx) =>
      tx.select({ id: tasks.id, name: tasks.name }).from(tasks).where(eq(tasks.areaId, area.id)),
    );
    // Through the one read last, so that removing the area holds the other by then.
    const last = inArea.at(-1);
    if (!last) throw new Error('No tasks');
    const thursdays = {
      ...{ ...out, name: last.name, start: '2026-10-15', areaId: area.id },
      ...{ taskId: last.id, version: await versionOf(h, last.id) },
    };
    const results = await overlapping(
      h,
      theTask(last.id),
      () => editTask(h.head, thursdays),
      () => removeArea(h.head, { areaId: area.id }),
    );
    expect(results).toMatchObject([saved, saved]);
    const left = await h.inIt((tx) => tx.select({ areaId: tasks.areaId }).from(tasks));
    expect(left).toEqual([{ areaId: null }, { areaId: null }]);
  });
});
