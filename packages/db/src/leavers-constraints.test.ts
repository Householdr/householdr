import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Database } from './connection';
import { households, members, taskConstraints, tasks } from './schema';
import { testDatabase } from './testing';

// Migration 0063 deletes the task constraints of members who left before leaving did (ADR-0001 §3,
// clarification), as the owner, which runs the migrations.

let owner: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ owner, close } = await testDatabase());
});
afterAll(() => close());

// The one statement of it that changes rows: the others have run on this database already.
const migration = readFileSync(
  new URL('../migrations/0063_profile-deletion.sql', import.meta.url),
  'utf8',
)
  .split('--> statement-breakpoint')
  .filter((statement) => statement.includes('DELETE FROM "task_constraints"'))
  .join('');

it('deletes the constraints of members who left, and nobody else’s', async () => {
  const household = { householdId: randomUUID() };
  await owner.insert(households).values({
    id: household.householdId,
    name: 'Ash Lane',
    country: 'BE',
    timeZone: 'Europe/Brussels',
    language: 'en',
    weekStartDay: 1,
  });
  const [here, left] = await owner
    .insert(members)
    .values([
      { ...household, name: 'Robin', role: 'adult' },
      { ...household, name: 'Alex', role: 'adult', leftAt: new Date('2026-10-08T08:00:00Z') },
    ])
    .returning({ id: members.id });
  const [task] = await owner
    .insert(tasks)
    .values({
      ...household,
      name: 'Bins',
      duration: 10,
      everyCount: 1,
      everyUnit: 'weeks',
      start: '2026-10-12',
      timing: 'flexible',
      onMiss: 'roll over',
    })
    .returning({ id: tasks.id });
  if (!here || !left || !task) throw new Error('No members or task');
  await owner.insert(taskConstraints).values([
    { ...household, taskId: task.id, memberId: here.id, constraint: 'excluded' },
    { ...household, taskId: task.id, memberId: left.id, constraint: 'bound' },
  ]);
  await owner.$client.query(migration);
  expect(await owner.select({ member: taskConstraints.memberId }).from(taskConstraints)).toEqual([
    { member: here.id },
  ]);
});
