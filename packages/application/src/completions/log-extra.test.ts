import {
  completionCredits,
  completions,
  households,
  ledgerEntries,
  members,
  occurrences,
  taskConstraints,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold } from '../plans/testing';
import { viewPlan } from '../plans/view-plan';
import { approveCompletion } from './approval';
import { logExtra, viewExtra } from './log-extra';
import { undoCompletion } from './undo-completion';

// Extra work, which no plan had (ADR-0002 §4, clarification), against real PostgreSQL (TEST-3).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const [week1, week2] = ['2026-10-12', '2026-10-19'];

/**
 * Ash Lane with Robin, its head, and Alex, an adult; vacuuming on Wednesdays. The plan of the week
 * of 12 October is published, and the clock reads Wednesday 14 October, 10:00 in Brussels.
 */
const household = async () => {
  const h = await plannedHousehold(db);
  const vacuum = await h.task('Vacuum', 30, 'weekly', '2026-10-14');
  await draftPlan(h.scheduler, { week: week1 });
  await publishPlan(h.scheduler, { week: week1 });
  h.clock.advance({ hours: 6 * 24 });
  return { ...h, vacuum };
};
type Household = Awaited<ReturnType<typeof household>>;

const extra = async (h: Household) => {
  const result = await logExtra(h.adult, { id: crypto.randomUUID(), task: h.vacuum });
  if (!result.ok) throw new Error(`Not logged: ${result.error}`);
  return result.completionId;
};
/** The extra work stored. */
const stored = (h: Household) =>
  h.inIt((tx) => tx.select().from(occurrences).where(isNull(occurrences.date)));

describe('logExtra (ADR-0002 §4, clarification)', () => {
  it('counts at their own cost, and changes nothing that is planned, also twice on its day', async () => {
    const h = await household();
    const before = await h.plan(week1);
    await extra(h);
    await extra(h);
    expect(await h.plan(week1)).toEqual(before);
    const credits = await h.inIt((tx) =>
      tx
        .select({
          plan: completions.planId,
          member: completionCredits.memberId,
          points: completionCredits.points,
        })
        .from(completions)
        .innerJoin(completionCredits, eq(completionCredits.completionId, completions.id)),
    );
    expect(credits).toEqual(Array(2).fill({ plan: before?.id, member: h.alex, points: 30 }));
    // The next week has its own, all the same.
    await draftPlan(h.scheduler, { week: week2 });
    expect((await h.plan(week2))?.rows).toMatchObject([{ date: '2026-10-21', status: 'open' }]);
  });

  it('is settled with its week, in which the changes still sum to nothing', async () => {
    const h = await household();
    await h.doEverything(week1);
    await extra(h);
    h.clock.advance({ hours: 7 * 24 });
    await settlePlanWeek(h.scheduler, { week: week1 });
    const entries = await h.inIt((tx) =>
      tx
        .select({ member: ledgerEntries.memberId, change: ledgerEntries.change })
        .from(ledgerEntries),
    );
    expect(entries).toHaveLength(2);
    expect(entries.reduce((sum, { change }) => sum + change, 0)).toBeCloseTo(0);
  });

  it('logs the same form once', async () => {
    const h = await household();
    const form = { id: crypto.randomUUID(), task: h.vacuum };
    const first = await logExtra(h.adult, form);
    expect(first).toMatchObject({ ok: true });
    expect(await logExtra(h.adult, form)).toEqual(first);
    expect(await stored(h)).toHaveLength(1);
    expect(await logExtra(h.head, form)).toMatchObject({ ok: false, error: 'already-done' });
  });

  it('never takes the id of what is planned', async () => {
    const h = await household();
    const id = (await h.plan(week1))?.rows[0]?.occurrence;
    expect(await logExtra(h.adult, { id, task: h.vacuum })).toEqual({
      ok: false,
      error: 'invalid',
    });
  });

  it('shows below this week’s plan, by day, until it is undone', async () => {
    const h = await household();
    const completion = await extra(h);
    const alsoDone = async () => {
      const seen = await viewPlan(h.head);
      if (!seen.ok) throw new Error(seen.error);
      return seen.thisWeek?.alsoDone;
    };
    expect(await alsoDone()).toMatchObject([
      { task: { name: 'Vacuum' }, date: null, completion: { doers: [{ name: 'Alex' }], at: null } },
    ]);
    expect(await undoCompletion(h.adult, { completion })).toEqual({ ok: true });
    expect(await alsoDone()).toEqual([]);
    expect(await stored(h)).toEqual([]);
  });

  it('is only for tasks with dates of their own, while this week has a published plan', async () => {
    const h = await household();
    const oven = await h.sinceLastDone('Oven', 40, { count: 6, unit: 'weeks' }, '2026-11-02');
    const shelf = await h.oneOff('Shelf', 40, '2026-10-22');
    const notOffered = { ok: false, error: 'not-offered' };
    for (const task of [oven, shelf, crypto.randomUUID()]) {
      expect(await logExtra(h.adult, { id: crypto.randomUUID(), task })).toEqual(notOffered);
    }
    expect(await viewExtra(h.adult)).toMatchObject({
      planned: true,
      tasks: [{ id: h.vacuum, name: 'Vacuum' }],
    });
    h.clock.advance({ hours: 7 * 24 });
    expect(await logExtra(h.adult, { id: crypto.randomUUID(), task: h.vacuum })).toEqual(
      notOffered,
    );
    expect(await viewExtra(h.adult)).toMatchObject({ planned: false });
  });

  it('keeps it from someone the task is excluded for, and stores nothing', async () => {
    const h = await household();
    await h.inIt((tx) =>
      tx.insert(taskConstraints).values({
        householdId: h.householdId,
        taskId: h.vacuum,
        memberId: h.alex,
        constraint: 'excluded',
      }),
    );
    expect(await logExtra(h.adult, { id: crypto.randomUUID(), task: h.vacuum })).toEqual({
      ok: false,
      error: 'not-for-them',
      members: [h.alex],
    });
    expect(await stored(h)).toEqual([]);
  });

  it('leaves the next week to draft, also after moving to a time zone further east', async () => {
    const h = await household();
    const timeZone = (zone: string) =>
      h.inIt((tx) => tx.update(households).set({ timeZone: zone }));
    await timeZone('Atlantic/Canary');
    await h.doEverything(week1);
    // Sunday 18 October, whose midnight there is 01:00 on Monday in Madrid.
    h.clock.advance({ hours: 4 * 24 });
    await extra(h);
    await timeZone('Europe/Madrid');
    expect(await draftPlan(h.scheduler, { week: week2 })).toMatchObject({ planned: true });
    expect((await h.plan(week2))?.rows).toMatchObject([{ date: '2026-10-21', status: 'open' }]);
  });

  it('waits for a child whose tasks need approval, and counts once approved (ADR-0002 §5)', async () => {
    const h = await household();
    const [kim] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values({
          ...{ householdId: h.householdId, name: 'Kim', role: 'child', birthDate: '2016-03-01' },
          needsApproval: true,
        })
        .returning({ id: members.id }),
    );
    if (!kim) throw new Error('No Kim');
    const form = { id: crypto.randomUUID(), task: h.vacuum, doers: [kim.id] };
    const logged = await logExtra(h.adult, form);
    if (!logged.ok) throw new Error(logged.error);
    const approval = async () =>
      (
        await h.inIt((tx) => tx.select({ is: completionCredits.approval }).from(completionCredits))
      ).map(({ is }) => is);
    expect(await approval()).toEqual(['pending']);
    const { completionId: completion } = logged;
    expect(await approveCompletion(h.head, { completion })).toMatchObject({ ok: true });
    expect(await approval()).toEqual([null]);
  });

  it('gives nothing to a member of another household (ADR-0017 §2)', async () => {
    const [h, other] = [await household(), await household()];
    await extra(other);
    const [theirs] = await stored(other);
    const id = crypto.randomUUID();
    expect(await logExtra(h.head, { id, task: other.vacuum })).toEqual({
      ok: false,
      error: 'not-offered',
    });
    expect(await logExtra(h.head, { id, task: h.vacuum, doers: [other.alex] })).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(await logExtra(h.head, { id: theirs?.id, task: h.vacuum })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(await stored(h)).toEqual([]);
    expect(await stored(other)).toHaveLength(1);
    const seen = await viewExtra(h.head);
    if (!seen.ok) throw new Error(seen.error);
    expect(seen.tasks.map((task) => task.id)).toEqual([h.vacuum]);
  });

  it('refuses what is no form, or names no member', async () => {
    const h = await household();
    const id = crypto.randomUUID();
    expect(await logExtra(h.adult, { task: h.vacuum })).toEqual({ ok: false, error: 'invalid' });
    expect(await logExtra(h.adult, { id, task: h.vacuum, doers: [crypto.randomUUID()] })).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('isn’t there in a household of one (ADR-0036 §2)', async () => {
    const h = await household();
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ leftAt: new Date(), accountId: null, sharePercent: null })
        .where(eq(members.id, h.alex)),
    );
    expect(await logExtra(h.head, { id: crypto.randomUUID(), task: h.vacuum })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
  });
});
