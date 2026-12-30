import {
  accounts,
  assignments,
  households,
  members,
  occurrences,
  tasks,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { draftPlan } from './draft-plan';
import { ownTasks, type OwnTask } from './own-tasks';
import { publishPlan } from './publish-plan';
import { plannedHousehold, type PlannedHousehold } from './testing';

// Someone's own tasks for their own tools (ADR-0025 §1), on a real database (TEST-11). When a task can
// be done is tested with their calendar, which reads the same.

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const week = '2026-10-12';

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, member)));
  if (!row?.accountId) throw new Error('No account');
  return row.accountId;
};

/** A household in the week of its published plan, whose three tasks are Alex's. */
const planned = async () => {
  const h = await plannedHousehold(db);
  await h.task('Dust', 15, 'weekly', week);
  await h.task('Vacuum', 30, 'weekly', week);
  await h.oneOff('Return the books', 10, '2026-10-13', { deadline: '2026-10-15' });
  const made = await draftPlan(h.scheduler, { week });
  if (!made.ok) throw new Error(made.error);
  await h.inIt((tx) => tx.update(assignments).set({ memberId: h.alex }));
  const published = await publishPlan(h.scheduler, { week });
  if (!published.ok) throw new Error(published.error);
  h.clock.advance(Temporal.Duration.from({ hours: 5 * 24 }));
  return h;
};

const seen = async (h: PlannedHousehold, mayMark: boolean, member = h.alex) => {
  const accountId = await accountOf(h, member);
  return (await ownTasks({ db, clock: h.clock }, { accountId, mayMark })).tasks;
};

const nameOf = ({ task }: OwnTask) => task.name ?? '';
const done = (own: OwnTask[]) => Object.fromEntries(own.map((task) => [nameOf(task), task.done]));

/** `who` marks the task called `name` done, for `doers`. */
const mark = async (h: PlannedHousehold, name: string, who: string, doers: string[]) => {
  const [occurrence] = await h.inIt((tx) =>
    tx
      .select({ id: occurrences.id })
      .from(occurrences)
      .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
      .where(eq(tasks.name, name)),
  );
  const role = who === h.robin ? ('head' as const) : ('adult' as const);
  const member = { id: who, role, hasAccount: true, twoFactor: true };
  const result = await completeOccurrence(
    { ...h.head, member },
    { occurrence: occurrence?.id, doers },
  );
  if (!result.ok) throw new Error(result.error);
};

describe('ownTasks (ADR-0025 §1)', () => {
  it('has the name, the days and the household of each of theirs, and nobody else’s', async () => {
    const h = await planned();
    const own = await seen(h, false);
    expect(own.map(nameOf).sort()).toEqual(['Dust', 'Return the books', 'Vacuum']);
    expect(own.find((task) => nameOf(task) === 'Return the books')).toEqual({
      id: expect.any(String) as string,
      task: { name: 'Return the books' },
      household: 'Ash Lane',
      kind: 'days',
      start: Temporal.PlainDate.from('2026-10-12'),
      end: Temporal.PlainDate.from('2026-10-16'),
    });
    expect(await seen(h, false, h.robin)).toEqual([]);
  });

  it('has one counted from when it was last done from the day it is due (ADR-0004 §8)', async () => {
    const h = await plannedHousehold(db);
    await h.sinceLastDone('Laundry', 30, { count: 3, unit: 'days' }, '2026-10-15');
    await draftPlan(h.scheduler, { week });
    await h.inIt((tx) => tx.update(assignments).set({ memberId: h.alex }));
    await publishPlan(h.scheduler, { week });
    const days = {
      kind: 'days',
      start: Temporal.PlainDate.from('2026-10-15'),
      end: Temporal.PlainDate.from('2026-10-19'),
    };
    expect(await seen(h, false)).toMatchObject([days]);
    // It stays so once it is due.
    h.clock.advance(Temporal.Duration.from({ hours: 9 * 24 }));
    expect(await seen(h, false)).toMatchObject([days]);
  });

  it('says what is done only to a key that may mark it, and leaves out what someone else did', async () => {
    const h = await planned();
    const before = await seen(h, false);
    expect(done(await seen(h, true))).toEqual({
      Dust: false,
      Vacuum: false,
      'Return the books': false,
    });
    await mark(h, 'Dust', h.alex, [h.alex]);
    await mark(h, 'Vacuum', h.robin, [h.robin]);
    expect(await seen(h, false)).toEqual(before);
    const marked = await seen(h, true);
    expect(done(marked)).toEqual({ Dust: true, 'Return the books': false });
    expect(JSON.stringify(marked)).not.toContain(h.robin);
  });

  it('is in their culture, and leaves out a household that closed or that they left', async () => {
    const h = await planned();
    const accountId = await accountOf(h, h.alex);
    await db.update(accounts).set({ culture: 'nl-BE' }).where(eq(accounts.id, accountId));
    const read = () => ownTasks({ db, clock: h.clock }, { accountId, mayMark: true });
    expect(await read()).toMatchObject({ culture: 'nl-BE' });
    await h.inIt((tx) => tx.update(households).set({ closedAt: new Date() }));
    expect((await read()).tasks).toEqual([]);
  });
});
