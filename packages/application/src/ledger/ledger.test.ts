import {
  assignments,
  completionCredits,
  households,
  ledgerEntries,
  members,
  occurrences,
  shareChanges,
  tasks,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { wholePoints } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerComparison } from '../burdens/answer-comparison';
import { completeOccurrence } from '../completions/complete-occurrence';
import { undoCompletion } from '../completions/undo-completion';
import { addAdult } from '../households/add-adult';
import type { HouseholdContext } from '../households/context';
import { removeMember } from '../households/remove-member';
import { draftPlan } from '../plans/draft-plan';
import { moveAssignment } from '../plans/move-assignment';
import { publishPlan } from '../plans/publish-plan';
import { answerSwap, proposeSwap } from '../plans/swaps';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { viewPlan } from '../plans/view-plan';
import type { Flags } from '../ports';
import { settableFlags } from '../testing';
import { reportUnavailable } from '../availability/unavailability';
import { changeShare } from '../shares/shares';
import { householdBalances } from './balances';
import { correctBalance } from './correct-balance';
import { settlePlanWeek } from './settle-plan-week';

// Settling each plan week into the ledger once it is over (ADR-0002 §1, §7), the balances every
// member sees (§6), and drafting catching up on them (§3), on a real database with a clock the tests
// set (TEST-11). Every burden is 1.0 until the comparison game (ADR-0003 §2), so a task costs its
// minutes. Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// The week of Monday 12 October 2026, the households' first, and the next two. The households are
// in Brussels, where week 2 begins at 22:00 UTC on Sunday 18 October.
const week1 = '2026-10-12';
const week2 = '2026-10-19';
const week3 = '2026-10-26';
const correction = { direction: 'up', points: 30, reason: 'not-logged' };
const wednesday = '2026-10-14T08:00:00Z';
const week2Begins = '2026-10-18T22:00:00Z';

/** Moves the household's clock on to `iso`. */
const at = (h: PlannedHousehold, iso: string) => {
  h.clock.advance(Temporal.Instant.from(iso).since(h.clock.now()));
};

/**
 * Ash Lane, with Robin, its head, and Alex, both with a full share: dishes every day and the bins on
 * Wednesday, 20 minutes each, so 160 points in week 1, whose plan is drafted and published. The
 * clock reads Wednesday 14 October.
 */
const household = async () => {
  const h = await plannedHousehold(db);
  await h.task('Dishes', 20, 'daily', '2026-10-08');
  await h.task('Bins', 20, 'weekly', '2026-10-14');
  await planned(h, week1);
  at(h, wednesday);
  return h;
};

/** Drafts and publishes the plan of `week` as the scheduler. */
const planned = async (h: PlannedHousehold, week: string) => {
  const drafted = await draftPlan(h.scheduler, { week });
  if (!drafted.ok || !drafted.planned) throw new Error(`Not drafted: ${JSON.stringify(drafted)}`);
  await publishPlan(h.scheduler, { week });
};

/** Robin, signed in with two factors, as only such a head changes shares (ADR-0010 §3). */
const withTwoFactors = (h: PlannedHousehold): HouseholdContext => ({
  ...h.head,
  member: { ...h.head.member, twoFactor: true },
});

/** The open occurrences of `week`'s plan given to `name`. */
const openFor = async (h: PlannedHousehold, name: string, week = week1) =>
  ((await h.plan(week))?.rows ?? [])
    .filter((row) => row.member === name && row.status === 'open')
    .map((row) => row.occurrence);

/** Completes `occurrence` as `context`, for `doers` if given. */
const complete = async (context: HouseholdContext, occurrence: string, doers?: string[]) => {
  const result = await completeOccurrence(context, { occurrence, doers });
  if (!result.ok) throw new Error(`Not completed: ${result.error}`);
};

/** Each member does everything the plan of `week1` gave them, but `skips` of their own. */
const everyoneDoesTheirs = async (h: PlannedHousehold, skips: Record<string, number> = {}) => {
  for (const [name, context] of [
    ['Robin', h.head],
    ['Alex', h.adult],
  ] as const) {
    const own = await openFor(h, name);
    for (const occurrence of own.slice(skips[name] ?? 0)) await complete(context, occurrence);
  }
};

/** Settles `week` as the scheduler, once week 2 has begun unless the clock is later. */
const settle = async (h: PlannedHousehold, week = week1, flags: Flags = settableFlags()) => {
  if (Temporal.Instant.compare(h.clock.now(), Temporal.Instant.from(week2Begins)) < 0) {
    at(h, week2Begins);
  }
  return settlePlanWeek({ ...h.scheduler, flags }, { week });
};

/** What settling `week` changed each member's balance by, by name, as stored. */
const changes = async (h: PlannedHousehold, week = week1) => {
  const rows = await h.inIt((tx) =>
    tx
      .select({ name: members.name, change: ledgerEntries.change })
      .from(ledgerEntries)
      .innerJoin(members, eq(members.id, ledgerEntries.memberId))
      .where(eq(ledgerEntries.week, week)),
  );
  return Object.fromEntries(rows.map((row) => [row.name, row.change]));
};

/** The points each member got in the plan of `week`. */
const loads = async (h: PlannedHousehold, week: string) => {
  const points: Record<string, number> = { Robin: 0, Alex: 0 };
  for (const row of (await h.plan(week))?.rows ?? []) {
    if (row.member) points[row.member] = (points[row.member] ?? 0) + (row.cost ?? 0);
  }
  return points;
};

describe('settlePlanWeek (ADR-0002 §1, §7)', () => {
  it('changes every balance by about 0 for a week done as planned', async () => {
    const h = await household();
    expect(await loads(h, week1)).toEqual({ Robin: 80, Alex: 80 });
    await everyoneDoesTheirs(h);
    expect(await settle(h)).toEqual({ ok: true, settled: true });
    const changed = await changes(h);
    expect(Object.keys(changed).sort()).toEqual(['Alex', 'Robin']);
    for (const change of Object.values(changed)) expect(change).toBeCloseTo(0, 9);
  });

  describe('with a burden that changed after the plan was published (ADR-0003 §4)', () => {
    /** The household, once Robin and Alex both found the dishes harder than the bins. */
    const compared = async () => {
      const h = await household();
      const names = await h.inIt((tx) => tx.select({ id: tasks.id, name: tasks.name }).from(tasks));
      const idOf = (name: string) => names.find((task) => task.name === name)?.id;
      const [dishes, bins] = [idOf('Dishes'), idOf('Bins')];
      for (const context of [h.head, h.adult]) {
        const answer = { tasks: [dishes, bins], harder: dishes };
        expect(await answerComparison(context, answer)).toMatchObject({ ok: true });
      }
      return h;
    };

    /** An open occurrence of the dishes that the plan gave to `memberId`: its ids. */
    const dishesOf = async (h: PlannedHousehold, memberId: string) => {
      const [row] = await h.inIt((tx) =>
        tx
          .select({ assignment: assignments.id, occurrence: occurrences.id })
          .from(assignments)
          .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
          .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
          .where(
            and(
              eq(assignments.memberId, memberId),
              eq(tasks.name, 'Dishes'),
              eq(occurrences.status, 'open'),
            ),
          ),
      );
      if (!row) throw new Error('No dishes');
      return row;
    };

    /** The points credited so far, by member. */
    const credited = async (h: PlannedHousehold) =>
      new Map(
        (
          await h.inIt((tx) =>
            tx
              .select({ member: completionCredits.memberId, points: completionCredits.points })
              .from(completionCredits),
          )
        ).map((row) => [row.member, row.points]),
      );

    it('leaves every balance as it was when everyone does exactly their own work', async () => {
      const h = await compared();
      await everyoneDoesTheirs(h);
      await settle(h);
      for (const change of Object.values(await changes(h))) expect(change).toBeCloseTo(0, 9);
    });

    it('credits the same again for own work undone and done again', async () => {
      const h = await compared();
      const { occurrence } = await dishesOf(h, h.alex);
      const first = await completeOccurrence(h.adult, { occurrence });
      if (!first.ok) throw new Error(first.error);
      expect(await undoCompletion(h.adult, { completion: first.completionId })).toEqual({
        ok: true,
      });
      await complete(h.adult, occurrence);
      expect(await credited(h)).toEqual(new Map([[h.alex, 20]]));
    });

    it('credits a pick-up at the burden of whoever does it now', async () => {
      const h = await compared();
      const { occurrence } = await dishesOf(h, h.alex);
      await complete(h.head, occurrence);
      const points = await credited(h);
      expect([...points.keys()]).toEqual([h.robin]);
      expect(points.get(h.robin)).toBeGreaterThan(20);
    });

    it('credits the assignee what the plan charges, and who helped at their burden now', async () => {
      const h = await compared();
      const { occurrence } = await dishesOf(h, h.alex);
      await complete(h.adult, occurrence, [h.robin, h.alex]);
      const points = await credited(h);
      expect(points.get(h.alex)).toBe(20);
      expect(points.get(h.robin)).toBeGreaterThan(20);
    });

    it('credits swapped work at the cost of whoever has it now, as the swap stored it', async () => {
      const h = await compared();
      const { assignment, occurrence } = await dishesOf(h, h.alex);
      const proposed = await proposeSwap(h.adult, { from: h.alex, give: assignment, to: h.robin });
      if (!proposed.ok) throw new Error(proposed.error);
      expect(await answerSwap(h.head, { swap: proposed.swapId, accept: true })).toEqual({
        ok: true,
      });
      const [swapped] = await h.inIt((tx) =>
        tx
          .select({ cost: assignments.cost })
          .from(assignments)
          .where(eq(assignments.id, assignment)),
      );
      // Robin's own cost, not the 20 points it was in the plan for Alex.
      expect(swapped?.cost).toBeGreaterThan(20);
      // Robin finds them harder still, after the swap.
      const names = await h.inIt((tx) => tx.select({ id: tasks.id, name: tasks.name }).from(tasks));
      const [dishes, bins] = ['Dishes', 'Bins'].map((n) => names.find((t) => t.name === n)?.id);
      await answerComparison(h.head, { tasks: [dishes, bins], harder: dishes });
      await complete(h.head, occurrence);
      expect(await credited(h)).toEqual(new Map([[h.robin, swapped?.cost]]));
    });
  });

  it('leaves every balance as it was when a task’s minutes changed after publishing', async () => {
    const h = await household();
    await h.inIt((tx) => tx.update(tasks).set({ duration: 35 }).where(eq(tasks.name, 'Dishes')));
    await everyoneDoesTheirs(h);
    await settle(h);
    for (const change of Object.values(await changes(h))) expect(change).toBeCloseTo(0, 9);
  });

  it('puts whoever skips a task in deficit by its cost, and nothing more', async () => {
    const h = await household();
    await everyoneDoesTheirs(h, { Alex: 1 });
    await settle(h);
    const changed = await changes(h);
    expect(changed.Alex).toBeCloseTo(-20, 9);
    expect(changed.Robin).toBeCloseTo(0, 9);
  });

  it('credits whoever picks up someone else’s task, and not its assignee (§4)', async () => {
    const h = await household();
    const [alexs] = await openFor(h, 'Alex');
    if (!alexs) throw new Error('Nothing for Alex');
    await complete(h.head, alexs);
    await everyoneDoesTheirs(h);
    await settle(h);
    const changed = await changes(h);
    expect(changed.Robin).toBeCloseTo(20, 9);
    expect(changed.Alex).toBeCloseTo(-20, 9);
  });

  it('credits each who did a task together at their own cost', async () => {
    const h = await household();
    const [alexs] = await openFor(h, 'Alex');
    if (!alexs) throw new Error('Nothing for Alex');
    await complete(h.adult, alexs, [h.alex, h.robin]);
    await everyoneDoesTheirs(h);
    await settle(h);
    const changed = await changes(h);
    expect(changed.Alex).toBeCloseTo(0, 9);
    expect(changed.Robin).toBeCloseTo(20, 9);
  });

  it('lowers what someone owes for days they turn out to be away, never a deficit', async () => {
    const h = await household();
    // Reported on Wednesday, for Thursday to Sunday: Alex is here 3 of the week's 7 days, so owes
    // 3/10 of its 160 points, and Robin 7/10.
    await h.absent(h.alex, '2026-10-15', '2026-10-18');
    await settle(h);
    const changed = await changes(h);
    expect(changed.Alex).toBeCloseTo(-48, 9);
    expect(changed.Robin).toBeCloseTo(-112, 9);
  });

  it('counts the days a member is usually here as they were, a change from its own day (ADR-0005 §2)', async () => {
    const time = (iso: string) => Temporal.PlainTime.from(iso);
    const h = await household();
    // Until Wednesday always here; from Thursday, only on Mondays to Wednesdays: 3 days of 7.
    await h.usually(
      h.alex,
      { kind: 'days', days: [1, 2, 3], from: time('00:00'), to: time('00:00') },
      '2026-10-15',
    );
    await settle(h);
    const changed = await changes(h);
    expect(changed.Alex).toBeCloseTo(-48, 9);
    expect(changed.Robin).toBeCloseTo(-112, 9);
  });

  it('counts a task carried over but done before the next week began in its own week only', async () => {
    const h = await plannedHousehold(db);
    // Every other Wednesday from 14 October: week 2's draft, on Saturday, carries it over.
    await h.task('Windows', 15, 'biweekly', '2026-10-14');
    await planned(h, week1);
    at(h, '2026-10-17T08:00:00Z');
    await planned(h, week2);
    expect((await h.plan(week2))?.rows).toEqual([
      expect.objectContaining({ task: 'Windows', status: 'open' }),
    ]);
    // Sunday: still week 1, whatever week 2's plan says (ADR-0002 §2, clarification).
    at(h, '2026-10-18T08:00:00Z');
    const [windows] = (await h.plan(week1))?.rows ?? [];
    if (!windows) throw new Error('No windows');
    await complete(h.adult, windows.occurrence);
    await settle(h, week1);
    const first = await changes(h, week1);
    expect(first.Alex).toBeCloseTo(7.5, 9);
    expect(first.Robin).toBeCloseTo(-7.5, 9);
    at(h, '2026-10-25T23:00:00Z');
    expect(await settle(h, week2)).toEqual({ ok: true, settled: true });
    expect(await changes(h, week2)).toEqual({ Robin: 0, Alex: 0 });
  });

  it('changes nothing when it settles a week again (CODE-19)', async () => {
    const h = await household();
    await everyoneDoesTheirs(h, { Robin: 2 });
    await settle(h);
    const once = await h.inIt((tx) => tx.select().from(ledgerEntries));
    expect(once).toHaveLength(2);
    h.clock.advance({ hours: 1 });
    expect(await settle(h)).toEqual({ ok: true, settled: true });
    expect(await h.inIt((tx) => tx.select().from(ledgerEntries))).toEqual(once);
  });

  it('settles nothing for a week without a published plan', async () => {
    const h = await plannedHousehold(db);
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    // Week 1 drafted but never published; week 2 never planned; week 3 away all week.
    await draftPlan(h.scheduler, { week: week1 });
    await h.away(week3, '2026-11-01');
    expect(await draftPlan(h.scheduler, { week: week3 })).toEqual({ ok: true, planned: false });
    at(h, '2026-11-02T08:00:00Z');
    for (const week of [week1, week2, week3]) {
      expect(await settlePlanWeek(h.scheduler, { week })).toEqual({ ok: true, settled: false });
    }
    expect(await h.inIt((tx) => tx.select().from(ledgerEntries))).toEqual([]);
  });

  it('waits until the week is over: the next has begun in the household’s time zone', async () => {
    const h = await household();
    at(h, '2026-10-18T21:59:00Z');
    expect(await settlePlanWeek(h.scheduler, { week: week1 })).toEqual({
      ok: false,
      error: 'not-over',
    });
    expect(await settle(h)).toEqual({ ok: true, settled: true });
  });

  it('settles a week begun before it was planned over the days it was planned for (ADR-0007 §3)', async () => {
    const h = await plannedHousehold(db, { startedNow: true });
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    // Alex was away on Monday and Tuesday, before the household started on Wednesday: those
    // days are gone for everyone, so both owe half of what was planned for the days left.
    await h.absent(h.alex, week1, '2026-10-13');
    at(h, wednesday);
    await planned(h, week1);
    // Dishes from Wednesday to Sunday.
    const load = await loads(h, week1);
    expect((load.Robin ?? 0) + (load.Alex ?? 0)).toBe(100);
    await settle(h);
    const changed = await changes(h);
    expect(changed.Robin).toBeCloseTo(-50, 9);
    expect(changed.Alex).toBeCloseTo(-50, 9);
  });

  it('is the scheduler’s alone, and refuses what isn’t a day (CODE-12)', async () => {
    const h = await household();
    at(h, week2Begins);
    expect(await settlePlanWeek({ ...h.head, flags: settableFlags() }, { week: week1 })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    expect(await settlePlanWeek(h.scheduler, { week: '2026-02-30' })).toEqual({
      ok: false,
      error: 'invalid',
    });
  });
});

describe('settling a week by what was done (ADR-0040 §2)', () => {
  const flags = settableFlags({ 'owed-by-done': true });
  const sum = (changed: Record<string, number>) =>
    Object.values(changed).reduce((total, change) => total + change, 0);

  it('shares a skipped task between everyone, by what was done', async () => {
    const h = await household();
    // Alex skips two of their four tasks of 20 points: 40 of the 160.
    await everyoneDoesTheirs(h, { Alex: 2 });
    await settle(h, week1, flags);
    const changed = await changes(h);
    expect(changed.Robin).toBeCloseTo(20, 9);
    expect(changed.Alex).toBeCloseTo(-20, 9);
  });

  it('changes no balance for a week in which nobody did anything', async () => {
    const h = await household();
    expect(await settle(h, week1, flags)).toEqual({ ok: true, settled: true });
    expect(await changes(h)).toEqual({ Robin: 0, Alex: 0 });
  });

  it('settles each week by one rule, whatever the flag does afterwards', async () => {
    const h = await household();
    await everyoneDoesTheirs(h, { Alex: 2 });
    await settle(h);
    // Week 1 stays as it was settled, also when it is settled again.
    await settle(h, week1, flags);
    expect(await changes(h)).toMatchObject({ Alex: -40 });
    await planned(h, week2);
    for (const occurrence of await openFor(h, 'Robin', week2)) await complete(h.head, occurrence);
    at(h, '2026-10-25T23:00:00Z');
    await settle(h, week2, flags);
    await settle(h, week2);
    expect(sum(await changes(h))).toBeCloseTo(-40, 9);
    const second = await changes(h, week2);
    expect(second.Robin).toBeGreaterThan(0);
    expect(sum(second)).toBeCloseTo(0, 9);
  });

  it('lets someone who joined after the draft owe nothing, and the others their part of what they did', async () => {
    const h = await household();
    const added = await addAdult(h.head, { name: 'Sam' });
    if (!added.ok) throw new Error(added.error);
    const [bins] = await openFor(h, 'Robin');
    await complete(h.head, bins ?? '', [added.memberId]);
    await settle(h, week1, flags);
    const changed = await changes(h);
    expect(changed.Sam).toBeCloseTo(20, 9);
    expect(changed.Robin).toBeCloseTo(-10, 9);
    expect(changed.Alex).toBeCloseTo(-10, 9);
  });

  it('changes no balance for a week in which nobody had a fair portion', async () => {
    const h = await household();
    await everyoneDoesTheirs(h, { Alex: 2 });
    await h.absent(h.robin, week1, '2026-10-18');
    await h.absent(h.alex, week1, '2026-10-18');
    await settle(h, week1, flags);
    expect(await changes(h)).toEqual({ Robin: 0, Alex: 0 });
  });
});

describe('settling a week with a swap (ADR-0002 §1, §5)', () => {
  /**
   * Ash Lane with Sam too, a profile without an account, its plan published with the bins, 20
   * points, for Alex. Since then, the bins cost Robin more.
   */
  const threeOfThem = async () => {
    const h = await plannedHousehold(db);
    const added = await addAdult(withTwoFactors(h), { name: 'Sam' });
    if (!added.ok) throw new Error(added.error);
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    const bins = await h.task('Bins', 20, 'weekly', '2026-10-14');
    await planned(h, week1);
    at(h, wednesday);
    const [row] = await h.inIt((tx) =>
      tx
        .select({ id: assignments.id, occurrence: assignments.occurrenceId })
        .from(assignments)
        .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
        .where(eq(occurrences.taskId, bins)),
    );
    if (!row) throw new Error('No bins');
    const inHands = { memberId: h.alex, cost: 20 };
    await h.inIt((tx) => tx.update(assignments).set(inHands).where(eq(assignments.id, row.id)));
    // Robin finds the bins harder than the dishes.
    const dishes = (await h.inIt((tx) => tx.select({ id: tasks.id }).from(tasks))).find(
      ({ id }) => id !== bins,
    );
    await answerComparison(h.head, { tasks: [bins, dishes?.id], harder: bins });
    return { ...h, sam: added.memberId, bins: row };
  };
  type Three = Awaited<ReturnType<typeof threeOfThem>>;

  /** Hands assignment `give` off from one to another, and gives what each saw it would change. */
  const handedOff = async (h: Three, give: string, from: string, to: string) => {
    const [by, answering] = [from, to].map((id) => (id === h.alex ? h.adult : h.head));
    if (!by || !answering) throw new Error('Nobody');
    const proposed = await proposeSwap(by, { from, give, to });
    if (!proposed.ok) throw new Error(proposed.error);
    const effect = async (context: HouseholdContext) => {
      const view = await viewPlan(context);
      const balance = view.ok ? view.swaps[0]?.balance : undefined;
      return balance ? balance.after - balance.now : null;
    };
    const effects = { by: await effect(by), answering: await effect(answering) };
    const accepted = await answerSwap(answering, { swap: proposed.swapId, accept: true });
    expect(accepted).toEqual({ ok: true });
    return effects;
  };

  /**
   * Everyone does what they have after the swaps that `swapping` makes, and the week is settled:
   * what that changed each balance by, beside the same week without a swap, in which the three with
   * equal shares would each have done what the plan gave them.
   */
  const changedBy = async (h: Three, swapping: () => Promise<void>, flags?: Flags) => {
    const without: Record<string, number> = { Sam: 0, ...(await loads(h, week1)) };
    const owed = Object.values(without).reduce((sum, points) => sum + points, 0) / 3;
    await swapping();
    await everyoneDoesTheirs(h);
    for (const occurrence of await openFor(h, 'Sam')) await complete(h.head, occurrence, [h.sam]);
    await settle(h, week1, flags);
    const changed = await changes(h);
    const difference = (name: string) => (changed[name] ?? NaN) - ((without[name] ?? 0) - owed);
    return { Alex: difference('Alex'), Robin: difference('Robin'), Sam: difference('Sam') };
  };

  /** What the bins cost whoever has them, and what they are charged at if not that. */
  const costs = async (h: Three) => {
    const [row] = await h.inIt((tx) =>
      tx
        .select({ cost: assignments.cost, charged: assignments.chargedCost })
        .from(assignments)
        .where(eq(assignments.id, h.bins.id)),
    );
    return row;
  };

  it('changes the balances of the two by what they were shown, and nobody else’s', async () => {
    const h = await threeOfThem();
    let shown: Awaited<ReturnType<typeof handedOff>> | undefined;
    const changed = await changedBy(h, async () => {
      shown = await handedOff(h, h.bins.id, h.alex, h.robin);
    });
    const { cost = null } = (await costs(h)) ?? {};
    expect(cost).toBeGreaterThan(20);
    expect(changed.Alex).toBeCloseTo(-20, 9);
    expect(changed.Robin).toBeCloseTo(cost ?? 0, 9);
    expect(changed.Sam).toBeCloseTo(0, 9);
    expect(shown).toEqual({ by: -20, answering: wholePoints(cost ?? 0) });
  });

  it('changes them by what they were shown but for how hard each finds it, together by nothing (ADR-0040 §2)', async () => {
    const h = await threeOfThem();
    const changed = await changedBy(
      h,
      async () => {
        await handedOff(h, h.bins.id, h.alex, h.robin);
      },
      settableFlags({ 'owed-by-done': true }),
    );
    // Robin finds the bins harder than Alex: everyone owes a third of that difference.
    const { cost } = (await costs(h)) ?? {};
    const third = ((cost ?? NaN) - 20) / 3;
    expect(third).toBeGreaterThan(0);
    expect(changed.Alex).toBeCloseTo(-20 - third, 9);
    expect(changed.Robin).toBeCloseTo((cost ?? NaN) - third, 9);
    expect(changed.Sam).toBeCloseTo(-third, 9);
  });

  it('charges what the plan gave, also once it is swapped on', async () => {
    const h = await threeOfThem();
    const changed = await changedBy(h, async () => {
      await handedOff(h, h.bins.id, h.alex, h.robin);
      await handedOff(h, h.bins.id, h.robin, h.sam);
    });
    expect(await costs(h)).toEqual({ cost: 20, charged: 20 });
    expect(changed.Alex).toBeCloseTo(-20, 9);
    expect(changed.Robin).toBeCloseTo(0, 9);
    expect(changed.Sam).toBeCloseTo(20, 9);
  });

  it('charges whoever a head moves it to after a swap at their own cost', async () => {
    const h = await threeOfThem();
    await handedOff(h, h.bins.id, h.alex, h.robin);
    expect(await costs(h)).toMatchObject({ charged: 20 });
    const [row] = await h.inIt((tx) =>
      tx
        .select({ version: assignments.version })
        .from(assignments)
        .where(eq(assignments.id, h.bins.id)),
    );
    expect(
      await moveAssignment(h.head, {
        assignment: h.bins.id,
        version: row?.version,
        member: h.sam,
      }),
    ).toEqual({ ok: true });
    expect(await costs(h)).toEqual({ cost: 20, charged: null });
  });

  it('charges whoever gets it when who swapped it in can’t today at their own cost', async () => {
    const h = await threeOfThem();
    await handedOff(h, h.bins.id, h.alex, h.robin);
    expect(await reportUnavailable(h.head, { member: h.robin, lastDay: '2026-10-18' })).toEqual({
      ok: true,
    });
    expect(await costs(h)).toEqual({ cost: 20, charged: null });
  });
});

describe('settling with what applied to the week (ADR-0002 §1, clarifications)', () => {
  it('uses the share of that week, kept from the next unpublished plan on', async () => {
    const h = await household();
    // On Wednesday of week 1, whose plan is published, Robin halves Alex's share.
    const [alex] = await h.inIt((tx) =>
      tx.select({ version: members.version }).from(members).where(eq(members.id, h.alex)),
    );
    const changed = await changeShare(withTwoFactors(h), {
      member: h.alex,
      percent: 50,
      version: alex?.version,
    });
    expect(changed).toMatchObject({ ok: true });
    // It applies from week 2, the next unpublished plan; the full share before it is kept too.
    const kept = await h.inIt((tx) =>
      tx
        .select({ fromWeek: shareChanges.fromWeek, percent: shareChanges.percent })
        .from(shareChanges)
        .orderBy(shareChanges.fromWeek),
    );
    expect(kept).toEqual([
      { fromWeek: week1, percent: null },
      { fromWeek: week2, percent: 50 },
    ]);
    // Week 1 is settled with the full share it was planned with: everyone did theirs, so 0 each.
    await everyoneDoesTheirs(h);
    await settle(h);
    for (const change of Object.values(await changes(h))) expect(change).toBeCloseTo(0, 9);
  });

  it('charges nothing to a member who joined after the plan was drafted, and credits what they did', async () => {
    const h = await household();
    // Sam joins on Wednesday of week 1, after its plan was drafted and published.
    const added = await addAdult(withTwoFactors(h), { name: 'Sam' });
    if (!added.ok) throw new Error(`Not added: ${added.error}`);
    // Sam does one of Alex's tasks; the rest do theirs.
    const [alexs] = await openFor(h, 'Alex');
    if (!alexs) throw new Error('Nothing for Alex');
    await complete(h.adult, alexs, [added.memberId]);
    await everyoneDoesTheirs(h);
    await settle(h);
    const changed = await changes(h);
    expect(changed.Sam).toBeCloseTo(20, 9);
    expect(changed.Alex).toBeCloseTo(-20, 9);
    expect(changed.Robin).toBeCloseTo(0, 9);
  });
});

describe('drafting with the balances (ADR-0001 §7, ADR-0002 §3)', () => {
  it('gives more to a member who is behind, at the household’s rebalance rate', async () => {
    const h = await household();
    await h.inIt((tx) => tx.update(households).set({ rebalance: 'fast' }));
    // Alex did none of their 80 points, Robin all of theirs.
    await everyoneDoesTheirs(h, { Alex: 4 });
    await settle(h);
    expect(await changes(h)).toMatchObject({ Alex: -80 });
    await h.correction(h.alex, -80);
    // Week 3's draft time, Saturday 24 October 00:00 in Brussels, after week 1 was settled.
    at(h, '2026-10-23T22:00:00Z');
    await planned(h, week3);
    const load = await loads(h, week3);
    // Fast: the plan catches up on half of a balance, 80 of Alex's 160 points, so Alex gets four
    // tasks of 20 first, and then half of the other four.
    expect(load).toEqual({ Alex: 120, Robin: 40 });
    const reasons = (await h.plan(week3))?.rows.filter((row) => row.member === 'Alex');
    expect(reasons).toContainEqual(expect.objectContaining({ reason: 'catching up' }));
  });

  it('uses the balances up to the week before last, also for a draft made late', async () => {
    const h = await household();
    await h.inIt((tx) => tx.update(households).set({ rebalance: 'fast' }));
    await everyoneDoesTheirs(h, { Alex: 4 });
    await settle(h);
    // Week 2 drafted once it began, after week 1 was settled: week 1 is the week before it, not
    // the week before last, so its work counts from week 3's draft on (ADR-0002 §3, clarification).
    await planned(h, week2);
    const load = await loads(h, week2);
    expect(load.Alex).toBe(load.Robin);
  });
});

describe('householdBalances (ADR-0002 §6)', () => {
  /** A settled week 1 in which Alex skipped one task and picked up two of Robin's. */
  const settled = async () => {
    const h = await household();
    const robins = await openFor(h, 'Robin');
    for (const occurrence of robins.slice(0, 2)) await complete(h.adult, occurrence);
    await everyoneDoesTheirs(h, { Alex: 1 });
    await settle(h);
    return h;
  };

  it('shows every member each balance and what each settled week changed it by, and nothing else', async () => {
    const h = await settled();
    // Alex did 3 of their 4 and 2 of Robin's: 100 of the 80 owed; Robin did 2 of their 4: 40.
    const expected = {
      ok: true,
      rebalance: 'normal',
      members: [
        {
          id: h.robin,
          name: 'Robin',
          balance: -40,
          history: [
            {
              kind: 'settlement',
              start: Temporal.PlainDate.from(week1),
              end: Temporal.PlainDate.from(week2),
              change: -40,
            },
          ],
        },
        {
          id: h.alex,
          name: 'Alex',
          balance: 20,
          history: [
            {
              kind: 'settlement',
              start: Temporal.PlainDate.from(week1),
              end: Temporal.PlainDate.from(week2),
              change: 20,
            },
          ],
        },
      ],
      former: [],
      comeToZero: false,
      mayCorrect: false,
    };
    // Each member, the head and an adult alike, sees the same (ADR-0012 §3), but only a head may
    // correct them (§7).
    expect(await householdBalances(h.head)).toEqual({ ...expected, mayCorrect: true });
    expect(await householdBalances(h.adult)).toEqual(expected);
    // A child too (ADR-0018 §5).
    const child = { ...h.adult, member: { ...h.adult.member, role: 'child' as const } };
    expect(await householdBalances(child)).toEqual(expected);
  });

  it('says whether all balances together come to zero, former members’ too (ADR-0040 §2)', async () => {
    const together = async (h: PlannedHousehold) => {
      const result = await householdBalances(h.adult);
      return result.ok ? result.comeToZero : result.error;
    };
    const h = await household();
    expect(await together(h)).toBe(true);
    await everyoneDoesTheirs(h, { Alex: 2 });
    await settle(h, week1, settableFlags({ 'owed-by-done': true }));
    expect(await together(h)).toBe(true);
    // Who left keeps their balance, which still counts.
    expect(await removeMember({ ...h.head, recentSignIn: true }, { member: h.alex })).toEqual({
      ok: true,
    });
    expect(await householdBalances(h.head)).toMatchObject({
      members: [{ name: 'Robin', balance: 20 }],
      former: [{ balance: -20 }],
      comeToZero: true,
    });
    await h.correction(h.robin, 30);
    expect(await householdBalances(h.head)).toMatchObject({ comeToZero: false });
    // Settled by what was planned, the balances sink together.
    const before = await household();
    await everyoneDoesTheirs(before, { Alex: 2 });
    await settle(before);
    expect(await together(before)).toBe(false);
  });

  it('never returns what anyone owed or did, which would tell shares and burdens (ADR-0018 §4)', async () => {
    const h = await settled();
    const keys = new Set<string>();
    const collect = (value: unknown) => {
      if (value instanceof Temporal.PlainDate) return;
      if (Array.isArray(value)) for (const item of value) collect(item);
      else if (value !== null && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
          keys.add(key);
          collect(item);
        }
      }
    };
    collect(await householdBalances(h.adult));
    expect([...keys].sort()).toEqual([
      'balance',
      'change',
      'comeToZero',
      'end',
      'former',
      'history',
      'id',
      'kind',
      'mayCorrect',
      'members',
      'name',
      'ok',
      'rebalance',
      'start',
    ]);
    // Nor does the ledger keep them.
    const [entry] = await h.inIt((tx) => tx.select().from(ledgerEntries).limit(1));
    expect(Object.keys(entry ?? {}).sort()).toEqual([
      'at',
      'change',
      'correctedBy',
      'householdId',
      'id',
      'kind',
      'memberId',
      'reason',
      'week',
    ]);
  });

  it('in whole points, a half rounded away from 0 (ADR-0002 §6, clarification)', async () => {
    const h = await household();
    const { householdId } = h;
    const at = new Date('2026-10-19T00:00:00Z');
    await h.inIt((tx) =>
      tx.insert(ledgerEntries).values(
        [
          { memberId: h.robin, change: 12.5 },
          { memberId: h.alex, change: -12.5 },
        ].map((entry) => ({ ...entry, householdId, week: week1, kind: 'settlement' as const, at })),
      ),
    );
    expect(await householdBalances(h.adult)).toMatchObject({
      members: [
        { name: 'Robin', balance: 13, history: [{ change: 13 }] },
        { name: 'Alex', balance: -13, history: [{ change: -13 }] },
      ],
    });
  });

  it('rounds the balance from the exact entries, so the weeks shown may not add up to it', async () => {
    const h = await household();
    await planned(h, week2);
    const { householdId, robin: memberId } = h;
    const at = new Date('2026-10-26T00:00:00Z');
    await h.inIt((tx) =>
      tx.insert(ledgerEntries).values(
        [week1, week2].map((week) => ({
          householdId,
          memberId,
          week,
          kind: 'settlement' as const,
          change: 12.5,
          at,
        })),
      ),
    );
    expect(await householdBalances(h.adult)).toMatchObject({
      members: [
        { name: 'Robin', balance: 25, history: [{ change: 13 }, { change: 13 }] },
        { name: 'Alex', balance: 0 },
      ],
    });
  });

  it('newest week first, also when the weeks were settled in reverse, a correction by its day', async () => {
    const h = await household();
    await planned(h, week2);
    at(h, '2026-10-19T08:00:00Z');
    const checked = await correctBalance(h.head, { member: h.alex, ...correction });
    if (!checked.ok || checked.posted) throw new Error('Not checked');
    await correctBalance(h.head, { member: h.alex, ...correction, ...checked.check });
    at(h, '2026-10-25T23:00:00Z');
    await settle(h, week2);
    h.clock.advance({ minutes: 1 });
    await settle(h, week1);
    const result = await householdBalances(h.adult);
    const alex = result.ok && result.members.find((m) => m.id === h.alex);
    const shown = alex && alex.history.map((e) => (e.kind === 'settlement' ? e.start : e.day));
    // The correction is of the Monday on which week 1 ended, and week 2 began.
    expect(shown && shown.map(String)).toEqual([week2, '2026-10-19', week1]);
  });

  it('newest week first, with the balance the sum of the ledger’s entries', async () => {
    const h = await household();
    await everyoneDoesTheirs(h, { Alex: 1 });
    await settle(h);
    // Week 2 is drafted late, as the scheduler catches up, so its plan is for the whole week.
    await planned(h, week2);
    at(h, '2026-10-25T23:00:00Z');
    await settle(h, week2);
    const result = await householdBalances(h.adult);
    if (!result.ok) throw new Error('Not shown');
    const alex = result.members.find((m) => m.id === h.alex);
    expect(alex?.history.map((w) => w.kind === 'settlement' && w.start.toString())).toEqual([
      week2,
      week1,
    ]);
    const entries = await h.inIt((tx) =>
      tx
        .select({ change: ledgerEntries.change })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.memberId, h.alex)),
    );
    expect(entries).toHaveLength(2);
    const sum = entries.reduce((total, { change }) => total + change, 0);
    expect(alex?.balance).toBe(wholePoints(sum));
  });

  it('shows 0 and no history for a household with no week settled yet', async () => {
    const h = await household();
    expect(await householdBalances(h.head)).toMatchObject({
      ok: true,
      members: [
        { name: 'Robin', balance: 0, history: [] },
        { name: 'Alex', balance: 0, history: [] },
      ],
    });
  });

  it('is refused to a profile without an account (ADR-0018 §4)', async () => {
    const h = await household();
    expect(
      await householdBalances({ ...h.adult, member: { ...h.adult.member, hasAccount: false } }),
    ).toEqual({ ok: false, error: 'not-allowed' });
  });

  it('shows nothing of another household’s ledger (TEST-4, ADR-0008 §9)', async () => {
    const ash = await settled();
    const birch = await household();
    const seen = await householdBalances(birch.head);
    expect(seen).toEqual({
      ok: true,
      rebalance: 'normal',
      comeToZero: true,
      mayCorrect: true,
      members: [
        { id: birch.robin, name: 'Robin', balance: 0, history: [] },
        { id: birch.alex, name: 'Alex', balance: 0, history: [] },
      ],
      former: [],
    });
    expect(await birch.inIt((tx) => tx.select().from(ledgerEntries))).toEqual([]);
    expect(await ash.inIt((tx) => tx.select().from(ledgerEntries))).toHaveLength(2);
  });
});
