import { households, members, taskConstraints, tasks, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannedHousehold } from '../plans/testing';
import { areaNamesByLanguage as areaNames } from '../testing';
import { addTemplates } from './add-templates';
import { calendarTasks, setCalendarDays } from './calendar-tasks';
import { editTask } from './edit-task';

// Setup's step 5: the tasks that usually follow an outside calendar, and setting their days
// (ADR-0007 §2, §6; ADR-0004 §2–§4), on a real database (TEST-11). Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

type Household = Awaited<ReturnType<typeof plannedHousehold>>;

/** Adds a copy of `template`, and gives its id. */
const added = async (h: Household, template: string) => {
  const result = await addTemplates(h.head, { templates: [{ template }], areaNames });
  const id = result.ok ? result.taskIds[0] : undefined;
  if (!id) throw new Error('Not added');
  return id;
};

/** The tasks of step 5, as `h`'s head sees them. */
const listed = async (h: Household) => {
  const result = await calendarTasks(h.head);
  if (!result.ok) throw new Error(`No tasks: ${result.error}`);
  return result.tasks;
};

/** The one task of step 5. */
const only = async (h: Household) => {
  const [task, ...others] = await listed(h);
  if (!task || others.length > 0) throw new Error('Not one task');
  return task;
};

/** The 2nd and 4th Tuesday of the month, from Tuesday 13 October 2026, without 10 November. */
const tuesdays = {
  rules: [{ kind: 'weekdays-of-month', every: 1, which: [2, 4], day: 2, start: '2026-10-13' }],
  extraDates: ['2026-11-12'],
  exceptionDates: ['2026-11-10'],
};

/** The members a head's powers are refused to (ADR-0001 §2, ADR-0010 §3, ADR-0018 §4). */
const notHeads = (h: Household) => [
  { ...h.head.member, twoFactor: false },
  { ...h.head.member, role: 'adult' as const },
  { ...h.head.member, role: 'child' as const },
  { ...h.head.member, hasAccount: false },
];

describe('calendarTasks (ADR-0007 §2 step 5)', () => {
  it('gives the copies that follow an outside calendar, renamed or not, until removed', async () => {
    const h = await plannedHousehold(db);
    await added(h, 'cook-dinner');
    await h.task('Take the bins in', 5, 'weekly', '2026-10-12');
    const paper = await added(h, 'bin-paper');
    const general = await added(h, 'bin-general');
    await h.inIt((tx) => tx.update(tasks).set({ name: 'Bins' }).where(eq(tasks.id, general)));
    expect((await listed(h)).map(({ id, name }) => [id, name])).toEqual([
      [general, 'Bins'],
      [paper, undefined],
    ]);
    await h.inIt((tx) => tx.update(tasks).set({ removed: true }).where(eq(tasks.id, general)));
    // On its simple frequency until its days are set, the evening before each date.
    const task = await only(h);
    expect(task).toMatchObject({ id: paper, template: 'bin-paper', frequency: 'monthly' });
    expect(task.window?.from.dayOffset).toBe(-1);
    expect(task.starts.earliest.toString()).toBe('2026-10-08');
    expect(task.dates.latest.toString()).toBe('2028-10-08');
  });

  it('is for heads only, and shows no other household’s tasks (TEST-4)', async () => {
    const h = await plannedHousehold(db);
    await added(h, 'bin-paper');
    for (const member of notHeads(h)) {
      expect(await calendarTasks({ ...h.head, member })).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
    expect(await listed(await plannedHousehold(db))).toEqual([]);
  });
});

describe('setCalendarDays (ADR-0007 §2 step 5)', () => {
  it('puts the task on its calendar’s days and leaves the rest of it as it is', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h, 'bin-recycling');
    const other = await added(h, 'cook-dinner');
    await h.inIt(async (tx) => {
      await tx.update(tasks).set({ linkedTo: other }).where(eq(tasks.id, taskId));
      await tx.insert(taskConstraints).values({
        householdId: h.householdId,
        taskId,
        memberId: h.alex,
        constraint: 'excluded',
      });
    });
    const before = await only(h);
    expect(await setCalendarDays(h.head, { taskId, version: before.version, ...tuesdays })).toEqual(
      { ok: true },
    );
    const after = await only(h);
    expect(after.frequency).toBe('advanced');
    expect(JSON.parse(JSON.stringify(after.schedule))).toEqual(tuesdays);
    // Its name still its template's, its times the evening before, who does it, and the rest.
    const rest = (task: typeof after) => {
      const { template, name, duration, areaId, onMiss, window } = task;
      const { minimumAge, constraints, linkedTo } = task;
      return JSON.stringify({
        ...{ template, name, duration, areaId, onMiss, window },
        ...{ minimumAge, constraints, linkedTo },
      });
    };
    expect(rest(after)).toBe(rest(before));
    expect(after).toMatchObject({ template: 'bin-recycling', onMiss: 'lapse', linkedTo: other });
    expect(after.constraints).toEqual([{ memberId: h.alex, constraint: 'excluded' }]);
  });

  it('keeps the name a head gave the task', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h, 'bin-recycling');
    await h.inIt((tx) => tx.update(tasks).set({ name: 'Bins' }).where(eq(tasks.id, taskId)));
    const { version } = await only(h);
    expect(await setCalendarDays(h.head, { taskId, version, ...tuesdays })).toEqual({ ok: true });
    expect(await only(h)).toMatchObject({ name: 'Bins', frequency: 'advanced' });
  });

  it('drops a link to a task since removed, as the task’s own page does (ADR-0001 §7)', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h, 'bin-recycling');
    const other = await added(h, 'cook-dinner');
    await h.inIt(async (tx) => {
      await tx.update(tasks).set({ linkedTo: other }).where(eq(tasks.id, taskId));
      await tx.update(tasks).set({ removed: true }).where(eq(tasks.id, other));
    });
    const { version } = await only(h);
    expect(await setCalendarDays(h.head, { taskId, version, ...tuesdays })).toEqual({ ok: true });
    expect((await only(h)).linkedTo).toBeUndefined();
  });

  it('drops the constraint of someone who left, as the task’s own page does (ADR-0001 §3)', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h, 'bin-recycling');
    const { householdId } = h;
    await h.inIt(async (tx) => {
      await tx.insert(taskConstraints).values([
        { householdId, taskId, memberId: h.robin, constraint: 'allowed' },
        { householdId, taskId, memberId: h.alex, constraint: 'excluded' },
      ]);
      // As one who left before their constraints went with them.
      await tx
        .update(members)
        .set({ leftAt: new Date('2026-10-07T00:00:00Z'), accountId: null, sharePercent: null })
        .where(eq(members.id, h.alex));
    });
    const { version } = await only(h);
    expect(await setCalendarDays(h.head, { taskId, version, ...tuesdays })).toEqual({ ok: true });
    expect((await only(h)).constraints).toEqual([{ memberId: h.robin, constraint: 'allowed' }]);
  });

  it('changes the dates of the tasks that share them too, unless it gets its own (ADR-0004 §1)', async () => {
    const h = await plannedHousehold(db);
    const paper = await added(h, 'bin-paper');
    const general = await added(h, 'bin-general');
    const of = async (id: string) => {
      const task = (await listed(h)).find((t) => t.id === id);
      if (!task) throw new Error('Not listed');
      return task;
    };
    const shared = await editTask(h.head, {
      taskId: general,
      version: (await of(general)).version,
      duration: 5,
      frequency: 'shared',
      sharedWith: paper,
      onMiss: 'lapse',
    });
    expect(shared).toEqual({ ok: true });
    const set = async (days: object) =>
      setCalendarDays(h.head, { taskId: paper, version: (await of(paper)).version, ...days });
    const before = await of(general);
    expect(await set(tuesdays)).toEqual({ ok: true });
    expect((await of(general)).schedule).toEqual((await of(paper)).schedule);
    // Its page loaded before, which has the dates it had, is told of the change (ADR-0019 §5).
    expect(
      await setCalendarDays(h.head, {
        taskId: general,
        version: before.version,
        ...tuesdays,
        extraDates: [],
      }),
    ).toMatchObject({ ok: false, error: 'conflict' });
    expect(await set({ ...tuesdays, exceptionDates: [], ownDates: true })).toEqual({ ok: true });
    expect((await of(paper)).schedule?.exceptionDates).toEqual([]);
    expect((await of(general)).schedule?.exceptionDates.map(String)).toEqual(['2026-11-10']);
    expect((await of(general)).sharedWith).toEqual([]);
  });

  it('names the fields it refuses, and writes nothing (CODE-12)', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h, 'bin-paper');
    const { version } = await only(h);
    const [rule] = tuesdays.rules;
    for (const [days, fields] of [
      [{}, ['rules']],
      [{ rules: [{ kind: 'weeks', every: 1, days: [], start: '2026-10-13' }] }, ['rules']],
      [{ rules: [{ ...rule, start: '2026-10-07' }] }, ['rules']],
      [{ ...tuesdays, extraDates: ['2026-10-07'] }, ['extraDates']],
      [{ ...tuesdays, exceptionDates: ['2028-10-09'] }, ['exceptionDates']],
    ] as const) {
      expect(await setCalendarDays(h.head, { taskId, version, ...days })).toEqual({
        ok: false,
        error: 'invalid',
        fields,
      });
    }
    expect(await only(h)).toMatchObject({ frequency: 'monthly', version });
  });

  it('refuses days for a task changed meanwhile, and gives it as it is now (ADR-0019 §5)', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h, 'bin-paper');
    const { version } = await only(h);
    expect(await setCalendarDays(h.head, { taskId, version, ...tuesdays })).toEqual({ ok: true });
    const late = await setCalendarDays(h.head, {
      taskId,
      version,
      ...tuesdays,
      exceptionDates: [],
    });
    expect(late).toMatchObject({
      ok: false,
      error: 'conflict',
      current: { version: version + 1, frequency: 'advanced' },
    });
    expect((await only(h)).schedule?.exceptionDates).toHaveLength(1);
  });

  it('is for heads, and for their household’s tasks that follow an outside calendar (TEST-4)', async () => {
    const h = await plannedHousehold(db);
    const taskId = await added(h, 'bin-paper');
    const dinner = await added(h, 'cook-dinner');
    const { version } = await only(h);
    for (const member of notHeads(h)) {
      expect(
        await setCalendarDays({ ...h.head, member }, { taskId, version, ...tuesdays }),
      ).toEqual({ ok: false, error: 'not-allowed' });
    }
    const neighbour = await plannedHousehold(db);
    const notFound = { ok: false, error: 'not-found' };
    expect(await setCalendarDays(neighbour.head, { taskId, version, ...tuesdays })).toEqual(
      notFound,
    );
    for (const id of [dinner, crypto.randomUUID(), 'a-bin', undefined]) {
      expect(await setCalendarDays(h.head, { taskId: id, version: 1, ...tuesdays })).toEqual(
        notFound,
      );
    }
    expect((await only(h)).frequency).toBe('monthly');
  });
});

describe('addTemplates, on what comes next (ADR-0007 §2)', () => {
  it('leads to step 5 in setup only, when a copy follows an outside calendar', async () => {
    const next = async (h: Household, ...keys: string[]) => {
      const list = keys.map((template) => ({ template }));
      const result = await addTemplates(h.head, { templates: list, areaNames });
      return result.ok && result.calendarNext;
    };
    const inSetup = await plannedHousehold(db);
    await inSetup.inIt((tx) => tx.update(households).set({ firstPlanWeek: null }));
    expect(await next(inSetup, 'cook-dinner')).toBe(false);
    expect(await next(inSetup, 'mop', 'bin-paper')).toBe(true);
    const started = await plannedHousehold(db);
    await started.inIt((tx) => tx.update(households).set({ firstPlanWeek: '2026-10-12' }));
    expect(await next(started, 'bin-paper')).toBe(false);
  });
});
