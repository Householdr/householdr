import type { Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannedHousehold } from '../plans/testing';
import { datesRunOut } from './dates-run-out';
import { setDatesFromFile } from './dates-from-file';
import { editTask } from './edit-task';
import { removeTask } from './remove-task';
import { taskToEdit } from './task-to-edit';

// Heads are told which tasks run out of dates (ADR-0042 §3), on a real database (TEST-11). Invented
// data (TEST-8). Today is Thursday 8 October 2026 in Brussels.

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

type Household = Awaited<ReturnType<typeof plannedHousehold>>;

const versionOf = async (h: Household, taskId: string) => {
  const result = await taskToEdit(h.head, { taskId });
  if (!result.ok) throw new Error(`No task: ${result.error}`);
  return result.task.version;
};

/** Puts task `taskId` on `dates` only. */
const on = async (h: Household, taskId: string, ...dates: string[]) => {
  const version = await versionOf(h, taskId);
  expect(await setDatesFromFile(h.head, { taskId, version, dates })).toEqual({ ok: true });
};

const told = async (context: Household['head']) =>
  (await datesRunOut(context)).map(({ tasks, last }) => [
    last.toString(),
    ...tasks.map((task) => task.name),
  ]);

describe('datesRunOut (ADR-0042 §3)', () => {
  it('tells of the tasks whose last date is within four weeks, the first first', async () => {
    const h = await plannedHousehold(db);
    await h.task('Vacuum', 30, 'weekly', '2026-10-12');
    const paper = await h.task('Paper', 5, 'weekly', '2026-10-12');
    const pmd = await h.task('PMD', 5, 'weekly', '2026-10-12');
    const glass = await h.task('Glass', 5, 'weekly', '2026-10-12');
    expect(await told(h.head)).toEqual([]);
    await on(h, paper, '2026-10-20', '2026-11-05');
    await on(h, pmd, '2026-10-13');
    await on(h, glass, '2026-10-13', '2026-11-06');
    expect(await told(h.head)).toEqual([
      ['2026-10-13', 'PMD'],
      ['2026-11-05', 'Paper'],
    ]);

    // New dates end it, and so does removing the task.
    await on(h, pmd, '2027-01-05');
    expect(await told(h.head)).toEqual([['2026-11-05', 'Paper']]);
    const removed = await removeTask(h.head, { taskId: paper, version: await versionOf(h, paper) });
    expect(removed).toMatchObject({ ok: true });
    expect(await told(h.head)).toEqual([]);
  });

  it('tells once of tasks that share their dates', async () => {
    const h = await plannedHousehold(db);
    const out = await h.task('Bins out', 5, 'weekly', '2026-10-12');
    const back = await h.task('Bins in', 5, 'weekly', '2026-10-13');
    await on(h, out, '2026-10-20');
    const shared = await editTask(h.head, {
      ...{ taskId: back, version: await versionOf(h, back), name: 'Bins in', duration: 5 },
      ...{ frequency: 'shared', sharedWith: out, onMiss: 'lapse' },
    });
    expect(shared).toEqual({ ok: true });
    expect(await told(h.head)).toEqual([['2026-10-20', 'Bins in', 'Bins out']]);
  });

  it('tells heads only, and of their own household only (TEST-4)', async () => {
    const h = await plannedHousehold(db);
    await on(h, await h.task('PMD', 5, 'weekly', '2026-10-12'), '2026-10-13');
    const notHeads = [
      { ...h.head.member, twoFactor: false },
      { ...h.head.member, role: 'adult' as const },
      { ...h.head.member, role: 'child' as const },
      { ...h.head.member, hasAccount: false },
    ];
    for (const member of notHeads) expect(await told({ ...h.head, member })).toEqual([]);
    expect(await told((await plannedHousehold(db)).head)).toEqual([]);
    expect(await told(h.head)).toHaveLength(1);
  });
});
