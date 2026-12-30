import {
  activityLog,
  assignments,
  completionCredits,
  completions,
  ledgerEntries,
  members,
  occurrences,
  taskConstraints,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { proposeSwap } from '../plans/swaps';
import { plannedHousehold } from '../plans/testing';
import { viewPlan } from '../plans/view-plan';
import { completeAhead, viewAhead } from './complete-ahead';
import { undoCompletion } from './undo-completion';

// Doing a task of a later week now (ADR-0002 §4, clarification), against real PostgreSQL (TEST-3).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const [week1, week2] = ['2026-10-12', '2026-10-19'];

/**
 * Ash Lane with Robin, its head, and Alex, an adult; vacuuming on Wednesdays, done this week, and
 * windows on the first of the month. The plan of the week of 12 October is published, and the clock
 * reads Wednesday 14 October, 10:00 in Brussels.
 */
const household = async () => {
  const h = await plannedHousehold(db);
  const vacuum = await h.task('Vacuum', 30, 'weekly', '2026-10-14');
  const windows = await h.task('Windows', 60, 'monthly', '2026-11-01');
  await draftPlan(h.scheduler, { week: week1 });
  await publishPlan(h.scheduler, { week: week1 });
  h.clock.advance({ hours: 6 * 24 });
  return { ...h, vacuum, windows };
};
type Household = Awaited<ReturnType<typeof household>>;

const make = async (h: Household, week: string, publish = false) => {
  const drafted = await draftPlan(h.scheduler, { week });
  if (!drafted.ok) throw new Error(`Not drafted: ${drafted.error}`);
  if (publish) await publishPlan(h.scheduler, { week });
};
const next = { date: '2026-10-21' };
const ahead = async (h: Household, by = h.adult) => {
  const result = await completeAhead(by, { task: h.vacuum, ...next });
  if (!result.ok) throw new Error(`Not done: ${result.error}`);
  return result.completionId;
};
const row = async (h: Household, date: string) =>
  (await h.occurrences()).find((o) => o.task === 'Vacuum' && o.date === date);

describe('completeAhead (ADR-0002 §4, clarification)', () => {
  it("counts in this week's plan, for whoever did it", async () => {
    const h = await household();
    await h.doEverything(week1);
    const completionId = await ahead(h);
    const [stored] = await h.inIt((tx) =>
      tx
        .select({ plan: completions.planId, member: completionCredits.memberId })
        .from(completions)
        .innerJoin(completionCredits, eq(completionCredits.completionId, completions.id))
        .where(eq(completions.id, completionId)),
    );
    expect(stored).toEqual({ plan: (await h.plan(week1))?.id, member: h.alex });
    expect(await row(h, '2026-10-21')).toMatchObject({ status: 'done' });
  });

  it('waits until the one of this week is done', async () => {
    const h = await household();
    expect(await completeAhead(h.adult, { task: h.vacuum, ...next })).toEqual({
      ok: false,
      error: 'not-next',
    });
    expect(await row(h, '2026-10-21')).toBeUndefined();
  });

  it('is only for the next time, and not without a published plan this week', async () => {
    const h = await household();
    await h.doEverything(week1);
    const notNext = { ok: false, error: 'not-next' };
    expect(await completeAhead(h.adult, { task: h.vacuum, date: '2026-10-28' })).toEqual(notNext);
    h.clock.advance({ hours: 7 * 24 });
    expect(await completeAhead(h.adult, { task: h.vacuum, date: '2026-10-28' })).toEqual(notNext);
    expect(await viewAhead(h.adult)).toMatchObject({ planned: false, tasks: [] });
  });

  it('refuses what is no task, date or member', async () => {
    const h = await household();
    expect(await completeAhead(h.adult, { task: h.vacuum, date: 'soon' })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(
      await completeAhead(h.adult, { task: h.vacuum, ...next, doers: [crypto.randomUUID()] }),
    ).toEqual({ ok: false, error: 'not-found' });
  });

  it('is settled with the week it is done in, and not with its own (ADR-0040 §2)', async () => {
    const h = await household();
    await h.doEverything(week1);
    await make(h, week2, true);
    await ahead(h);
    h.clock.advance({ hours: 7 * 24 });
    const settled = async (week: string) => {
      expect(await settlePlanWeek(h.scheduler, { week })).toEqual({ ok: true, settled: true });
      const rows = await h.inIt((tx) =>
        tx
          .select({ member: ledgerEntries.memberId, change: ledgerEntries.change })
          .from(ledgerEntries)
          .where(eq(ledgerEntries.week, week)),
      );
      return Object.fromEntries(rows.map(({ member, change }) => [member, Math.round(change)]));
    };
    // Robin and Alex each did 30 points that week, and nobody did anything in the next.
    expect(await settled(week1)).toEqual({ [h.robin]: 0, [h.alex]: 0 });
    h.clock.advance({ hours: 7 * 24 });
    expect(await settled(week2)).toEqual({ [h.robin]: 0, [h.alex]: 0 });
  });

  it('gives nothing to a member of another household (ADR-0017 §2)', async () => {
    const [h, other] = [await household(), await household()];
    await h.doEverything(week1);
    await other.doEverything(week1);
    const theirs = await ahead(other);
    expect(await completeAhead(h.head, { task: other.vacuum, ...next })).toEqual({
      ok: false,
      error: 'not-next',
    });
    expect(await completeAhead(h.head, { task: h.vacuum, ...next, doers: [other.alex] })).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(await undoCompletion(h.head, { completion: theirs })).toEqual({
      ok: false,
      error: 'not-found',
    });
    const seen = await viewAhead(h.head);
    if (!seen.ok) throw new Error(seen.error);
    expect(seen.tasks.map(({ id }) => id).toSorted()).toEqual([h.vacuum, h.windows].toSorted());
    expect(seen.members.map(({ id }) => id).toSorted()).toEqual([h.robin, h.alex].toSorted());
  });

  it('changes nothing when sent again, and tells anyone else who did it', async () => {
    const h = await household();
    await h.doEverything(week1);
    const completionId = await ahead(h);
    expect(await ahead(h)).toBe(completionId);
    expect(await completeAhead(h.head, { task: h.vacuum, ...next })).toMatchObject({
      ok: false,
      error: 'already-done',
      doers: [{ name: 'Alex' }],
    });
  });

  it('is left out of a plan made after it', async () => {
    const h = await household();
    await h.doEverything(week1);
    await ahead(h);
    await make(h, week2);
    expect((await h.plan(week2))?.rows).toEqual([]);
  });

  it('stays in a plan made before it, shown as done, and the plan of this week names it', async () => {
    const h = await household();
    await h.doEverything(week1);
    await make(h, week2, true);
    const before = await h.plan(week2);
    await ahead(h);
    const after = await h.plan(week2);
    expect(after?.rows).toEqual(before?.rows.map((r) => ({ ...r, status: 'done' })));
    const seen = await viewPlan(h.head);
    if (!seen.ok) throw new Error(seen.error);
    expect(seen.thisWeek?.alsoDone).toMatchObject([
      { task: { name: 'Vacuum' }, completion: { doers: [{ name: 'Alex' }], at: null } },
    ]);
    expect(seen.nextWeek?.alsoDone).toEqual([]);
  });

  it('keeps it from someone the task is excluded for, telling only them or a head', async () => {
    const h = await household();
    await h.doEverything(week1);
    await h.inIt((tx) =>
      tx.insert(taskConstraints).values({
        householdId: h.householdId,
        taskId: h.vacuum,
        memberId: h.alex,
        constraint: 'excluded',
      }),
    );
    const refused = { ok: false, error: 'not-for-them', members: [h.alex] };
    expect(await completeAhead(h.adult, { task: h.vacuum, ...next })).toEqual(refused);
    expect(await completeAhead(h.head, { task: h.vacuum, ...next, doers: [h.alex] })).toEqual(
      refused,
    );
    expect(await row(h, '2026-10-21')).toBeUndefined();
  });

  it("logs a pick-up of what a published plan gave another, and not a draft's", async () => {
    for (const published of [true, false]) {
      const h = await household();
      await h.doEverything(week1);
      await make(h, week2, published);
      // After what was picked up this week.
      h.clock.advance({ hours: 1 });
      const theirs = (await h.plan(week2))?.rows[0]?.member === 'Robin' ? h.adult : h.head;
      await ahead(h, theirs);
      const picked = await h.inIt((tx) =>
        tx
          .select()
          .from(activityLog)
          .where(
            and(
              eq(activityLog.action, 'completion.picked-up'),
              eq(activityLog.actorId, theirs.member.id),
              eq(activityLog.at, new Date(h.clock.now().epochMilliseconds)),
            ),
          ),
      );
      const other = theirs === h.head ? h.alex : h.robin;
      expect(picked.some((entry) => entry.subjectId === other)).toBe(published);
    }
  });

  it('closes the offer of it that waits for an answer (ADR-0002 §5, clarification)', async () => {
    const h = await household();
    await h.doEverything(week1);
    await make(h, week2, true);
    const [give] = await h.inIt((tx) =>
      tx
        .select({ id: assignments.id, member: assignments.memberId })
        .from(assignments)
        .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
        .where(eq(occurrences.date, next.date)),
    );
    if (!give) throw new Error('No assignment');
    const [by, to] = give.member === h.robin ? [h.head, h.alex] : [h.adult, h.robin];
    const offered = await proposeSwap(by, { from: by.member.id, give: give.id, to });
    expect(offered).toMatchObject({ ok: true });
    await ahead(h, by);
    expect(await h.inIt((tx) => tx.query.swaps.findMany())).toMatchObject([{ status: 'void' }]);
  });

  it('resets the clock of a task counted from when it was last done', async () => {
    const h = await household();
    const oven = await h.sinceLastDone('Oven', 40, { count: 6, unit: 'weeks' }, '2026-11-02');
    expect(await completeAhead(h.adult, { task: oven, date: '2026-11-02' })).toMatchObject({
      ok: true,
    });
    const seen = await viewAhead(h.adult);
    if (!seen.ok) throw new Error(seen.error);
    expect(seen.tasks.find(({ id }) => id === oven)?.date.toString()).toBe('2026-11-25');
  });

  it('is there for a household of one, whom no rule stops', async () => {
    const h = await household();
    await h.doEverything(week1);
    await h.inIt(async (tx) => {
      await tx
        .update(members)
        .set({ leftAt: new Date(), accountId: null, sharePercent: null })
        .where(eq(members.id, h.alex));
      await tx.insert(taskConstraints).values({
        householdId: h.householdId,
        taskId: h.vacuum,
        memberId: h.robin,
        constraint: 'excluded',
      });
    });
    expect(await completeAhead(h.head, { task: h.vacuum, ...next })).toMatchObject({ ok: true });
  });
});

describe('undoing what was done ahead (ADR-0002 §4, clarification)', () => {
  it('leaves it to the plan still to be made', async () => {
    const h = await household();
    await h.doEverything(week1);
    const completionId = await ahead(h);
    expect(await undoCompletion(h.adult, { completion: completionId })).toMatchObject({ ok: true });
    expect(await row(h, '2026-10-21')).toBeUndefined();
    await make(h, week2);
    expect((await h.plan(week2))?.rows).toMatchObject([{ task: 'Vacuum', status: 'open' }]);
  });

  it.each([false, true])('enters a plan made without it, published: %s', async (published) => {
    const h = await household();
    await h.doEverything(week1);
    const completionId = await ahead(h);
    h.clock.advance({ hours: 1 });
    await make(h, week2, published);
    expect(await undoCompletion(h.adult, { completion: completionId })).toMatchObject({ ok: true });
    expect((await h.plan(week2))?.rows).toMatchObject([
      { task: 'Vacuum', date: '2026-10-21', status: 'open', member: expect.any(String) as string },
    ]);
  });

  it('is open again, as it was, in a plan made with it', async () => {
    const h = await household();
    await h.doEverything(week1);
    await make(h, week2, true);
    const before = await h.plan(week2);
    const completionId = await ahead(h);
    expect(await undoCompletion(h.adult, { completion: completionId })).toMatchObject({ ok: true });
    expect((await h.plan(week2))?.rows).toEqual(before?.rows);
  });
});

describe('viewAhead (ADR-0002 §4, clarification)', () => {
  it('lists each task with its next time, but one still to do this week', async () => {
    const h = await household();
    const tasksSeen = async () => {
      const seen = await viewAhead(h.adult);
      if (!seen.ok) throw new Error(seen.error);
      return seen.tasks.map(({ name, date }) => [name, date.toString()]);
    };
    expect(await tasksSeen()).toEqual([['Windows', '2026-11-01']]);
    await h.doEverything(week1);
    expect(await tasksSeen()).toEqual([
      ['Vacuum', '2026-10-21'],
      ['Windows', '2026-11-01'],
    ]);
    await ahead(h);
    expect(await tasksSeen()).toEqual([
      ['Vacuum', '2026-10-28'],
      ['Windows', '2026-11-01'],
    ]);
  });

  it('says the last day of one that no week has yet, as its date is only when it can begin', async () => {
    const h = await household();
    // Added once this week's plan was made. A month's window is in whole weeks (ADR-0004 §4).
    await h.task('Fridge', 20, 'monthly', '2026-10-14');
    await h.task('Dust', 20, 'weekly', '2026-10-14');
    const seen = await viewAhead(h.adult);
    if (!seen.ok) throw new Error(seen.error);
    expect(seen.tasks.map(({ name, by }) => [name, by?.toString()])).toEqual([
      ['Dust', undefined],
      ['Fridge', '2026-11-08'],
      ['Windows', '2026-11-29'],
    ]);
  });
});
