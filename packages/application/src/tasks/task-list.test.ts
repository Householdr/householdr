import { readTaskList, repeatValue, taskList } from '@householdr/domain';
import {
  accounts,
  areas,
  households,
  inHousehold,
  passkeys,
  schedules,
  tasks,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHousehold } from '../households/create-household';
import { membership } from '../households/membership';
import {
  areaNamesByLanguage as areaNames,
  catalogueArea,
  settableClock,
  whileThey,
} from '../testing';
import { addTemplates } from './add-templates';
import { editTask } from './edit-task';
import { removeTask } from './remove-task';
import { addList, readList, taskListText, undoList } from './task-list';
import { taskToEdit } from './task-to-edit';

// Bringing in a list of tasks: reading it, adding what a head chose, and taking that back (ADR-0051).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

let next = 0;
/** Thursday 8 October 2026, 10:00 in Brussels. */
const morning = Temporal.Instant.from('2026-10-08T08:00:00Z');

/**
 * A household in Brussels in `language`, and its founding head with two factors, as the guard
 * finds them.
 */
const founded = async (language: 'en' | 'nl' = 'en') => {
  const [account] = await db
    .insert(accounts)
    .values({ name: 'Robin', email: `robin-${String(++next)}@example.org`, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!account) throw new Error('No account');
  await db.insert(passkeys).values({
    userId: account.id,
    publicKey: 'a-key',
    credentialID: `credential-${String(++next)}`,
    counter: 0,
    deviceType: 'singleDevice',
    backedUp: false,
  });
  const result = await createHousehold(
    {
      db,
      actor: { account: account.id, twoFactor: true },
      account: { id: account.id, managed: false, guardians: [] },
    },
    {
      name: 'Ash Lane',
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!result.ok) throw new Error(`Not created: ${result.error}`);
  // In Dutch, as a household can be once Dutch is offered (ADR-0016 §1, §2).
  await inHousehold(db, result.householdId, (tx) => tx.update(households).set({ language }));
  const clock = settableClock(morning);
  const member = await membership({ db, clock }, account.id, result.householdId);
  if (!member) throw new Error('Not a member');
  return {
    db,
    clock,
    householdId: result.householdId,
    member,
  };
};

type Head = Awaited<ReturnType<typeof founded>>;

/** The catalogue's names as far as these tests need them. */
const templateNames = { en: { mop: 'Mop the floor' }, nl: { mop: 'Dweilen' } };

const list =
  'Taak;Hoe vaak;Minuten;Ruimte\nStofzuigen;wekelijks;20;Woonkamer\nOven;om de 10 weken;45;keuken\nRamen;om de 10 weken;60;woonkamer';

const read = (head: Head, text = list) => readList(head, { list: text, templateNames });

/** Sends all the lines of `text` as the page shows them, or as `lines` has them. */
const add = (head: Head, text = list, more: object = {}) => {
  const result = readTaskList(text);
  if (!result.ok) throw new Error(result.error);
  const lines = result.tasks.map(({ repeat, minutes }, line) => ({
    line,
    repeat: repeat && 'read' in repeat ? repeatValue(repeat.read) : 'weekly',
    minutes: minutes && 'read' in minutes ? minutes.read : 15,
  }));
  return addList(head, { list: text, lines, seen: [], areaNames, templateNames, ...more });
};

/** Adds the list, and gives what was added. */
const added = async (head: Head, text = list) => {
  const result = await add(head, text);
  if (!result.ok) throw new Error(`Not added: ${result.error}`);
  return result;
};

/** What the household has: its tasks with the name of their area, by name, and how many schedules. */
const stored = (head: Head) =>
  inHousehold(db, head.householdId, async (tx) => ({
    tasks: (
      await tx
        .select({ name: tasks.name, area: areas.name, removed: tasks.removed })
        .from(tasks)
        .leftJoin(areas, eq(areas.id, tasks.areaId))
    ).toSorted((a, b) => String(a.name).localeCompare(String(b.name))),
    areas: (await tx.select({ name: areas.name }).from(areas)).map(({ name }) => name).toSorted(),
    schedules: (await tx.select({ id: schedules.id }).from(schedules)).length,
  }));

/** The task `taskId` as its page shows it. */
const shown = async (head: Head, taskId = '') => {
  const result = await taskToEdit(head, { taskId });
  if (!result.ok) throw new Error(`Not shown: ${result.error}`);
  return result.task;
};

/** What `work` gives to each who isn't a head with two factors, as of when it changes something. */
const notHeads = async <Result>(head: Head, work: (context: Head) => Promise<Result>) => [
  await work({ ...head, member: { ...head.member, twoFactor: false } }),
  await whileThey(head, { role: 'adult' }, work),
  await whileThey(head, { role: 'child' }, work),
  await whileThey(head, { hasAccount: false }, work),
];
const refused = Array.from({ length: 4 }, () => ({ ok: false, error: 'not-allowed' }));

describe('readList (ADR-0051 §1, §3)', () => {
  it('shows what the list says, and adds nothing', async () => {
    const head = await founded();
    expect(await read(head)).toMatchObject({
      ok: true,
      household: 'Ash Lane',
      tasks: [
        { name: 'Stofzuigen', repeat: { read: 'weekly' }, minutes: { read: 20 } },
        { name: 'Oven' },
        { name: 'Ramen' },
      ],
      leftOut: { headings: [], others: 0 },
    });
    expect((await stored(head)).tasks).toEqual([]);
  });

  it('says which names the household has, in any language, and which are twice in the list', async () => {
    const head = await founded();
    await added(head, 'Vacuum');
    await addTemplates(head, { templates: [{ template: 'mop' }], areaNames });
    const result = await read(head, 'VACUUM\ndweilen\nmop the floor\nBeds\nbeds\nSink');
    expect(result.ok && result.tasks.map(({ known }) => known)).toEqual([
      'household',
      'household',
      'household',
      undefined,
      'list',
      undefined,
    ]);
  });

  it('doesn’t count a task that was removed, or another household’s', async () => {
    const [head, neighbour] = [await founded(), await founded()];
    const { taskIds } = await added(head, 'Vacuum');
    await added(neighbour, 'Mop');
    await removeTask(head, { taskId: taskIds[0], version: 1 });
    const result = await read(head, 'Vacuum\nMop');
    expect(result.ok && result.tasks.map(({ known }) => known)).toEqual([undefined, undefined]);
  });

  it('passes on why a list can’t be read', async () => {
    const head = await founded();
    expect(await read(head, ' ')).toEqual({ ok: false, error: 'empty' });
  });

  it('is for heads with two factors only (ADR-0001 §2, ADR-0010 §3)', async () => {
    expect(await notHeads(await founded(), (other) => read(other))).toEqual(refused);
  });

  it('takes the text of a file up to its limit (§6)', () => {
    expect(taskListText(new TextEncoder().encode('Mop'))).toBe('Mop');
    expect(taskListText(new Uint8Array(taskList.bytes + 1))).toBeUndefined();
  });
});

describe('addList (ADR-0051 §4)', () => {
  it('adds each task as its form would, from today, with its area', async () => {
    const head = await founded('nl');
    const kitchen = await catalogueArea(head, 'kitchen');
    const { taskIds, areaIds } = await added(head);
    const [vacuum, oven, windows] = await Promise.all(taskIds.map((id) => shown(head, id)));
    expect(vacuum).toMatchObject({
      name: 'Stofzuigen',
      duration: 20,
      frequency: 'weekly',
      start: Temporal.PlainDate.from('2026-10-08'),
      onMiss: 'roll over',
      areaId: areaIds[0],
    });
    expect(vacuum?.window).toBeUndefined();
    // Spread across their 10 weeks, as nobody said when they were last done (ADR-0004 §8).
    expect(oven).toMatchObject({
      frequency: 'since-last-done',
      every: { count: 10, unit: 'weeks' },
      start: Temporal.PlainDate.from('2026-10-08'),
      areaId: kitchen,
    });
    expect(windows).toMatchObject({
      start: Temporal.PlainDate.from('2026-11-12'),
      // The same area as the first, whatever the case.
      areaId: areaIds[0],
    });
    expect(areaIds).toHaveLength(1);
    expect((await stored(head)).areas).toEqual(['Woonkamer', null]);
  });

  it('adds only the lines chosen, with what was filled in', async () => {
    const head = await founded();
    const lines = [{ line: 1, repeat: '3 days', minutes: 5 }];
    const result = await add(head, 'Mop\nSink; often', { lines });
    if (!result.ok) throw new Error(result.error);
    expect(await shown(head, result.taskIds[0])).toMatchObject({
      name: 'Sink; often',
      duration: 5,
      every: { count: 3, unit: 'days' },
    });
    expect((await stored(head)).tasks).toHaveLength(1);
  });

  it('adds nothing when one line isn’t filled in, and says which', async () => {
    const head = await founded();
    const lines = [
      { line: 0, repeat: '', minutes: 0 },
      { line: 1, repeat: 'weekly', minutes: 10 },
      { line: 2, repeat: 'weekly', minutes: Number.NaN },
    ];
    expect(await add(head, 'A\nB\nC', { lines: lines.slice(0, 2) })).toEqual({
      ok: false,
      error: 'fields',
      lines: [{ line: 0, fields: ['repeat', 'minutes'] }],
    });
    expect((await stored(head)).tasks).toEqual([]);
  });

  it('refuses names the household got meanwhile, unless they were said to be there', async () => {
    const head = await founded();
    await added(head, 'Vacuum');
    expect(await add(head, 'Mop\nvacuum')).toEqual({ ok: false, error: 'known', lines: [1] });
    expect((await stored(head)).tasks).toHaveLength(1);
    expect(await add(head, 'Mop\nvacuum', { seen: [1] })).toMatchObject({ ok: true });
    expect((await stored(head)).tasks).toHaveLength(3);
  });

  it('adds a list that is sent twice at the same moment once (CODE-3)', async () => {
    const head = await founded();
    const results = await Promise.all([add(head), add(head)]);
    expect(results.map(({ ok }) => ok).toSorted()).toEqual([false, true]);
    expect((await stored(head)).tasks).toHaveLength(3);
  });

  it('refuses what no form sends', async () => {
    const head = await founded();
    const line = { line: 0, repeat: 'weekly', minutes: 10 };
    expect(await add(head, 'Mop', { lines: [] })).toEqual({ ok: false, error: 'none' });
    for (const more of [
      { lines: [{ ...line, line: 1 }] },
      { lines: [{ ...line, line: -1 }] },
      { lines: [line, line] },
      { list: '' },
      { list: 'a'.repeat(taskList.name + 1) },
      { areaNames: {} },
    ]) {
      expect(await add(head, 'Mop', more)).toEqual({ ok: false, error: 'invalid' });
    }
    expect((await stored(head)).tasks).toEqual([]);
  });

  it('is for heads with two factors only (ADR-0001 §2, ADR-0010 §3)', async () => {
    const head = await founded();
    expect(await notHeads(head, (other) => add(other))).toEqual(refused);
    // Someone who was a head when the form came in, but isn't any more (ADR-0017 §2).
    expect(await whileThey(head, { role: 'adult' }, () => add(head))).toEqual(refused[0]);
    expect((await stored(head)).tasks).toEqual([]);
  });
});

describe('undoList (ADR-0051 §5)', () => {
  it('takes back the tasks, their schedules and the new areas', async () => {
    const head = await founded();
    await added(head, 'Vacuum');
    const before = await stored(head);
    expect(await undoList(head, await added(head))).toEqual({ ok: true, removed: 3, kept: 0 });
    expect(await stored(head)).toEqual(before);
  });

  it('leaves a task someone changed since, with its area', async () => {
    const head = await founded();
    const result = await added(head);
    const changed = await editTask(head, {
      taskId: result.taskIds[0],
      version: 1,
      name: 'Stofzuigen',
      duration: 25,
      areaId: result.areaIds[0],
      frequency: 'weekly',
      start: '2026-10-08',
      onMiss: 'roll over',
    });
    expect(changed).toMatchObject({ ok: true });
    await removeTask(head, { taskId: result.taskIds[1], version: 1 });
    expect(await undoList(head, result)).toEqual({ ok: true, removed: 1, kept: 1 });
    expect(await stored(head)).toMatchObject({
      tasks: [{ name: 'Stofzuigen', area: 'Woonkamer' }],
      areas: ['Woonkamer'],
    });
    expect(await undoList(head, result)).toEqual({ ok: true, removed: 0, kept: 1 });
  });

  it('touches no other household’s tasks or areas (SEC-9)', async () => {
    const [head, neighbour] = [await founded(), await founded()];
    const theirs = await added(neighbour);
    expect(await undoList(head, theirs)).toEqual({ ok: true, removed: 0, kept: 0 });
    expect((await stored(neighbour)).tasks).toHaveLength(3);
  });

  it('is for heads with two factors only, and refuses what no form sends', async () => {
    const head = await founded();
    const result = await added(head);
    expect(await notHeads(head, (other) => undoList(other, result))).toEqual(refused);
    expect(await whileThey(head, { role: 'adult' }, () => undoList(head, result))).toEqual(
      refused[0],
    );
    for (const input of [{}, { taskIds: [], areaIds: [] }, { taskIds: ['1'], areaIds: [] }]) {
      expect(await undoList(head, input)).toEqual({ ok: false, error: 'invalid' });
    }
    expect((await stored(head)).tasks).toHaveLength(3);
  });
});
