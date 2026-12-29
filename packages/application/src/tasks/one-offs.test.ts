import { activityLog, assignments, notifications, tasks, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq, inArray, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { householdActivity } from '../households/activity';
import type { HouseholdContext } from '../households/membership';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { addOneOff } from './add-one-off';
import { editOneOff } from './edit-one-off';
import { listTasks } from './list-tasks';
import { oneOffToEdit } from './one-off-to-edit';
import { removeOneOff } from './remove-one-off';

// Members add one-off tasks, and change or remove those they added until they are done, heads any
// (ADR-0004 §4, ADR-0006 §3, clarifications), with the activity log naming them (ADR-0018 §5,
// clarification), on a real database (TEST-11). Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// The week of Monday 12 October 2026, the household's first; the clock reads Thursday 8 October.
const week1 = '2026-10-12';

const shelf = { name: 'Fix the shelf', duration: 30, date: '2026-10-14', onMiss: 'roll over' };

/** Adds `fields` as a one-off by `context`, and returns its id. */
const added = async (context: HouseholdContext, fields: object = shelf) => {
  const result = await addOneOff(context, fields);
  if (!result.ok) throw new Error(`Not added: ${result.error}`);
  return result.taskId;
};

/** The one-off `taskId` as stored, or nothing once it is gone. */
const stored = async (h: PlannedHousehold, taskId: string) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({
        name: tasks.name,
        duration: tasks.duration,
        once: tasks.once,
        deadline: tasks.deadline,
        onMiss: tasks.onMiss,
        timing: tasks.timing,
        addedBy: tasks.addedBy,
        removed: tasks.removed,
        version: tasks.version,
      })
      .from(tasks)
      .where(eq(tasks.id, taskId)),
  );
  return row;
};

/** The household's log entries about one-offs: who, what and which task, oldest first. */
const logged = async (h: PlannedHousehold) => {
  const rows = await h.inIt((tx) =>
    tx
      .select({
        actor: activityLog.actorId,
        action: activityLog.action,
        task: activityLog.taskName,
      })
      .from(activityLog)
      .orderBy(activityLog.at, activityLog.id),
  );
  return rows.filter((row) => row.action.startsWith('one-off.'));
};

/** Plans and publishes week 1, then moves to Wednesday 14 October and does `taskId` as Alex. */
const done = async (h: PlannedHousehold, taskId: string) => {
  await draftPlan(h.scheduler, { week: week1 });
  await publishPlan(h.scheduler, { week: week1 });
  h.clock.advance({ hours: 6 * 24 });
  const [occurrence] = await h.inIt((tx) =>
    tx.query.occurrences.findMany({ where: (o, { eq: is }) => is(o.taskId, taskId) }),
  );
  if (!occurrence) throw new Error('Not planned');
  expect(await completeOccurrence(h.adult, { occurrence: occurrence.id })).toMatchObject({
    ok: true,
  });
};

describe('addOneOff (ADR-0004 §4, ADR-0006 §3)', () => {
  it('adds a one-off on its date, as the member who added it, and logs it by name', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult, { ...shelf, deadline: '2026-10-30', onMiss: 'lapse' });
    expect(await stored(h, taskId)).toEqual({
      name: 'Fix the shelf',
      duration: 30,
      once: '2026-10-14',
      deadline: '2026-10-30',
      onMiss: 'lapse',
      timing: 'flexible',
      addedBy: h.alex,
      removed: false,
      version: 1,
    });
    expect(await logged(h)).toEqual([
      { actor: h.alex, action: 'one-off.added', task: 'Fix the shelf' },
    ]);
  });

  it('is flexible within its week without a deadline, and the next draft of that week plans it', async () => {
    const h = await plannedHousehold(db);
    expect(await stored(h, await added(h.adult))).toMatchObject({ deadline: null });
    await draftPlan(h.scheduler, { week: week1 });
    expect((await h.plan(week1))?.rows.map((row) => row.task)).toEqual(['Fix the shelf']);
  });

  /** What adding `fields` says: the days it can be done on, and where it is. */
  const said = async (h: PlannedHousehold, fields: object = shelf) => {
    const result = await addOneOff(h.adult, fields);
    if (!result.ok) throw new Error(`Not added: ${result.error}`);
    const { days, place } = result;
    return { days: [days.from.toString(), days.to.toString()], place };
  };
  const itsWeek = ['2026-10-12', '2026-10-18'];

  it('says who has it in a published plan, and on which days it can still be done', async () => {
    const h = await plannedHousehold(db);
    // Something to plan, as an empty week has no plan.
    await h.task('Vacuum', 30, 'weekly', week1);
    await h.absent(h.alex, '2026-10-12', '2026-10-18');
    await draftPlan(h.scheduler, { week: week1 });
    // A draft is for heads only: nothing of who has it there.
    expect(await said(h)).toEqual({ days: itsWeek, place: { in: 'later' } });
    await publishPlan(h.scheduler, { week: week1 });
    const robin = { id: h.robin, name: 'Robin' };
    expect(await said(h)).toEqual({ days: itsWeek, place: { in: 'published', member: robin } });
    // From Wednesday, up to its deadline.
    h.clock.advance({ hours: 6 * 24 });
    expect(await said(h, { ...shelf, deadline: '2026-10-15' })).toEqual({
      days: ['2026-10-14', '2026-10-15'],
      place: { in: 'published', member: robin },
    });
    // It can wait until next week, whose draft plans it.
    expect(await said(h, { ...shelf, deadline: '2026-10-20' })).toEqual({
      days: ['2026-10-14', '2026-10-20'],
      place: { in: 'later' },
    });
  });

  it('says that nobody has it when nobody can', async () => {
    const h = await plannedHousehold(db);
    await h.task('Vacuum', 30, 'weekly', week1);
    await draftPlan(h.scheduler, { week: week1 });
    await publishPlan(h.scheduler, { week: week1 });
    await h.absent(h.alex, '2026-10-12', '2026-10-18');
    await h.absent(h.robin, '2026-10-12', '2026-10-18');
    expect(await said(h)).toEqual({ days: itsWeek, place: { in: 'published', member: null } });
  });

  it('promises a plan only where one comes: not while away, nor before the first week', async () => {
    const h = await plannedHousehold(db);
    expect(await said(h)).toEqual({ days: itsWeek, place: { in: 'later' } });
    expect(await said(h, { ...shelf, date: '2026-10-09' })).toEqual({
      days: ['2026-10-08', '2026-10-11'],
      place: { in: 'none' },
    });
    await h.away('2026-10-12', '2026-10-18');
    expect(await said(h)).toEqual({ days: itsWeek, place: { in: 'none' } });
    const setup = await plannedHousehold(db, { started: null });
    expect(await said(setup)).toEqual({ days: itsWeek, place: { in: 'none' } });
  });

  it('is for every member with an account, children included, and no profile without one', async () => {
    const h = await plannedHousehold(db);
    const child = { ...h.adult, member: { ...h.adult.member, role: 'child' as const } };
    expect(await addOneOff(child, shelf)).toMatchObject({ ok: true });
    expect(await addOneOff(h.head, shelf)).toMatchObject({ ok: true });
    const profile = { ...h.adult, member: { ...h.adult.member, hasAccount: false } };
    expect(await addOneOff(profile, shelf)).toEqual({ ok: false, error: 'not-allowed' });
  });

  it('takes a date from today up to a year, and a deadline from its date up to a year from today', async () => {
    const h = await plannedHousehold(db);
    for (const fields of [
      { date: '2026-10-08' },
      { date: '2027-10-08' },
      { date: '2026-10-14', deadline: '2026-10-14' },
      { date: '2026-10-14', deadline: '2027-10-08' },
    ]) {
      expect(await addOneOff(h.adult, { ...shelf, ...fields })).toMatchObject({ ok: true });
    }
    for (const [fields, field] of [
      [{ date: '2026-10-07' }, 'date'],
      [{ date: '2027-10-09' }, 'date'],
      [{ date: '2026-02-30' }, 'date'],
      [{ date: '2026-10-14', deadline: '2026-10-13' }, 'deadline'],
      [{ date: '2026-10-14', deadline: '2027-10-09' }, 'deadline'],
    ] as const) {
      expect(await addOneOff(h.adult, { ...shelf, ...fields })).toEqual({
        ok: false,
        error: 'invalid',
        fields: [field],
      });
    }
  });

  it('names every field that won’t do, in the form’s order, and adds nothing', async () => {
    const h = await plannedHousehold(db);
    expect(
      await addOneOff(h.adult, { name: ' ', duration: 0, date: 'soon', deadline: 3, onMiss: 'x' }),
    ).toEqual({
      ok: false,
      error: 'invalid',
      fields: ['name', 'duration', 'date', 'deadline', 'onMiss'],
    });
    expect(await logged(h)).toEqual([]);
  });
});

describe('editOneOff (ADR-0006 §3, clarification)', () => {
  it('changes the member’s own one-off from the version they saw, without logging it', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult);
    const changed = { ...shelf, name: 'Fix the shelves', duration: 45, deadline: '2026-10-25' };
    expect(await editOneOff(h.adult, { ...changed, taskId, version: 1 })).toMatchObject({
      ok: true,
    });
    expect(await stored(h, taskId)).toMatchObject({
      name: 'Fix the shelves',
      duration: 45,
      deadline: '2026-10-25',
      version: 2,
    });
    // Saved unchanged, it keeps its version; a deadline left out goes.
    expect(await editOneOff(h.adult, { ...changed, taskId, version: 2 })).toEqual({ ok: true });
    expect(await stored(h, taskId)).toMatchObject({ version: 2 });
    expect(
      await editOneOff(h.adult, { ...changed, deadline: undefined, taskId, version: 2 }),
    ).toMatchObject({ ok: true });
    expect(await stored(h, taskId)).toMatchObject({ deadline: null, version: 3 });
    expect(await logged(h)).toEqual([
      { actor: h.alex, action: 'one-off.added', task: 'Fix the shelf' },
    ]);
  });

  it('is for whoever added it until it is done, and for heads with two factors always', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult);
    const robinAsAdult = { ...h.head, member: { ...h.head.member, role: 'adult' as const } };
    const withoutTwoFactors = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    for (const context of [robinAsAdult, withoutTwoFactors]) {
      expect(await editOneOff(context, { ...shelf, taskId, version: 1, name: 'X' })).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
    await done(h, taskId);
    expect(await editOneOff(h.adult, { ...shelf, taskId, version: 1, name: 'X' })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    expect(await editOneOff(h.head, { ...shelf, taskId, version: 1, name: 'X' })).toEqual({
      ok: true,
    });
  });

  it('saves nothing changed since the form was loaded, and gives the one-off now (ADR-0019 §5)', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult);
    await editOneOff(h.head, { ...shelf, taskId, version: 1, name: 'Fix the shelves' });
    expect(await editOneOff(h.adult, { ...shelf, taskId, version: 1, duration: 10 })).toMatchObject(
      {
        ok: false,
        error: 'conflict',
        current: { id: taskId, name: 'Fix the shelves', duration: 30, version: 2 },
      },
    );
    expect(await stored(h, taskId)).toMatchObject({ duration: 30 });
  });

  it('keeps a date that has passed, but moves it to no other past day', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult, { ...shelf, date: '2026-10-08' });
    h.clock.advance({ hours: 3 * 24 });
    const kept = { ...shelf, date: '2026-10-08', taskId, version: 1 };
    expect(await editOneOff(h.adult, { ...kept, date: '2026-10-09' })).toEqual({
      ok: false,
      error: 'invalid',
      fields: ['date'],
    });
    expect(await editOneOff(h.adult, { ...kept, name: 'Fix it' })).toEqual({ ok: true });
    // Nor a deadline that has passed, but the one it has.
    expect(await editOneOff(h.adult, { ...kept, version: 2, deadline: '2026-10-09' })).toEqual({
      ok: false,
      error: 'invalid',
      fields: ['deadline'],
    });
  });

  it('finds no task but a one-off of the household (TEST-4)', async () => {
    const h = await plannedHousehold(db);
    const other = await plannedHousehold(db);
    const theirs = await added(other.adult);
    const vacuum = await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    for (const taskId of [theirs, vacuum, crypto.randomUUID(), 'shelf']) {
      expect(await editOneOff(h.head, { ...shelf, taskId, version: 1 })).toEqual({
        ok: false,
        error: 'not-found',
      });
    }
  });
});

describe('removeOneOff (ADR-0006 §3, clarification)', () => {
  it('removes the member’s own one-off, and logs it by name', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult);
    h.clock.advance({ minutes: 1 });
    expect(await removeOneOff(h.adult, { taskId, version: 1 })).toEqual({ ok: true });
    // Never planned, so nothing keeps it.
    expect(await stored(h, taskId)).toBeUndefined();
    expect(await logged(h)).toEqual([
      { actor: h.alex, action: 'one-off.added', task: 'Fix the shelf' },
      { actor: h.alex, action: 'one-off.removed', task: 'Fix the shelf' },
    ]);
    expect(await removeOneOff(h.adult, { taskId, version: 2 })).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('takes a planned one-off out of this week’s plan (ADR-0001 §1, clarification)', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult);
    await draftPlan(h.scheduler, { week: week1 });
    await publishPlan(h.scheduler, { week: week1 });
    expect(await removeOneOff(h.adult, { taskId, version: 1 })).toEqual({ ok: true });
    expect((await h.plan(week1))?.rows).toEqual([]);
    // Nobody did it, so nothing keeps it.
    expect(await stored(h, taskId)).toBeUndefined();
  });

  it('is for whoever added it until it is done, and for heads with two factors always', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult);
    const robinAsAdult = { ...h.head, member: { ...h.head.member, role: 'adult' as const } };
    expect(await removeOneOff(robinAsAdult, { taskId, version: 1 })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    await done(h, taskId);
    expect(await removeOneOff(h.adult, { taskId, version: 1 })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    // Done, so its work stays in the plan.
    expect(await removeOneOff(h.head, { taskId, version: 1 })).toEqual({ ok: true });
    expect(await stored(h, taskId)).toMatchObject({ removed: true });
    expect((await h.plan(week1))?.rows.map((row) => row.status)).toEqual(['done']);
    expect((await logged(h)).at(-1)).toEqual({
      actor: h.robin,
      action: 'one-off.removed',
      task: 'Fix the shelf',
    });
  });

  it('removes nothing changed since the confirmation was loaded, and needs its version', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult);
    await editOneOff(h.adult, { ...shelf, taskId, version: 1, name: 'Fix the shelves' });
    expect(await removeOneOff(h.adult, { taskId, version: 1 })).toMatchObject({
      ok: false,
      error: 'conflict',
      current: { name: 'Fix the shelves', version: 2 },
    });
    for (const version of [0, 1.5, '2', undefined]) {
      expect(await removeOneOff(h.adult, { taskId, version })).toEqual({
        ok: false,
        error: 'invalid',
      });
    }
    expect(await stored(h, taskId)).toMatchObject({ removed: false });
  });
});

describe('one-offs in the activity log (ADR-0018 §5, clarification)', () => {
  it('shows every member who added or removed which one-off, by its name then', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult);
    await editOneOff(h.adult, { ...shelf, taskId, version: 1, name: 'Fix the shelves' });
    h.clock.advance({ minutes: 1 });
    await removeOneOff(h.head, { taskId, version: 2 });
    const shown = await householdActivity(h.adult);
    if (!shown.ok) throw new Error('Not shown');
    expect(
      shown.entries.map(({ actor, action, task, byReader }) => ({ actor, action, task, byReader })),
    ).toEqual([
      {
        actor: 'Robin',
        action: 'one-off.removed',
        task: { name: 'Fix the shelves' },
        byReader: false,
      },
      { actor: 'Alex', action: 'one-off.added', task: { name: 'Fix the shelf' }, byReader: true },
    ]);
  });
});

/** The household's one-off tasks as `context` sees them in the list. */
const listed = async (context: HouseholdContext) => {
  const result = await listTasks(context);
  if (!result.ok) throw new Error(`Not listed: ${result.error}`);
  return result.oneOffs.map(({ name, done, mayChange }) => ({ name, done, mayChange }));
};

describe('one-offs in the task list (ADR-0006 §3, clarification)', () => {
  it('lists them by date, with who may change them', async () => {
    const h = await plannedHousehold(db);
    await added(h.adult);
    const parcel = {
      ...shelf,
      name: 'Post the parcel',
      date: '2026-10-09',
      deadline: '2026-10-16',
    };
    await added(h.head, parcel);
    const result = await listTasks(h.adult);
    expect(result).toMatchObject({
      mayAddOneOffs: true,
      oneOffs: [
        {
          name: 'Post the parcel',
          date: Temporal.PlainDate.from('2026-10-09'),
          deadline: Temporal.PlainDate.from('2026-10-16'),
          done: false,
          mayChange: false,
        },
        { name: 'Fix the shelf', done: false, mayChange: true },
      ],
    });
    expect(await listed(h.head)).toEqual([
      { name: 'Post the parcel', done: false, mayChange: true },
      { name: 'Fix the shelf', done: false, mayChange: true },
    ]);
  });

  it('keeps a done one-off, marked done, until the next plan week begins', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult);
    await done(h, taskId);
    expect(await listed(h.adult)).toEqual([
      { name: 'Fix the shelf', done: true, mayChange: false },
    ]);
    // Sunday evening, still its week; then Monday 19 October.
    h.clock.advance({ hours: 4 * 24 + 12 });
    expect(await listed(h.adult)).toHaveLength(1);
    h.clock.advance({ hours: 12 });
    expect(await listed(h.adult)).toEqual([]);
  });

  it('drops a one-off that closed as missed, which is no longer to do', async () => {
    const h = await plannedHousehold(db);
    await added(h.adult, { ...shelf, onMiss: 'lapse' });
    await draftPlan(h.scheduler, { week: week1 });
    await publishPlan(h.scheduler, { week: week1 });
    expect(await listed(h.adult)).toHaveLength(1);
    // The next week's draft closes it once that week begins (ADR-0002 §2).
    h.clock.advance({ hours: 11 * 24 });
    await draftPlan(h.scheduler, { week: '2026-10-19' });
    expect(await listed(h.adult)).toEqual([]);
  });

  /** A one-off for Monday or Tuesday, skipped in week 1's published plan: the household is away. */
  const skipped = async (h: PlannedHousehold) => {
    const taskId = await added(h.adult, { ...shelf, date: week1, deadline: '2026-10-13' });
    await h.away(week1, '2026-10-14');
    await draftPlan(h.scheduler, { week: week1 });
    await publishPlan(h.scheduler, { week: week1 });
    return taskId;
  };
  const week2 = '2026-10-19';

  it('keeps one skipped while the household was away, until it is done on a new date (ADR-0005 §5)', async () => {
    const h = await plannedHousehold(db);
    const taskId = await skipped(h);
    // Thursday 15 October, back home.
    h.clock.advance({ hours: 7 * 24 });
    const toDo = { name: 'Fix the shelf', done: false, mayChange: true };
    expect(await listed(h.adult)).toEqual([toDo]);
    const moved = { ...shelf, taskId, version: 1, date: '2026-10-21' };
    expect(await editOneOff(h.adult, moved)).toMatchObject({ ok: true });
    await draftPlan(h.scheduler, { week: week2 });
    await publishPlan(h.scheduler, { week: week2 });
    expect(await listed(h.adult)).toEqual([toDo]);
    h.clock.advance({ hours: 6 * 24 });
    const [row] = (await h.plan(week2))?.rows ?? [];
    expect(row?.date).toBe('2026-10-21');
    expect(await completeOccurrence(h.adult, { occurrence: row?.occurrence })).toMatchObject({
      ok: true,
    });
    expect(await listed(h.adult)).toEqual([{ ...toDo, done: true, mayChange: false }]);
    // The week after, it leaves the list as any done one-off does.
    h.clock.advance({ hours: 7 * 24 });
    expect(await listed(h.adult)).toEqual([]);
  });

  it('plans one skipped while the household was away again, once its deadline is later (ADR-0005 §5)', async () => {
    const h = await plannedHousehold(db);
    const taskId = await skipped(h);
    h.clock.advance({ hours: 7 * 24 });
    const later = { ...shelf, taskId, version: 1, date: week1, deadline: '2026-10-22' };
    expect(await editOneOff(h.adult, later)).toMatchObject({ ok: true });
    expect(await draftPlan(h.scheduler, { week: week2 })).toMatchObject({ planned: true });
    expect((await h.plan(week2))?.rows).toEqual([
      expect.objectContaining({ task: 'Fix the shelf', date: week1, status: 'open' }),
    ]);
    // The end of Thursday 22 October in Brussels.
    expect(await h.occurrences()).toEqual([
      expect.objectContaining({ closedByPlan: null, windowEnd: new Date('2026-10-22T22:00:00Z') }),
    ]);
  });

  /** Whether each one-off in the list is said not to be planned. */
  const notPlanned = async (h: PlannedHousehold) => {
    const result = await listTasks(h.adult);
    if (!result.ok) throw new Error(`Not listed: ${result.error}`);
    return result.oneOffs.map((oneOff) => oneOff.notPlanned);
  };

  it('says one skipped while the household was away isn’t planned, until it gets a new day (ADR-0005 §5)', async () => {
    for (const change of [{ date: '2026-10-21' }, { date: week1, deadline: '2026-10-22' }]) {
      const h = await plannedHousehold(db);
      const taskId = await skipped(h);
      // Thursday 8 October, before the household is away, and Thursday 15 October, back home.
      expect(await notPlanned(h)).toEqual([true]);
      h.clock.advance({ hours: 7 * 24 });
      expect(await notPlanned(h)).toEqual([true]);
      expect(await editOneOff(h.adult, { ...shelf, taskId, version: 1, ...change })).toMatchObject({
        ok: true,
      });
      // Before the next plan is made, and once it is.
      expect(await notPlanned(h)).toEqual([false]);
      await draftPlan(h.scheduler, { week: week2 });
      expect(await notPlanned(h)).toEqual([false]);
    }
  });

  it('says one whose last day passed before a plan was made isn’t planned (ADR-0007 §3)', async () => {
    const h = await plannedHousehold(db);
    await added(h.adult, { ...shelf, date: week1, deadline: '2026-10-13' });
    // Tuesday 13 October, 23:00 in Brussels, and an hour later.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-13T21:00:00Z')));
    expect(await notPlanned(h)).toEqual([false]);
    h.clock.advance({ hours: 1 });
    expect(await notPlanned(h)).toEqual([true]);
    await draftPlan(h.scheduler, { week: week1 });
    expect(await notPlanned(h)).toEqual([true]);
  });

  it('doesn’t say so of one that is planned and moves on once its week is over', async () => {
    const h = await plannedHousehold(db);
    await added(h.adult);
    await draftPlan(h.scheduler, { week: week1 });
    await publishPlan(h.scheduler, { week: week1 });
    h.clock.advance({ hours: 11 * 24 });
    expect(await notPlanned(h)).toEqual([false]);
  });

  it('leaves out a removed one-off', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult);
    await removeOneOff(h.adult, { taskId, version: 1 });
    expect(await listed(h.adult)).toEqual([]);
  });
});

describe('oneOffToEdit (ADR-0006 §3, clarification)', () => {
  it('gives the member who added it the one-off, and the days its date can move to', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult, { ...shelf, deadline: '2026-10-30' });
    expect(await oneOffToEdit(h.adult, { taskId })).toEqual({
      ok: true,
      household: 'Ash Lane',
      oneOff: {
        id: taskId,
        name: 'Fix the shelf',
        duration: 30,
        date: Temporal.PlainDate.from('2026-10-14'),
        deadline: Temporal.PlainDate.from('2026-10-30'),
        onMiss: 'roll over',
        version: 1,
      },
      closed: false,
      dates: {
        earliest: Temporal.PlainDate.from('2026-10-08'),
        latest: Temporal.PlainDate.from('2027-10-08'),
      },
    });
  });

  it('is for whoever may change it, and finds no other task (TEST-4)', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h.adult);
    const robinAsAdult = { ...h.head, member: { ...h.head.member, role: 'adult' as const } };
    expect(await oneOffToEdit(robinAsAdult, { taskId })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    expect(await oneOffToEdit(h.head, { taskId })).toMatchObject({ ok: true });
    const vacuum = await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    for (const id of [vacuum, crypto.randomUUID(), 'shelf']) {
      expect(await oneOffToEdit(h.head, { taskId: id })).toEqual({
        ok: false,
        error: 'not-found',
      });
    }
  });
});

describe('a one-off added once its week has a plan (ADR-0006 §3)', () => {
  /** Ash Lane with dishes on weekdays, its first week published, on Wednesday 14 October. */
  const published = async () => {
    const h = await plannedHousehold(db);
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    await draftPlan(h.scheduler, { week: week1 });
    await publishPlan(h.scheduler, { week: week1 });
    h.clock.advance({ hours: 6 * 24 });
    return h;
  };
  const given = async (h: PlannedHousehold, week = week1) =>
    (await h.plan(week))?.rows.map(({ task, date, member }) => `${task}@${date} ${member ?? '–'}`);

  it('is allocated into this week’s published plan on its own, leaving the rest as it was', async () => {
    const h = await published();
    const before = await given(h);
    await added(h.adult, { ...shelf, date: '2026-10-14' });
    const after = await given(h);
    expect(after?.filter((row) => !row.startsWith('Fix the shelf'))).toEqual(before);
    const [row] = (await h.plan(week1))?.rows.filter((r) => r.task === 'Fix the shelf') ?? [];
    expect(row).toMatchObject({ date: '2026-10-14', status: 'open', cost: 30 });
    expect(['Robin', 'Alex']).toContain(row?.member);
    // It can be done this week, as any task of the plan.
    expect(await completeOccurrence(h.adult, { occurrence: row?.occurrence })).toMatchObject({
      ok: true,
    });
  });

  it('goes to whoever has the least to do this week, counting what is assigned already', async () => {
    const h = await published();
    // Everything this week is Alex's, so the one-off goes to Robin.
    await h.inIt((tx) =>
      tx.update(assignments).set({ memberId: h.alex }).where(isNotNull(assignments.memberId)),
    );
    await added(h.adult, { ...shelf, duration: 10 });
    const [row] = (await h.plan(week1))?.rows.filter((r) => r.task === 'Fix the shelf') ?? [];
    expect(row?.member).toBe('Robin');
  });

  it('goes to a member who is behind first, also when they have more to do (ADR-0002 §3)', async () => {
    const h = await published();
    // Alex has four of the seven dishes, 80 points, and Robin three, 60.
    const rows = (await h.plan(week1))?.rows ?? [];
    const alexs = rows.slice(0, 4).map((row) => row.occurrence);
    await h.inIt(async (tx) => {
      await tx.update(assignments).set({ memberId: h.robin });
      await tx
        .update(assignments)
        .set({ memberId: h.alex })
        .where(inArray(assignments.occurrenceId, alexs));
    });
    await h.correction(h.alex, -200);
    await added(h.adult, shelf);
    const [row] = (await h.plan(week1))?.rows.filter((r) => r.task === 'Fix the shelf') ?? [];
    // The plan catches up on a quarter of 200 points: 80 - 50 is less than 60.
    expect(row).toMatchObject({ member: 'Alex', reason: 'catching up' });
  });

  it('is allocated into next week’s draft too, which moves on to a new version', async () => {
    const h = await published();
    await draftPlan(h.scheduler, { week: '2026-10-19' });
    const version = (await h.plan('2026-10-19'))?.version ?? 0;
    await added(h.adult, { ...shelf, date: '2026-10-20' });
    expect(await h.plan('2026-10-19')).toMatchObject({
      version: version + 1,
      rows: expect.arrayContaining([expect.objectContaining({ task: 'Fix the shelf' })]) as unknown,
    });
  });

  it('floats up to a deadline in a later week, which the drafts place (ADR-0004 §4)', async () => {
    const h = await published();
    const before = await given(h);
    await added(h.adult, { ...shelf, deadline: '2026-10-30' });
    expect(await given(h)).toEqual(before);
    // One whose deadline is in its own week is this week's.
    await added(h.adult, { ...shelf, name: 'Post the parcel', deadline: '2026-10-16' });
    expect((await given(h))?.filter((row) => row.startsWith('Post the parcel'))).toHaveLength(1);
  });

  const week2 = '2026-10-19';
  /** One that can wait until Tuesday of next week. */
  const waits = { ...shelf, deadline: '2026-10-20' };
  const shelfIn = async (h: PlannedHousehold, week: string) =>
    (await h.plan(week))?.rows.filter((row) => row.task === 'Fix the shelf') ?? [];

  it('is allocated into the plan of its last week, once that is made, on its own (ADR-0004 §4)', async () => {
    for (const status of ['draft', 'published']) {
      const h = await published();
      await h.absent(h.alex, week2, '2026-10-25');
      await draftPlan(h.scheduler, { week: week2 });
      if (status === 'published') await publishPlan(h.scheduler, { week: week2 });
      const before = (await h.plan(week2))?.rows;
      const result = await addOneOff(h.adult, waits);
      expect(result).toMatchObject({
        place: status === 'draft' ? { in: 'later' } : { in: 'published', member: { id: h.robin } },
      });
      expect(await shelfIn(h, week1)).toEqual([]);
      expect(await shelfIn(h, week2)).toMatchObject([{ date: '2026-10-14', member: 'Robin' }]);
      const after = (await h.plan(week2))?.rows;
      expect(after?.filter((row) => row.task !== 'Fix the shelf')).toEqual(before);
      // Whoever has it in a published plan hears of it, about that week.
      expect(
        await h.inIt((tx) =>
          tx
            .select({ member: notifications.memberId, week: notifications.week })
            .from(notifications)
            .where(eq(notifications.kind, 'plan.changed')),
        ),
      ).toEqual(status === 'draft' ? [] : [{ member: h.robin, week: week2 }]);
      // Its own window is stored: up to the end of its deadline.
      expect((await h.occurrences()).find((o) => o.task === 'Fix the shelf')).toMatchObject({
        windowEnd: new Date('2026-10-20T22:00:00Z'),
      });
    }
  });

  it('goes to who can do it in that week, or stays there with nobody', async () => {
    const h = await published();
    // Everyone is here this week.
    await h.absent(h.alex, week2, '2026-10-25');
    await draftPlan(h.scheduler, { week: week2 });
    await publishPlan(h.scheduler, { week: week2 });
    await added(h.adult, waits);
    expect(await shelfIn(h, week2)).toMatchObject([{ member: 'Robin' }]);
    await h.absent(h.robin, week2, '2026-10-25');
    await added(h.adult, waits);
    const members = (await shelfIn(h, week2)).map(({ member }) => member);
    expect(new Set(members)).toEqual(new Set(['Robin', null]));
  });

  it('is in this week’s plan if the household is away for every week after it (ADR-0005 §5)', async () => {
    const h = await published();
    await h.away(week2, '2026-10-25');
    const result = await addOneOff(h.adult, { ...waits, onMiss: 'lapse' });
    expect(result).toMatchObject({ place: { in: 'published' } });
    expect(await shelfIn(h, week1)).toHaveLength(1);
  });
});
