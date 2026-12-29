import {
  assignments,
  completionCredits,
  completions,
  households,
  members,
  occurrences,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq, gte } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { draftPlan } from '../plans/draft-plan';
import { ownTasks } from '../plans/own-tasks';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold } from '../plans/testing';
import { completeAhead } from './complete-ahead';
import { completeOccurrence } from './complete-occurrence';
import { logExtra } from './log-extra';
import { markOwnTask, unmarkOwnTask } from './mark-own-task';

// Marking one's own tasks done and undoing it from one's own tools (ADR-0025 §1, §2), on a real
// database (TEST-11). What completing and undoing do is tested in `completions.test.ts`.

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const week = '2026-10-12';
const nextWeek = '2026-10-19';
const never = '00000000-0000-4000-8000-000000000000';

/** Ash Lane on Tuesday 13 October, with Alex's one task of its published week, and their tool. */
const household = async () => {
  const h = await plannedHousehold(db);
  await h.task('Dust', 15, 'weekly', week);
  const plan = async (of: string) => {
    const made = await draftPlan(h.scheduler, { week: of });
    if (!made.ok) throw new Error(made.error);
    await h.inIt((tx) => tx.update(assignments).set({ memberId: h.alex }));
    const published = await publishPlan(h.scheduler, { week: of });
    if (!published.ok) throw new Error(published.error);
  };
  await plan(week);
  h.clock.advance({ hours: 5 * 24 });
  const accountOf = async (member: string) => {
    const [row] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, member)));
    if (!row?.accountId) throw new Error('No account');
    return { accountId: row.accountId, mayMark: true };
  };
  const context = { db, clock: h.clock };
  const [alex, robin] = [await accountOf(h.alex), await accountOf(h.robin)];
  const [row] = await h.inIt((tx) => tx.select().from(assignments));
  if (!row) throw new Error('No task');
  return {
    ...h,
    plan,
    context,
    alexs: alex,
    robins: robin,
    id: row.id,
    occurrence: row.occurrenceId,
    mark: (holder = alex, id = row.id) => markOwnTask(context, holder, id),
    unmark: (holder = alex, id = row.id) => unmarkOwnTask(context, holder, id),
    /** Whether Alex's tool sees it done; undefined when it isn't there. */
    seen: async () =>
      (await ownTasks(context, alex)).tasks.find((task) => task.id === row.id)?.done,
    /** Who logged and who is credited for what was done. */
    stored: () =>
      h.inIt((tx) =>
        tx
          .select({ by: completions.loggedBy, credited: completionCredits.memberId })
          .from(completions)
          .innerJoin(completionCredits, eq(completionCredits.completionId, completions.id)),
      ),
  };
};

const notFound = { ok: false, error: 'not-found' };

describe('markOwnTask and unmarkOwnTask (ADR-0025 §1)', () => {
  it('mark it done by its holder, and open again; twice changes nothing more', async () => {
    const h = await household();
    for (let twice = 0; twice < 2; twice++) {
      expect(await h.mark()).toEqual({ ok: true });
      expect(await h.stored()).toEqual([{ by: h.alex, credited: h.alex }]);
      expect(await h.seen()).toBe(true);
    }
    for (let twice = 0; twice < 2; twice++) {
      expect(await h.unmark()).toEqual({ ok: true });
      expect(await h.stored()).toEqual([]);
      expect(await h.seen()).toBe(false);
    }
  });

  it('refuse a key that only reads, whatever it names', async () => {
    const h = await household();
    const reading = { ...h.alexs, mayMark: false };
    for (const id of [h.id, never]) {
      expect(await h.mark(reading, id)).toEqual({ ok: false, error: 'read-only' });
      expect(await h.unmark(reading, id)).toEqual({ ok: false, error: 'read-only' });
    }
    expect(await h.stored()).toEqual([]);
  });

  it('find no task of someone else, also not for a head, as if it didn’t exist', async () => {
    const h = await household();
    for (const id of [h.id, h.occurrence, never, 'x']) {
      expect(await h.mark(h.robins, id)).toEqual(notFound);
      expect(await h.unmark(h.robins, id)).toEqual(notFound);
    }
    expect(await h.stored()).toEqual([]);
  });

  it('find none that someone else did for them', async () => {
    const h = await household();
    const done = await completeOccurrence(h.head, { occurrence: h.occurrence });
    expect(done).toMatchObject({ ok: true });
    expect(await h.mark()).toEqual(notFound);
    expect(await h.unmark()).toEqual(notFound);
    expect(await h.stored()).toEqual([{ by: h.robin, credited: h.robin }]);
  });

  it.each([
    ['someone else logged for them', 'head', ['alex']],
    ['they did together', 'adult', ['alex', 'robin']],
  ] as const)('leave one %s to the app', async (_, by, who) => {
    const h = await household();
    const doers = who.map((name) => h[name]);
    const context = by === 'head' ? h.head : h.adult;
    const done = await completeOccurrence(context, { occurrence: h.occurrence, doers });
    expect(done).toMatchObject({ ok: true });
    expect(await h.mark()).toEqual({ ok: true });
    expect(await h.unmark()).toEqual({ ok: false, error: 'not-alone' });
    expect(await h.stored()).toHaveLength(doers.length);
  });

  it('wait for a task’s week to begin', async () => {
    const h = await household();
    h.clock.advance({ hours: 4 * 24 });
    await h.plan(nextWeek);
    const own = (await ownTasks(h.context, h.alexs)).tasks.find(({ id }) => id !== h.id);
    expect(await h.mark(h.alexs, own?.id)).toEqual({ ok: false, error: 'not-this-week' });
    expect(await h.stored()).toEqual([]);
  });

  it('undo one that its holder did ahead in the app, as this week has it (ADR-0002 §4)', async () => {
    const h = await household();
    await h.mark();
    h.clock.advance({ hours: 4 * 24 });
    await h.plan(nextWeek);
    const [next] = await h.inIt((tx) =>
      tx.select().from(occurrences).where(gte(occurrences.date, nextWeek)),
    );
    const id = (await ownTasks(h.context, h.alexs)).tasks.find((task) => task.id !== h.id)?.id;
    const done = async () =>
      (await ownTasks(h.context, h.alexs)).tasks.find((task) => task.id === id)?.done;
    const ahead = { task: next?.taskId, date: next?.date };
    expect(await completeAhead(h.adult, ahead)).toMatchObject({ ok: true });
    expect([await done(), await h.mark(h.alexs, id)]).toEqual([true, { ok: true }]);
    expect([await h.unmark(h.alexs, id), await done()]).toEqual([{ ok: true }, false]);
  });

  it('leave extra work to the app, as no plan has it (ADR-0002 §4)', async () => {
    const h = await household();
    const before = await ownTasks(h.context, h.alexs);
    const [planned] = await h.inIt((tx) => tx.select().from(occurrences));
    const extra = crypto.randomUUID();
    const logged = await logExtra(h.adult, { id: extra, task: planned?.taskId });
    if (!logged.ok) throw new Error(logged.error);
    expect(await ownTasks(h.context, h.alexs)).toEqual(before);
    for (const id of [extra, logged.completionId]) {
      expect([await h.mark(h.alexs, id), await h.unmark(h.alexs, id)]).toEqual([
        notFound,
        notFound,
      ]);
    }
    expect(await h.stored()).toHaveLength(1);
  });

  it('find nothing in a household that closed', async () => {
    const h = await household();
    await h.inIt((tx) => tx.update(households).set({ closedAt: new Date() }));
    expect(await h.mark()).toEqual(notFound);
    expect(await h.unmark()).toEqual(notFound);
  });
});

describe('only one’s own, also when it changes meanwhile (ADR-0025 §1)', () => {
  it('completes nothing that isn’t the actor’s, which the app would let them pick up', async () => {
    const h = await household();
    const input = { occurrence: h.occurrence };
    expect(await completeOccurrence(h.head, input, { onlyOwn: true })).toEqual(notFound);
    expect(await completeOccurrence(h.head, input)).toMatchObject({ ok: true });
  });
});
