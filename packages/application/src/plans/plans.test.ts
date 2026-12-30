import { awayPeriods, members, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAbsence } from '../availability/absences';
import { completeOccurrence } from '../completions/complete-occurrence';
import { addAdult } from '../households/add-adult';
import { endMembership } from '../households/end-membership';
import type { HouseholdContext } from '../households/membership';
import { countToTell } from '../notifications/daily-overview';
import { addTask } from '../tasks/add-task';
import { closeDueOccurrences } from './closing';
import { draftPlan } from './draft-plan';
import { planningOf } from './planning';
import { publishPlan } from './publish-plan';
import { plannedHousehold, type PlannedHousehold } from './testing';
import { whileThey } from '../testing';
import { viewPlan } from './view-plan';

// Drafting and publishing each week's plan (ADR-0006 §1–§2) from the household's tasks, members,
// shares and availability (ADR-0001 §4–§7, ADR-0005), on a real database (TEST-11). The domain
// tests the allocation itself; these test the wiring.

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const household = (options?: Parameters<typeof plannedHousehold>[1]) =>
  plannedHousehold(db, options);

// The week of Monday 12 October 2026, and the next.
const week1 = '2026-10-12';
const week2 = '2026-10-19';

/** Dishes every day, vacuuming on Wednesdays and the bathroom on Fridays: 215 minutes a week. */
const chores = async (h: PlannedHousehold) => ({
  dishes: await h.task('Dishes', 20, 'daily', '2026-10-08'),
  vacuum: await h.task('Vacuum', 30, 'weekly', '2026-10-14'),
  bathroom: await h.task('Bathroom', 45, 'weekly', '2026-10-16'),
});

const drafted = async (context: Parameters<typeof draftPlan>[0], week = week1) => {
  const result = await draftPlan(context, { week });
  if (!result.ok || !result.planned) throw new Error(`Not drafted: ${JSON.stringify(result)}`);
  return result.planId;
};

/** The points each member got in the plan of `week`. */
const loads = async (h: PlannedHousehold, week = week1) => {
  const plan = await h.plan(week);
  const points: Record<string, number> = { Robin: 0, Alex: 0 };
  for (const row of plan?.rows ?? []) {
    if (row.member) points[row.member] = (points[row.member] ?? 0) + (row.cost ?? 0);
  }
  return points;
};

describe('draftPlan (ADR-0001 §7, ADR-0006 §2)', () => {
  it('gives every occurrence of the week to someone, at its minutes, in fair portions', async () => {
    const h = await household();
    await chores(h);
    const planId = await drafted(h.scheduler);
    const plan = await h.plan(week1);
    expect(plan).toMatchObject({
      id: planId,
      weekEnd: '2026-10-19',
      status: 'draft',
      publishedAt: null,
      version: 1,
    });
    expect(plan?.rows).toHaveLength(9);
    for (const row of plan?.rows ?? []) {
      expect(row.member).not.toBeNull();
      // Every burden is 1.0 until the comparison game brings evidence (ADR-0003 §2).
      expect(row.cost).toBe({ Dishes: 20, Vacuum: 30, Bathroom: 45 }[row.task]);
      expect(row.reason).toBe('lowest relative load');
      expect(row.status).toBe('open');
    }
    expect(plan?.rows.filter((row) => row.task === 'Dishes').map((row) => row.date)).toEqual([
      '2026-10-12',
      '2026-10-13',
      '2026-10-14',
      '2026-10-15',
      '2026-10-16',
      '2026-10-17',
      '2026-10-18',
    ]);
    // Two full shares: about half each, within the largest task.
    const { Robin = 0, Alex = 0 } = await loads(h);
    expect(Robin + Alex).toBe(215);
    expect(Math.abs(Robin - Alex)).toBeLessThanOrEqual(45);
  });

  it('gives nothing to a member whose share is 0 (ADR-0001 §7, clarification)', async () => {
    const h = await household();
    await chores(h);
    await h.share(h.alex, 0);
    await drafted(h.scheduler);
    const plan = await h.plan(week1);
    expect(new Set(plan?.rows.map((row) => row.member))).toEqual(new Set(['Robin']));
    expect(new Set(plan?.rows.map((row) => row.reason))).toEqual(new Set(['only eligible member']));
  });

  it('gives less to a member with a lower temporary share that week (ADR-0001 §4)', async () => {
    const h = await household();
    await chores(h);
    await h.temporaryShare(h.alex, '2026-10-01', '2026-10-31', 50);
    await drafted(h.scheduler);
    const { Robin = 0, Alex = 0 } = await loads(h);
    // A third for Alex, about.
    expect(Alex).toBeGreaterThan(0);
    expect(Math.abs(Alex - 215 / 3)).toBeLessThanOrEqual(45);
    expect(Robin).toBeGreaterThan(Alex);
  });

  it('gives nothing to a member absent all week, and less to one absent part of it (ADR-0005 §2)', async () => {
    const away = await household();
    await chores(away);
    await away.absent(away.alex, '2026-10-12', '2026-10-18');
    await drafted(away.scheduler);
    expect(await loads(away)).toEqual({ Robin: 215, Alex: 0 });

    const partly = await household();
    await chores(partly);
    // Home three days of seven: three tenths of the work, about.
    await partly.absent(partly.alex, '2026-10-12', '2026-10-15');
    await drafted(partly.scheduler);
    const { Robin = 0, Alex = 0 } = await loads(partly);
    expect(Alex).toBeGreaterThan(0);
    expect(Math.abs(Alex - (215 * 3) / 10)).toBeLessThanOrEqual(45);
    expect(Robin).toBeGreaterThan(Alex);
  });

  it('plans no week the household is away for entirely (ADR-0005 §5)', async () => {
    const h = await household();
    await chores(h);
    await h.away('2026-10-10', '2026-10-20');
    expect(await draftPlan(h.scheduler, { week: week1 })).toEqual({ ok: true, planned: false });
    expect(await h.plan(week1)).toBeUndefined();
    expect(await h.occurrences()).toEqual([]);
  });

  it('counts a week partly away over its days at home only (ADR-0005 §5)', async () => {
    // Away Monday to Wednesday; Alex is away Thursday to Sunday, so never home this week.
    const absent = await household();
    await chores(absent);
    await absent.away('2026-10-12', '2026-10-14');
    await absent.absent(absent.alex, '2026-10-15', '2026-10-18');
    await drafted(absent.scheduler);
    // The dishes of the three days away are skipped (ADR-0038 §2).
    expect(await loads(absent)).toEqual({ Robin: 155, Alex: 0 });

    // Alex's share is 0 on the days at home, whatever it is on the days away.
    const resting = await household();
    await chores(resting);
    await resting.away('2026-10-12', '2026-10-14');
    await resting.temporaryShare(resting.alex, '2026-10-15', '2026-10-18', 0);
    await drafted(resting.scheduler);
    expect(await loads(resting)).toEqual({ Robin: 155, Alex: 0 });
  });

  it('gives what nobody can take to nobody, with the cause, for the heads (ADR-0001 §7)', async () => {
    const h = await household();
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await h.share(h.alex, 0);
    await h.absent(h.robin, '2026-10-12', '2026-10-18');
    await drafted(h.scheduler);
    expect((await h.plan(week1))?.rows).toEqual([
      expect.objectContaining({
        task: 'Vacuum',
        member: null,
        cost: null,
        reason: null,
        cause: 'nobody eligible',
      }),
    ]);
  });

  it('never drafts for a household in setup, or a week before its first (ADR-0007 §2)', async () => {
    const inSetup = await household({ started: null });
    await chores(inSetup);
    expect(await draftPlan(inSetup.scheduler, { week: week1 })).toEqual({
      ok: false,
      error: 'not-started',
    });
    expect(await draftPlan(inSetup.head, { week: week1 })).toEqual({
      ok: false,
      error: 'not-started',
    });
    const later = await household({ started: week2 });
    await chores(later);
    expect(await draftPlan(later.scheduler, { week: week1 })).toEqual({
      ok: false,
      error: 'not-started',
    });
    expect(await inSetup.plan(week1)).toBeUndefined();
    expect(await later.plan(week1)).toBeUndefined();
  });

  it('drafts a week once as the scheduler: running twice changes nothing (CODE-19)', async () => {
    const h = await household();
    await chores(h);
    const planId = await drafted(h.scheduler);
    const before = await h.plan(week1);
    h.clock.advance({ minutes: 1 });
    await h.task('Windows', 15, 'weekly', '2026-10-13');
    expect(await draftPlan(h.scheduler, { week: '2026-10-15' })).toEqual({
      ok: true,
      planned: true,
      planId,
    });
    expect(await h.plan(week1)).toEqual(before);
  });

  it('replaces the draft when a head drafts it again, keeping each occurrence (ADR-0006 §2)', async () => {
    const h = await household();
    await chores(h);
    const planId = await drafted(h.scheduler);
    const before = await h.plan(week1);
    h.clock.advance({ hours: 1 });
    await h.task('Windows', 15, 'weekly', '2026-10-13');
    expect(await drafted(h.head)).toBe(planId);
    const after = await h.plan(week1);
    expect(after).toMatchObject({ version: 2, status: 'draft' });
    expect(after?.draftedAt).toEqual(new Date('2026-10-08T09:00:00Z'));
    expect(after?.rows).toHaveLength(10);
    expect(after?.rows.map((row) => row.task)).toContain('Windows');
    // The same occurrences, kept across drafts: the domain knows them as task@date.
    const dishesIn = (plan: typeof before) =>
      plan?.rows.filter((row) => row.task === 'Dishes').map((row) => row.occurrence);
    expect(dishesIn(after)).toEqual(dishesIn(before));
    expect((await h.occurrences()).filter((o) => o.task === 'Dishes')).toHaveLength(7);
  });

  it('removes a draft drafted again once the household is away all week', async () => {
    const h = await household();
    await chores(h);
    await drafted(h.scheduler);
    await h.away('2026-10-12', '2026-10-18');
    expect(await draftPlan(h.head, { week: week1 })).toEqual({ ok: true, planned: false });
    expect(await h.plan(week1)).toBeUndefined();
    expect(await h.occurrences()).toEqual([]);
  });

  it('never changes a published plan, which is frozen (ADR-0006 §3)', async () => {
    const h = await household();
    await chores(h);
    await drafted(h.scheduler);
    expect(await publishPlan(h.scheduler, { week: week1 })).toEqual({ ok: true });
    const published = await h.plan(week1);
    await h.task('Windows', 15, 'weekly', '2026-10-13');
    for (const context of [h.head, h.scheduler]) {
      expect(await draftPlan(context, { week: week1 })).toEqual({
        ok: false,
        error: 'published',
      });
    }
    expect(await h.plan(week1)).toEqual(published);
  });

  it('is for heads with two factors and the scheduler only (ADR-0006 §2, TEST-4)', async () => {
    const h = await household();
    await chores(h);
    const refused = { ok: false, error: 'not-allowed' };
    expect(await draftPlan(h.adult, { week: week1 })).toEqual(refused);
    for (const are of [{ twoFactor: false }, { role: 'child' }, { hasAccount: false }] as const) {
      expect(
        await whileThey(h.head, are, (someone) => draftPlan(someone, { week: week1 })),
      ).toEqual(refused);
    }
    expect(await h.plan(week1)).toBeUndefined();
  });

  it('refuses a week that isn’t a day (CODE-12)', async () => {
    const h = await household();
    for (const week of ['next week', '2026-02-30', 20261012, undefined]) {
      expect(await draftPlan(h.head, { week })).toEqual({ ok: false, error: 'invalid' });
    }
  });

  it('drafts within its own household only (TEST-4)', async () => {
    const ash = await household();
    const birch = await household();
    await chores(ash);
    await chores(birch);
    await drafted(ash.scheduler);
    expect(await birch.plan(week1)).toBeUndefined();
    expect(await birch.occurrences()).toEqual([]);
  });
});

describe('the weeks after (ADR-0002 §2, ADR-0004 §4)', () => {
  /** Week 1 drafted and published, then the clock on Saturday of week 1 and week 2 drafted. */
  const twoWeeks = async (h: PlannedHousehold) => {
    await drafted(h.scheduler, week1);
    await publishPlan(h.scheduler, { week: week1 });
    h.clock.advance({ hours: 9 * 24 });
    return drafted(h.scheduler, week2);
  };

  it('rolls an open occurrence over into the next week, or marks it to close if a new one replaces it', async () => {
    const h = await household();
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await h.task('Windows', 15, 'biweekly', '2026-10-14');
    const week2Plan = await twoWeeks(h);
    const rows = (await h.plan(week2))?.rows;
    expect(rows?.map((row) => [row.task, row.date])).toEqual([
      // Not done in week 1, and no new one in week 2: it rolls over.
      ['Windows', '2026-10-14'],
      ['Vacuum', '2026-10-21'],
    ]);
    const week1Windows = (await h.plan(week1))?.rows.find((row) => row.task === 'Windows');
    expect(rows?.[0]?.occurrence).toBe(week1Windows?.occurrence);
    // Still week 1's work until week 2 begins, which closes it if nobody did it (`closing.test.ts`).
    expect(await h.occurrences()).toEqual([
      expect.objectContaining({
        task: 'Vacuum',
        date: '2026-10-14',
        status: 'open',
        closedByPlan: week2Plan,
      }),
      expect.objectContaining({
        task: 'Windows',
        date: '2026-10-14',
        status: 'open',
        closedByPlan: null,
      }),
      expect.objectContaining({ task: 'Vacuum', date: '2026-10-21', status: 'open' }),
    ]);
  });

  it('marks a lapsing occurrence whose window ends with its week to close as the next begins', async () => {
    const h = await household();
    await h.task('Bins', 5, 'weekly', '2026-10-14', 'lapse');
    await h.task('Plants', 10, 'biweekly', '2026-10-14', 'lapse');
    const week2Plan = await twoWeeks(h);
    expect((await h.plan(week2))?.rows.map((row) => [row.task, row.date])).toEqual([
      ['Bins', '2026-10-21'],
    ]);
    const marked = { status: 'open', closedByPlan: week2Plan };
    expect(await h.occurrences()).toEqual([
      expect.objectContaining({ task: 'Bins', date: '2026-10-14', ...marked }),
      expect.objectContaining({ task: 'Plants', date: '2026-10-14', ...marked }),
      expect.objectContaining({ task: 'Bins', date: '2026-10-21', status: 'open' }),
    ]);
  });

  it('marks the same occurrences when a head drafts the next week again', async () => {
    const h = await household();
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await h.task('Windows', 15, 'biweekly', '2026-10-14');
    await h.task('Plants', 10, 'biweekly', '2026-10-14', 'lapse');
    await twoWeeks(h);
    const once = await h.occurrences();
    const plan = await h.plan(week2);
    await drafted(h.head, week2);
    expect(await h.occurrences()).toEqual(once);
    expect((await h.plan(week2))?.rows.map((row) => row.occurrence)).toEqual(
      plan?.rows.map((row) => row.occurrence),
    );
  });

  describe('when the household turns out to be away for the last week a floating one waited for (ADR-0005 §5)', () => {
    const lastWeek = '2026-11-02';
    const backWeek = '2026-11-09';
    const waitedForAway = async (onMiss: string) => {
      const h = await household();
      // Monthly from 12 October: it floats over the weeks up to the one of 12 November.
      await h.task('Fridge', 60, 'monthly', week1, onMiss);
      for (const week of [week1, week2, '2026-10-26']) {
        await h.oneOff('Paint', 300, week);
        await drafted(h.scheduler, week);
        await publishPlan(h.scheduler, { week });
      }
      h.clock.advance({ hours: 20 * 24 });
      await h.away(lastWeek, '2026-11-08');
      expect(await draftPlan(h.scheduler, { week: lastWeek })).toEqual({
        ok: true,
        planned: false,
      });
      return h;
    };
    const fridges = async (h: PlannedHousehold) =>
      (await h.occurrences())
        .filter(({ task }) => task === 'Fridge')
        .map(({ date, status }) => [date, status]);

    it('plans it in the first week with a plan, if it rolls over', async () => {
      const h = await waitedForAway('roll over');
      await h.oneOff('Paint', 300, backWeek);
      await drafted(h.scheduler, backWeek);
      expect(await fridges(h)).toEqual([['2026-10-12', 'open']]);
    });

    it('closes it as missed, if it lapses, also when that week is drafted again', async () => {
      const h = await waitedForAway('lapse');
      await h.oneOff('Paint', 300, backWeek);
      await drafted(h.scheduler, backWeek);
      expect(await fridges(h)).toEqual([['2026-10-12', 'open']]);
      // Only once that week begins, as with any other.
      h.clock.advance({ hours: 12 * 24 });
      await closeDueOccurrences(h.scheduler);
      expect(await fridges(h)).toEqual([['2026-10-12', 'missed']]);
      await drafted(h.head, backWeek);
      expect(await fridges(h)).toEqual([['2026-10-12', 'missed']]);
    });

    it('plans it in its last week after all, once the household is back early', async () => {
      const h = await waitedForAway('lapse');
      await h.oneOff('Paint', 300, backWeek);
      await drafted(h.scheduler, backWeek);
      await h.inIt((tx) => tx.update(awayPeriods).set({ lastDay: '2026-11-04' }));
      await drafted(h.head, lastWeek);
      const held = async (week: string) =>
        (await h.plan(week))?.rows.some(({ task }) => task === 'Fridge');
      expect([await held(lastWeek), await held(backWeek)]).toEqual([true, false]);
      expect(await fridges(h)).toEqual([['2026-10-12', 'open']]);
      // Not done there, it is missed as that week ends.
      h.clock.advance({ hours: 12 * 24 });
      await closeDueOccurrences(h.scheduler);
      expect(await fridges(h)).toEqual([['2026-10-12', 'missed']]);
    });
  });

  it('places a floating occurrence once, and carries it on as the same occurrence', async () => {
    const h = await household();
    // Monthly from 8 October: it floats over the weeks up to the one of 8 November.
    await h.task('Fridge', 60, 'monthly', '2026-10-08');
    await twoWeeks(h);
    const fridge = (week: string) => h.plan(week).then((plan) => plan?.rows);
    const [first] = (await fridge(week1)) ?? [];
    expect(first).toMatchObject({ task: 'Fridge', date: '2026-10-08' });
    expect(await fridge(week2)).toEqual([
      expect.objectContaining({ occurrence: first?.occurrence, date: '2026-10-08' }),
    ]);
    expect(await h.occurrences()).toHaveLength(1);
  });
});

describe('"since last done" tasks (ADR-0004 §8)', () => {
  const week3 = '2026-10-26';
  const week4 = '2026-11-02';
  const rowsOf = async (h: PlannedHousehold, week: string) =>
    ((await h.plan(week))?.rows ?? []).map((row) => [row.task, row.date]);

  it('plans one in the week it is due, and again each week until it is done, as one occurrence', async () => {
    const h = await household();
    await h.sinceLastDone('Oven', 40, { count: 6, unit: 'weeks' }, '2026-10-14');
    await drafted(h.scheduler, week1);
    await publishPlan(h.scheduler, { week: week1 });
    h.clock.advance({ hours: 9 * 24 });
    await drafted(h.scheduler, week2);
    expect(await rowsOf(h, week1)).toEqual([['Oven', '2026-10-14']]);
    // Not done: it stays due, the same occurrence, and never closes as missed.
    expect(await rowsOf(h, week2)).toEqual([['Oven', '2026-10-14']]);
    const [week1Oven] = (await h.plan(week1))?.rows ?? [];
    const [week2Oven] = (await h.plan(week2))?.rows ?? [];
    expect(week2Oven?.occurrence).toBe(week1Oven?.occurrence);
    expect(await h.occurrences()).toEqual([
      expect.objectContaining({ task: 'Oven', status: 'open', closedByPlan: null }),
    ]);
  });

  it('counts from the day it was last done', async () => {
    const h = await household();
    await h.sinceLastDone('Oven', 40, { count: 2, unit: 'weeks' }, '2026-10-14');
    await drafted(h.scheduler, week1);
    await publishPlan(h.scheduler, { week: week1 });
    // Done on Thursday 15 October, so due again on 29 October, in the week after next.
    h.clock.advance({ hours: 7 * 24 });
    const [oven] = (await h.plan(week1))?.rows ?? [];
    const done = await completeOccurrence(h.head, { occurrence: oven?.occurrence });
    expect(done.ok).toBe(true);
    h.clock.advance({ hours: 2 * 24 });
    await drafted(h.scheduler, week2);
    expect(await rowsOf(h, week2)).toEqual([]);
    h.clock.advance({ hours: 7 * 24 });
    await drafted(h.scheduler, week3);
    expect(await rowsOf(h, week3)).toEqual([['Oven', '2026-10-29']]);
  });

  it('doesn’t count the days the household is away, even in a week before', async () => {
    const h = await household();
    await h.sinceLastDone('Oven', 40, { count: 2, unit: 'weeks' }, '2026-10-14');
    await drafted(h.scheduler, week1);
    await publishPlan(h.scheduler, { week: week1 });
    h.clock.advance({ hours: 7 * 24 });
    const [oven] = (await h.plan(week1))?.rows ?? [];
    await completeOccurrence(h.head, { occurrence: oven?.occurrence });
    // Five days away in week 2 move it from 29 October to 3 November.
    await h.away('2026-10-20', '2026-10-24');
    h.clock.advance({ hours: 9 * 24 });
    await drafted(h.scheduler, week3);
    expect(await rowsOf(h, week3)).toEqual([]);
    h.clock.advance({ hours: 7 * 24 });
    await drafted(h.scheduler, week4);
    expect(await rowsOf(h, week4)).toEqual([['Oven', '2026-11-03']]);
  });
});

describe('one-off tasks (ADR-0004 §4)', () => {
  const twoWeeks = async (h: PlannedHousehold) => {
    await drafted(h.scheduler, week1);
    await publishPlan(h.scheduler, { week: week1 });
    h.clock.advance({ hours: 9 * 24 });
    return drafted(h.scheduler, week2);
  };

  it('plans one in the week of its date, and rolls it over or lets it lapse like any task', async () => {
    const h = await household();
    await h.oneOff('Fix the shelf', 30, '2026-10-14');
    await h.oneOff('Post the parcel', 15, '2026-10-15', { onMiss: 'lapse' });
    const week2Plan = await twoWeeks(h);
    expect((await h.plan(week1))?.rows.map((row) => [row.task, row.date])).toEqual([
      ['Fix the shelf', '2026-10-14'],
      ['Post the parcel', '2026-10-15'],
    ]);
    // Not done in week 1: the shelf still needs fixing, the parcel's moment has passed.
    expect((await h.plan(week2))?.rows.map((row) => [row.task, row.date])).toEqual([
      ['Fix the shelf', '2026-10-14'],
    ]);
    expect(await h.occurrences()).toEqual([
      expect.objectContaining({ task: 'Fix the shelf', status: 'open', closedByPlan: null }),
      expect.objectContaining({ task: 'Post the parcel', status: 'open', closedByPlan: week2Plan }),
    ]);
  });

  it('keeps a deadline as the end of its own window', async () => {
    const h = await household();
    await h.oneOff('Post the parcel', 15, '2026-10-14', { deadline: '2026-10-16' });
    await drafted(h.scheduler, week1);
    expect((await h.plan(week1))?.rows.map((row) => row.task)).toEqual(['Post the parcel']);
    // The end of Friday 16 October in Brussels.
    expect(await h.occurrences()).toEqual([
      expect.objectContaining({ windowEnd: new Date('2026-10-16T22:00:00Z') }),
    ]);
  });

  it('skips one whose whole window falls while the household is away (ADR-0005 §5)', async () => {
    const h = await household();
    await chores(h);
    await h.oneOff('Post the parcel', 15, '2026-10-12', { deadline: '2026-10-13' });
    await h.away('2026-10-12', '2026-10-14');
    const planId = await drafted(h.scheduler);
    const parcel = {
      task: 'Post the parcel',
      date: '2026-10-12',
      status: 'away',
      closedByPlan: planId,
      // The end of Tuesday 13 October in Brussels.
      windowEnd: new Date('2026-10-13T22:00:00Z'),
    };
    expect(await h.occurrences()).toContainEqual(expect.objectContaining(parcel));
    const rows = (await h.plan(week1))?.rows ?? [];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((row) => row.task)).not.toContain('Post the parcel');
    // Drafted again, it is skipped once more.
    await drafted(h.head);
    expect((await h.occurrences()).filter((o) => o.task === 'Post the parcel')).toEqual([
      expect.objectContaining(parcel),
    ]);
  });

  it('plans one whose date has passed no more once its window is over', async () => {
    const h = await household();
    await h.oneOff('Fix the shelf', 30, '2026-10-06', { onMiss: 'lapse' });
    await drafted(h.scheduler, week1);
    expect((await h.plan(week1))?.rows).toEqual([]);
  });
});

describe('publishPlan (ADR-0006 §2)', () => {
  it('publishes the draft, recording when, once (CODE-19)', async () => {
    const h = await household();
    await chores(h);
    await drafted(h.scheduler);
    h.clock.advance({ hours: 2 });
    expect(await publishPlan(h.scheduler, { week: week1 })).toEqual({ ok: true });
    const plan = await h.plan(week1);
    expect(plan).toMatchObject({ status: 'published', version: 2 });
    expect(plan?.publishedAt).toEqual(new Date('2026-10-08T10:00:00Z'));
    h.clock.advance({ hours: 2 });
    expect(await publishPlan(h.scheduler, { week: week1 })).toEqual({ ok: true });
    expect(await h.plan(week1)).toEqual(plan);
  });

  it('lets a head publish early the draft they saw (ADR-0006 §2, ADR-0019 §5)', async () => {
    const h = await household();
    await chores(h);
    await drafted(h.scheduler);
    await drafted(h.head);
    expect(await publishPlan(h.head, { week: week1, version: 1 })).toEqual({
      ok: false,
      error: 'conflict',
    });
    expect(await publishPlan(h.head, { week: week1 })).toEqual({ ok: false, error: 'invalid' });
    expect((await h.plan(week1))?.status).toBe('draft');
    expect(await publishPlan(h.head, { week: '2026-10-16', version: 2 })).toEqual({ ok: true });
    expect((await h.plan(week1))?.status).toBe('published');
  });

  it('finds nothing to publish for a week without a draft', async () => {
    const h = await household();
    expect(await publishPlan(h.scheduler, { week: week1 })).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('is for heads with two factors and the scheduler only (TEST-4)', async () => {
    const h = await household();
    await chores(h);
    await drafted(h.scheduler);
    for (const member of [h.adult.member, { ...h.head.member, twoFactor: false }]) {
      expect(await publishPlan({ ...h.head, member }, { week: week1, version: 1 })).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
    expect((await h.plan(week1))?.status).toBe('draft');
  });
});

describe('viewPlan (ADR-0006 §2, ADR-0007 §5)', () => {
  it('shows heads the draft, with what nobody can take and when it is published', async () => {
    const h = await household();
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await h.task('Windows', 15, 'weekly', '2026-10-13');
    await drafted(h.scheduler);
    // Sunday 11 October 12:00 in Brussels.
    const result = await viewPlan(h.head);
    if (!result.ok) throw new Error('Not shown');
    expect(result).toMatchObject({
      ok: true,
      household: 'Ash Lane',
      timeZone: 'Europe/Brussels',
      thisWeek: null,
      mayPublish: true,
    });
    const plan = result.nextWeek;
    expect(plan).toMatchObject({ status: 'draft', version: 1, unassigned: [] });
    expect(plan?.start.toString()).toBe(week1);
    expect(plan?.end.toString()).toBe(week2);
    expect(plan?.publishAt?.toString()).toBe('2026-10-11T12:00:00+02:00[Europe/Brussels]');
    expect(plan?.members.map((m) => m.name)).toEqual(['Robin', 'Alex']);
    const all = plan?.members.flatMap((m) => m.assignments) ?? [];
    expect(all.map((a) => [a.task.name, a.date.toString()]).sort()).toEqual([
      ['Vacuum', '2026-10-14'],
      ['Windows', '2026-10-13'],
    ]);
    for (const a of all) {
      expect(a.window.start.toString()).toBe('2026-10-12T00:00:00+02:00[Europe/Brussels]');
      expect(a.window.end.toString()).toBe('2026-10-19T00:00:00+02:00[Europe/Brussels]');
      expect(a.reason).toBe('lowest relative load');
    }
  });

  /** Adds a task at set times: from `from` on the day before its date until `to` on the day itself. */
  const bins = async (h: PlannedHousehold, start: string, from = '18:00', to = '07:00') => {
    const added = await addTask(h.head, {
      ...{ name: 'Bins', duration: 5, frequency: 'weekly', start, onMiss: 'lapse' },
      ...{ when: 'set', fromDay: -1, fromTime: from, toDay: 0, toTime: to },
    });
    if (!added.ok) throw new Error(added.error);
    return added.taskId;
  };
  /** This week's plan as `context`'s member sees it. */
  const thisWeek = async (context: HouseholdContext) => {
    const result = await viewPlan(context);
    if (!result.ok || !result.thisWeek) throw new Error('Not shown');
    return result.thisWeek;
  };
  const at = (h: PlannedHousehold, instant: string) => {
    h.clock.advance(h.clock.now().until(Temporal.Instant.from(instant)));
  };

  it('puts what any day will do first, then each at its day and time (ADR-0004 §4, ADR-0038 §1)', async () => {
    const h = await household();
    await h.share(h.alex, 0);
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await h.oneOff('Post the parcel', 10, '2026-10-12', { deadline: '2026-10-15' });
    await bins(h, '2026-10-13');
    await drafted(h.scheduler);
    const result = await viewPlan(h.head);
    if (!result.ok) throw new Error('Not shown');
    const [robin] = result.nextWeek?.members ?? [];
    expect(robin?.assignments.map((a) => [a.task.name, a.anyDay || a.date.toString()])).toEqual([
      ['Vacuum', true],
      ['Dishes', '2026-10-12'],
      ['Post the parcel', '2026-10-12'],
      // From Monday 18:00 until Tuesday 07:00.
      ['Bins', '2026-10-13'],
      ...['13', '14', '15', '16', '17', '18'].map((day) => ['Dishes', `2026-10-${day}`]),
    ]);
  });

  it('says what is for today, as the daily overview counts it (ADR-0014 §2)', async () => {
    const h = await household();
    await h.share(h.robin, 0);
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    // Any day will do, so it is never for today (ADR-0046).
    await h.task('Vacuum', 30, 'weekly', '2026-10-12');
    await bins(h, '2026-10-13');
    await drafted(h.scheduler);
    await publishPlan(h.scheduler, { week: week1 });
    const today = async () =>
      (await thisWeek(h.adult)).members
        .flatMap(({ assignments }) => assignments)
        .filter((a) => a.place.in === 'today')
        .map((a) => [a.task.name, a.date.toString()]);
    // Monday evening: the bins are out from 18:00 until Tuesday 07:00.
    at(h, '2026-10-12T17:00:00Z');
    expect(await today()).toEqual([
      ['Dishes', '2026-10-12'],
      ['Bins', '2026-10-13'],
    ]);
    at(h, '2026-10-13T06:00:00Z');
    expect(await today()).toEqual([
      ['Bins', '2026-10-13'],
      ['Dishes', '2026-10-13'],
    ]);
    at(h, '2026-10-14T06:00:00Z');
    expect(await today()).toEqual([['Dishes', '2026-10-14']]);
  });

  it('has as many for today and that can wait as the daily overview counts, every day (ADR-0046)', async () => {
    const h = await household();
    await h.share(h.robin, 0);
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    await h.task('Vacuum', 30, 'weekly', '2026-10-12');
    await h.oneOff('Post the parcel', 10, '2026-10-13', { deadline: '2026-10-15' });
    await h.oneOff('Fix the shelf', 10, '2026-10-13', { deadline: '2026-10-14', onMiss: 'lapse' });
    await bins(h, '2026-10-14');
    await drafted(h.scheduler);
    await publishPlan(h.scheduler, { week: week1 });
    const seen: unknown[] = [];
    for (let day = 12; day <= 18; day++) {
      at(h, `2026-10-${String(day)}T10:00:00Z`);
      const mine = (await thisWeek(h.adult)).members.flatMap(({ assignments }) => assignments);
      const today = mine
        .filter(({ place }) => place.in === 'today')
        .map(({ occurrence }) => occurrence);
      const lastDays = mine.flatMap(({ place }) =>
        place.in === 'can wait' ? [place.by.toString()] : [],
      );
      const told = await h.inIt((tx) => countToTell(tx, h.alex, h.clock.now()));
      expect(told?.today.toSorted()).toEqual(today.toSorted());
      expect(told?.later?.count).toBe(lastDays.length);
      expect(told?.later?.by.toString()).toBe(lastDays.toSorted()[0]);
      seen.push([today.length, lastDays.length]);
    }
    // The parcel and the shelf are for today on Tuesday, the bins from that evening until Wednesday.
    expect(seen).toEqual([
      [1, 3],
      [4, 1],
      [2, 3],
      [1, 2],
      [1, 2],
      [1, 2],
      [1, 2],
    ]);
  });

  it('says that the time of a task at set times is over, to whoever does it only (ADR-0006 §5)', async () => {
    const h = await household();
    await h.share(h.robin, 0);
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    await bins(h, '2026-10-13');
    await drafted(h.scheduler);
    await publishPlan(h.scheduler, { week: week1 });
    const over = async (context: HouseholdContext) => {
      const { members: people } = await thisWeek(context);
      return people
        .flatMap(({ assignments }) => assignments)
        .filter((a) => a.over)
        .map((a) => [a.task.name, a.completable]);
    };
    at(h, '2026-10-13T04:59:00Z');
    expect(await over(h.adult)).toEqual([]);
    // Tuesday 07:00 in Brussels. Monday's dishes can be done all week, and so can the bins be ticked.
    h.clock.advance({ minutes: 1 });
    expect(await over(h.adult)).toEqual([['Bins', true]]);
    // A miss is never told to anyone else.
    expect(await over(h.head)).toEqual([]);
    const [bin] = (await thisWeek(h.adult)).members
      .flatMap(({ assignments }) => assignments)
      .filter((a) => a.over);
    expect(await completeOccurrence(h.adult, { occurrence: bin?.occurrence })).toMatchObject({
      ok: true,
    });
    expect(await over(h.adult)).toEqual([]);
  });

  it('says that the days of what someone who left had to do are over (ADR-0038 §1)', async () => {
    const h = await household();
    await h.share(h.robin, 0);
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    await h.task('Vacuum', 30, 'weekly', '2026-10-12');
    await drafted(h.scheduler);
    await publishPlan(h.scheduler, { week: week1 });
    // Wednesday 14 October, 10:00 in Brussels. Robin is away, so nobody can do the rest.
    at(h, '2026-10-14T08:00:00Z');
    await h.absent(h.robin, '2026-10-12', '2026-10-18');
    await h.inIt(async (tx) => {
      const planning = await planningOf(tx, { lock: true });
      const now = h.clock.now();
      const { householdId } = h;
      await endMembership(tx, { householdId, planning, now }, h.alex, { showsName: true });
    });
    // As a head of a household of more than one.
    await h.inIt((tx) =>
      tx.insert(members).values({
        householdId: h.householdId,
        name: 'Kim',
        role: 'child',
        birthDate: '2016-03-01',
      }),
    );
    const { unassigned } = await thisWeek(h.head);
    expect(unassigned.map((u) => [u.task.name, u.anyDay || u.date.toString(), u.over])).toEqual([
      ['Vacuum', true, false],
      ['Dishes', '2026-10-12', true],
      ['Dishes', '2026-10-13', true],
      ...['14', '15', '16', '17', '18'].map((day) => ['Dishes', `2026-10-${day}`, false]),
    ]);
  });

  it('tells when the household’s next day begins, also as the clocks change', async () => {
    const h = await household();
    // Saturday 24 October 2026, 23:59 in Brussels, and a minute later: that Sunday has 25 hours.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-24T21:59:00Z')));
    const nextDay = async () => {
      const result = await viewPlan(h.adult);
      if (!result.ok) throw new Error('Not shown');
      return result.nextDay.toString();
    };
    expect(await nextDay()).toBe('2026-10-25T00:00:00+02:00[Europe/Brussels]');
    h.clock.advance({ minutes: 1 });
    expect(await nextDay()).toBe('2026-10-26T00:00:00+01:00[Europe/Brussels]');
  });

  it('tells heads who joined after a draft, until it is drafted again (ADR-0002 §1, clarification)', async () => {
    const h = await household();
    await chores(h);
    await drafted(h.scheduler);
    // Sam is added an hour after the draft was made, by Robin with two factors.
    h.clock.advance({ hours: 1 });
    const head = { ...h.head, member: { ...h.head.member, twoFactor: true } };
    const added = await addAdult(head, { name: 'Sam' });
    if (!added.ok) throw new Error('Not added');
    const shown = async (context = head) => {
      const result = await viewPlan(context);
      return result.ok ? result.nextWeek?.joinedSince : result.error;
    };
    expect(await shown()).toEqual([{ id: added.memberId, name: 'Sam' }]);
    // Only heads see drafts, and so who joined after one.
    expect(await shown(h.adult)).toBeUndefined();
    // Drafted again by Robin: it includes Sam now.
    await drafted(head);
    expect(await shown()).toEqual([]);
  });

  it('tells heads that days away changed after a draft, until it is drafted again (ADR-0005 §2)', async () => {
    const h = await household();
    await chores(h);
    await drafted(h.scheduler);
    const head = { ...h.head, member: { ...h.head.member, twoFactor: true } };
    const shown = async (context = head) => {
      const result = await viewPlan(context);
      return result.ok ? result.nextWeek?.awayChanged : result.error;
    };
    expect(await shown()).toBe(false);
    const days = { member: h.adult.member.id, firstDay: week1, lastDay: week1 };
    expect(await addAbsence(h.adult, days)).toMatchObject({ ok: true });
    expect(await shown()).toBe(true);
    // Only heads see drafts, and so what changed after one.
    expect(await shown(h.adult)).toBeUndefined();
    await drafted(head);
    expect(await shown()).toBe(false);
    // Once published, it can't be drafted again.
    expect(await addAbsence(h.adult, days)).toMatchObject({ ok: true });
    await publishPlan(h.scheduler, { week: week1 });
    expect(await shown()).toBe(false);
  });

  it('tells someone who joined after a published plan was drafted that theirs is the next (ADR-0005 §4)', async () => {
    const h = await household();
    await chores(h);
    await drafted(h.scheduler);
    // Sam is added an hour after the draft was made.
    h.clock.advance({ hours: 1 });
    const added = await addAdult(
      { ...h.head, member: { ...h.head.member, twoFactor: true } },
      { name: 'Sam' },
    );
    if (!added.ok) throw new Error('Not added');
    const sam = { ...h.head, member: { ...h.head.member, id: added.memberId } };
    const shown = async (context: typeof h.head) => {
      const result = await viewPlan(context);
      return result.ok ? result.nextWeek?.youJoinedSince : result.error;
    };
    // Not while it is a draft, which can still be made again with Sam in it.
    expect(await shown(sam)).toBe(false);
    await publishPlan(h.scheduler, { week: week1 });
    expect(await shown(sam)).toBe(true);
    expect(await shown(h.head)).toBe(false);
  });

  it('shows other members no draft, but the published plan (ADR-0006 §2, clarification)', async () => {
    const h = await household();
    await chores(h);
    await drafted(h.scheduler);
    expect(await viewPlan(h.adult)).toMatchObject({
      ok: true,
      thisWeek: null,
      nextWeek: null,
      mayPublish: false,
    });
    await publishPlan(h.scheduler, { week: week1 });
    const result = await viewPlan(h.adult);
    if (!result.ok) throw new Error('Not shown');
    expect(result.nextWeek).toMatchObject({ status: 'published', publishAt: null, unassigned: [] });
    // Their own points, and nobody else's: another's would tell how hard they find a task
    // (ADR-0003 §5).
    const [alex, robin] = result.nextWeek?.members ?? [];
    expect([alex?.name, robin?.name]).toEqual(['Alex', 'Robin']);
    expect(robin?.assignments.length).toBeGreaterThan(0);
    expect(alex?.assignments.length).toBeGreaterThan(0);
    for (const a of robin?.assignments ?? []) expect(a.cost).toBeNull();
    for (const a of alex?.assignments ?? []) expect(a.cost).toBeGreaterThan(0);
  });

  it('puts whoever looks at it first, then heads, adults and children, each by name', async () => {
    const h = await household();
    await chores(h);
    const { householdId } = h;
    const [kim] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values([
          { householdId, name: 'Kim', role: 'child', birthDate: '2015-05-01' },
          { householdId, name: 'Bo', role: 'child', birthDate: '2017-05-01' },
          { householdId, name: 'Sam', role: 'head' },
          { householdId, name: 'Noa', role: 'adult' },
        ])
        .returning({ id: members.id }),
    );
    if (!kim) throw new Error('No Kim');
    await drafted(h.scheduler, week1);
    await publishPlan(h.scheduler, { week: week1 });
    // Wednesday of the first week, with the next one published as well.
    h.clock.advance({ hours: 6 * 24 });
    await drafted(h.scheduler, week2);
    await publishPlan(h.scheduler, { week: week2 });
    const orders = async (member: HouseholdContext['member']) => {
      const result = await viewPlan({ ...h.head, member });
      if (!result.ok) throw new Error('Not shown');
      return [result.thisWeek, result.nextWeek].map((week) => week?.members.map((m) => m.name));
    };
    const twice = (names: string[]) => [names, names];
    expect(await orders(h.head.member)).toEqual(
      twice(['Robin', 'Sam', 'Alex', 'Noa', 'Bo', 'Kim']),
    );
    expect(await orders(h.adult.member)).toEqual(
      twice(['Alex', 'Robin', 'Sam', 'Noa', 'Bo', 'Kim']),
    );
    expect(await orders({ id: kim.id, role: 'child', hasAccount: true, twoFactor: false })).toEqual(
      twice(['Kim', 'Robin', 'Sam', 'Alex', 'Noa', 'Bo']),
    );
  });

  it('shows this week’s plan once it has begun, and what nobody could take to heads only', async () => {
    const h = await household();
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await h.share(h.alex, 0);
    await h.absent(h.robin, '2026-10-12', '2026-10-18');
    await drafted(h.scheduler);
    await publishPlan(h.scheduler, { week: week1 });
    h.clock.advance({ hours: 5 * 24 });
    const forHead = await viewPlan(h.head);
    expect(forHead).toMatchObject({ ok: true, nextWeek: null });
    if (!forHead.ok) throw new Error('Not shown');
    expect(forHead.thisWeek?.unassigned).toEqual([
      expect.objectContaining({ task: { name: 'Vacuum' }, cause: 'nobody eligible' }),
    ]);
    const forAdult = await viewPlan(h.adult);
    if (!forAdult.ok) throw new Error('Not shown');
    expect(forAdult.thisWeek).toMatchObject({ status: 'published', unassigned: [] });
  });

  it('tells a head whom they act for: members without an account (ADR-0006 §4)', async () => {
    const h = await household();
    const { householdId } = h;
    await h.inIt((tx) =>
      tx
        .insert(members)
        .values({ householdId, name: 'Kim', role: 'child', birthDate: '2015-05-01' }),
    );
    await chores(h);
    await drafted(h.scheduler);
    await publishPlan(h.scheduler, { week: week1 });
    const actedFor = async (context: typeof h.head) => {
      const result = await viewPlan(context);
      if (!result.ok) throw new Error('Not shown');
      return result.nextWeek?.members.filter((m) => m.actsFor).map((m) => m.name);
    };
    expect(await actedFor(h.head)).toEqual(['Kim']);
    expect(await actedFor(h.adult)).toEqual([]);
  });

  it('is refused to a profile without an account (ADR-0018 §4)', async () => {
    const h = await household();
    expect(
      await viewPlan({ ...h.adult, member: { ...h.adult.member, hasAccount: false } }),
    ).toEqual({ ok: false, error: 'not-allowed' });
  });

  it('shows nothing of another household’s plans (TEST-4)', async () => {
    const ash = await household();
    const birch = await household();
    await chores(ash);
    await drafted(ash.scheduler);
    await publishPlan(ash.scheduler, { week: week1 });
    expect(await viewPlan(birch.head)).toMatchObject({
      ok: true,
      thisWeek: null,
      nextWeek: null,
      mayPublish: true,
    });
  });
});
