import {
  accounts,
  assignments,
  ledgerEntries,
  members,
  occurrences,
  plans,
  type Database,
  type JobQueue,
  type Jobs,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq, sum } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { completeAhead, viewAhead } from '../completions/complete-ahead';
import { undoCompletion } from '../completions/undo-completion';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { closeDueOccurrences } from '../plans/closing';
import { draftPlan } from '../plans/draft-plan';
import { moveAssignment } from '../plans/move-assignment';
import { queueDuePlanSteps } from '../plans/plan-schedule';
import { publishPlan } from '../plans/publish-plan';
import { closeHouseholds, plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { recordingLogger, settableClock } from '../testing';
import { householdActivity } from './activity';
import { changePlanSettings, planSettings } from './plan-settings';
import { changeHouseholdSettings, householdSettings } from './settings';

// When a household's plans are drafted and published (ADR-0006 §2) and how fast balances even out
// (ADR-0002 §3), as a head sets them, and what they do to the plans, on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
let queue: JobQueue;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
  queue = await startTestQueue(db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await close();
});

const opened: PlannedHousehold[] = [];
afterEach(() => closeHouseholds(opened));
const household = async (options: Parameters<typeof plannedHousehold>[1] = {}) => {
  const h = await plannedHousehold(db, options);
  opened.push(h);
  return h;
};

const draftTime = '2026-10-09T22:00:00Z';
const defaults = {
  weekStart: 1,
  draft: 48,
  publish: 12,
  rebalance: 'normal',
  version: 1,
} as const;

/** What the scheduler does for `h` at `at`: the steps of its weeks that are due. */
const due = async (h: PlannedHousehold, at: string) => {
  const clock = settableClock(Temporal.Instant.from(at));
  await queueDuePlanSteps({ db, clock, queue, logger: recordingLogger() });
  const waiting = async (name: 'plan-draft' | 'plan-publish') =>
    (await queue.fetch<Jobs[typeof name]>(name, { batchSize: 100 }))
      .filter((job) => job.data.household === h.householdId)
      .map((job) => [name, job.data.week]);
  return [...(await waiting('plan-draft')), ...(await waiting('plan-publish'))];
};

describe('planSettings and changePlanSettings (ADR-0006 §2, ADR-0002 §3)', () => {
  it('shows a head the defaults, and saves what they choose', async () => {
    const { head } = await household();
    expect(await planSettings(head)).toEqual({ ok: true, settings: defaults, oddWeek: null });
    const wanted = { weekStart: 1, draft: 72, publish: 6, rebalance: 'fast', version: 1 };
    expect(await changePlanSettings(head, wanted)).toEqual({ ok: true });
    expect(await planSettings(head)).toEqual({
      ok: true,
      settings: { ...wanted, version: 2 },
      oddWeek: null,
    });
    // And again, from there.
    expect(await changePlanSettings(head, { ...wanted, draft: 48, version: 2 })).toEqual({
      ok: true,
    });
    expect(await planSettings(head)).toMatchObject({ settings: { draft: 48, version: 3 } });
  });

  it('is for heads with two factors only (ADR-0010 §3), and for their own household (SEC-2)', async () => {
    const { head, adult } = await household();
    const other = await household();
    const withoutTwoFactor = { ...head, member: { ...head.member, twoFactor: false } };
    for (const someone of [adult, withoutTwoFactor]) {
      expect(await planSettings(someone)).toEqual({ ok: false, error: 'not-allowed' });
      expect(await changePlanSettings(someone, { ...defaults, draft: 72 })).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
    await changePlanSettings(head, { ...defaults, draft: 72 });
    expect(await planSettings(other.head)).toMatchObject({ settings: defaults });
  });

  it('takes the choices only, and says which fields aren’t one', async () => {
    const { head } = await household();
    const input = { weekStart: 8, draft: 24, publish: 47, rebalance: 'at once', version: 1 };
    expect(await changePlanSettings(head, input)).toEqual({
      ok: false,
      error: 'invalid',
      fields: ['weekStart', 'draft', 'publish', 'rebalance'],
    });
    expect(await planSettings(head)).toMatchObject({ settings: defaults });
  });

  it('leaves what isn’t sent as it is, as for someone alone (ADR-0036 §2, §3)', async () => {
    const { head } = await household();
    await changePlanSettings(head, { ...defaults, publish: 24, rebalance: 'slow' });
    expect(await changePlanSettings(head, { draft: 96, version: 2 })).toEqual({ ok: true });
    expect(await planSettings(head)).toMatchObject({
      settings: { weekStart: 1, draft: 96, publish: 24, rebalance: 'slow', version: 3 },
    });
  });

  it('works while the household is in setup (ADR-0007 §2)', async () => {
    const { head } = await household({ started: null });
    expect(await changePlanSettings(head, { ...defaults, draft: 96 })).toEqual({ ok: true });
  });

  it('logs what changed, never to what, and nothing for an unchanged save (ADR-0018 §5)', async () => {
    const { head, adult } = await household();
    const entries = async () => {
      const activity = await householdActivity(adult);
      if (!activity.ok) throw new Error('No activity');
      return activity.entries.map(({ actor, action, subject }) => [actor, action, subject]);
    };
    await changePlanSettings(head, defaults);
    expect(await entries()).toEqual([]);
    expect(await planSettings(head)).toMatchObject({ settings: { version: 1 } });
    // Both times are one entry.
    await changePlanSettings(head, { ...defaults, draft: 72, publish: 24 });
    expect(await entries()).toEqual([['Robin', 'household.planTimes', null]]);
    await changePlanSettings(head, {
      draft: 72,
      publish: 24,
      rebalance: 'slow',
      version: 2,
    });
    expect((await entries()).map(([, action]) => action).sort()).toEqual([
      'household.planTimes',
      'household.rebalance',
    ]);
  });

  it('saves nothing from an old version, and says who changed what (ADR-0019 §5)', async () => {
    const { head, inIt, householdId } = await household();
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Sam', email: 'sam-settings@example.org', culture: 'en-BE' })
      .returning({ id: accounts.id });
    const [sam] = await inIt((tx) =>
      tx
        .insert(members)
        .values({ householdId, name: 'Sam', role: 'head', accountId: account?.id })
        .returning({ id: members.id }),
    );
    if (!sam) throw new Error('No Sam');
    const other = { ...head, member: { ...head.member, id: sam.id } };
    await changePlanSettings(other, { ...defaults, publish: 6 });
    expect(await changePlanSettings(head, { ...defaults, draft: 96 })).toEqual({
      ok: false,
      error: 'conflict',
      current: { ...defaults, publish: 6, version: 2 },
      changedBy: 'Sam',
    });
    // The household's other settings are the same record, and name the same head.
    const general = await householdSettings(head);
    if (!general.ok) throw new Error('No settings');
    expect(
      await changeHouseholdSettings(head, { ...general.settings, name: 'Birch', version: 1 }),
    ).toMatchObject({ error: 'conflict', changedBy: 'Sam' });
  });
});

// The week of Monday 12 October 2026: by default drafted from Saturday 10 October 00:00 in Brussels,
// and published from Sunday 11 October 12:00.
describe('what the settings do to plans (ADR-0006 §2, ADR-0002 §3)', () => {
  it('drafts the next week earlier, on the local clock', async () => {
    const h = await household();
    await changePlanSettings(h.head, { ...defaults, draft: 96 });
    expect(await due(h, '2026-10-07T21:59:00Z')).toEqual([]);
    expect(await due(h, '2026-10-07T22:00:00Z')).toEqual([['plan-draft', '2026-10-12']]);
  });

  it('goes by the local clock in a week the clocks change', async () => {
    // The clocks go back on Sunday 25 October 2026: Thursday 00:00 is still summer time.
    const h = await household({ started: '2026-10-26' });
    await changePlanSettings(h.head, { ...defaults, draft: 96, publish: 24 });
    expect(await due(h, '2026-10-21T21:59:00Z')).toEqual([]);
    expect(await due(h, '2026-10-21T22:00:00Z')).toEqual([['plan-draft', '2026-10-26']]);
    await draftPlan(h.scheduler, { week: '2026-10-26' });
    expect(await due(h, '2026-10-24T21:59:00Z')).toEqual([]);
    expect(await due(h, '2026-10-24T22:00:00Z')).toEqual([['plan-publish', '2026-10-26']]);
  });

  it('publishes a draft that waits at the new time, or at once if that has passed', async () => {
    const h = await household();
    await draftPlan(h.scheduler, { week: '2026-10-12' });
    await changePlanSettings(h.head, { ...defaults, publish: 6 });
    expect(await due(h, '2026-10-11T10:00:00Z')).toEqual([]);
    // Sunday 11 October 13:00: a day before the week starts has passed already.
    await changePlanSettings(h.head, { ...defaults, publish: 24, version: 2 });
    expect(await due(h, '2026-10-11T11:00:00Z')).toEqual([['plan-publish', '2026-10-12']]);
  });

  it('leaves a draft and a published plan that exist as they are', async () => {
    const h = await household();
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    await draftPlan(h.scheduler, { week: '2026-10-12' });
    const drafted = await h.plan('2026-10-12');
    await changePlanSettings(h.head, { draft: 96, publish: 6, rebalance: 'fast', version: 1 });
    expect(await h.plan('2026-10-12')).toEqual(drafted);
    await publishPlan(h.scheduler, { week: '2026-10-12' });
    const published = await h.plan('2026-10-12');
    await changePlanSettings(h.head, { draft: 48, publish: 24, rebalance: 'slow', version: 2 });
    expect(await h.plan('2026-10-12')).toEqual(published);
    expect(await due(h, '2026-10-11T18:00:00Z')).toEqual([]);
  });

  it('evens out more in the next draft when it goes faster', async () => {
    const h = await household();
    for (const name of ['Dishes', 'Laundry', 'Sweep']) {
      await h.task(name, 20, 'daily', '2026-10-12');
    }
    await h.correction(h.alex, 300);
    /** What Alex, who is ahead, gets in a draft made now. */
    const drafted = async () => {
      await draftPlan(h.head, { week: '2026-10-12' });
      const [row] = await h.inIt((tx) =>
        tx
          .select({ cost: sum(assignments.cost).mapWith(Number) })
          .from(assignments)
          .where(eq(assignments.memberId, h.alex)),
      );
      return row?.cost ?? 0;
    };
    await changePlanSettings(h.head, { ...defaults, rebalance: 'slow' });
    const slow = await drafted();
    await changePlanSettings(h.head, { ...defaults, rebalance: 'fast', version: 2 });
    expect(await drafted()).toBeLessThan(slow);
  });
});

// It is Thursday 8 October 2026, in the week before the first plan's, of Monday 12 October.
describe('another day for weeks to start on (ADR-0006 §1, clarifications)', () => {
  /** Changes the day, from the settings as they are. */
  const startOn = async (h: PlannedHousehold, weekStart: number) => {
    const now = await planSettings(h.head);
    if (!now.ok) throw new Error('No settings');
    return changePlanSettings(h.head, { ...now.settings, weekStart });
  };
  /** The odd week of `h`, as its first day, the day after its last and whether it is fixed. */
  const oddWeek = async (h: PlannedHousehold) => {
    const now = await planSettings(h.head);
    if (!now.ok) throw new Error('No settings');
    const { oddWeek: week } = now;
    return week && [week.start.toString(), week.end.toString(), week.fixed];
  };
  const plansOf = (h: PlannedHousehold) =>
    h.inIt((tx) =>
      tx
        .select({ from: plans.weekStart, to: plans.weekEnd, status: plans.status })
        .from(plans)
        .orderBy(plans.weekStart),
    );
  /** Drafts and publishes the week of `week` of `h`, as the scheduler does. */
  const plan = async (h: PlannedHousehold, week: string) => {
    await draftPlan(h.scheduler, { week });
    await publishPlan(h.scheduler, { week });
  };
  const at = (h: PlannedHousehold, iso: string) => {
    const now = h.clock.now();
    h.clock.advance(now.until(Temporal.Instant.from(iso)));
  };

  it('is simply the day while the household is in setup', async () => {
    const h = await household({ started: null });
    expect(await startOn(h, 4)).toEqual({ ok: true });
    expect(await planSettings(h.head)).toMatchObject({ settings: { weekStart: 4 }, oddWeek: null });
  });

  it('makes the first week without a published plan the odd one, and logs it, never to what', async () => {
    const h = await household();
    expect(await startOn(h, 4)).toEqual({ ok: true });
    expect(await oddWeek(h)).toEqual(['2026-10-12', '2026-10-22', false]);
    expect(await householdActivity(h.adult)).toMatchObject({
      entries: [{ actor: 'Robin', action: 'household.weekStart', subject: null }],
    });
    // Its first day is as before, so its times are too.
    expect(await due(h, draftTime)).toEqual([['plan-draft', '2026-10-12']]);
  });

  it('replaces a change still to come, and going back takes it away', async () => {
    const h = await household();
    await startOn(h, 4);
    await startOn(h, 5);
    expect(await oddWeek(h)).toEqual(['2026-10-12', '2026-10-16', false]);
    await startOn(h, 1);
    expect(await planSettings(h.head)).toMatchObject({ settings: { weekStart: 1 }, oddWeek: null });
    expect(await planSettings(h.head)).toMatchObject({ settings: { version: 4 } });
  });

  it('changes nothing about a pending change when only something else is saved', async () => {
    const h = await household();
    await startOn(h, 4);
    expect(await changePlanSettings(h.head, { draft: 72, version: 2 })).toEqual({ ok: true });
    expect(await oddWeek(h)).toEqual(['2026-10-12', '2026-10-22', false]);
  });

  it('drafts a waiting draft again over its new days, with what heads moved', async () => {
    const h = await household();
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    await draftPlan(h.scheduler, { week: '2026-10-12' });
    const before = await h.inIt((tx) =>
      tx
        .select({ id: assignments.id, version: assignments.version, member: assignments.memberId })
        .from(assignments),
    );
    expect(before).toHaveLength(7);
    const moved = before.find(({ member }) => member === h.robin);
    if (!moved) throw new Error('Robin has nothing');
    const result = await moveAssignment(h.head, {
      assignment: moved.id,
      version: moved.version,
      member: h.alex,
    });
    expect(result).toMatchObject({ ok: true });
    const [seen] = await h.inIt((tx) => tx.select({ version: plans.version }).from(plans));

    await startOn(h, 4);
    expect(await plansOf(h)).toEqual([{ from: '2026-10-12', to: '2026-10-22', status: 'draft' }]);
    const after = await h.inIt((tx) =>
      tx.select({ reason: assignments.reason, member: assignments.memberId }).from(assignments),
    );
    expect(after).toHaveLength(10);
    expect(after.filter(({ reason }) => reason === 'assigned by head')).toEqual([
      { reason: 'assigned by head', member: h.alex },
    ]);
    // Who had the old draft open checks the new one first (ADR-0019 §5).
    expect(await publishPlan(h.head, { week: '2026-10-12', version: seen?.version })).toEqual({
      ok: false,
      error: 'conflict',
    });

    await startOn(h, 5);
    expect(await plansOf(h)).toEqual([{ from: '2026-10-12', to: '2026-10-16', status: 'draft' }]);
    expect(await h.inIt((tx) => tx.select({ id: occurrences.id }).from(occurrences))).toHaveLength(
      4,
    );
  });

  it('leaves with nobody what a head took away from everyone in the draft (§2)', async () => {
    const h = await household();
    await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await draftPlan(h.scheduler, { week: '2026-10-12' });
    const vacuuming = async () =>
      (await h.plan('2026-10-12'))?.rows.map(({ date, member, cause }) => ({
        date,
        member,
        cause,
      }));
    const [row] = await h.inIt((tx) =>
      tx.select({ assignment: assignments.id, version: assignments.version }).from(assignments),
    );
    expect(await moveAssignment(h.head, { ...row, member: null })).toEqual({ ok: true });
    const left = { date: '2026-10-14', member: null, cause: 'unassigned by head' };
    expect(await vacuuming()).toEqual([left]);
    await startOn(h, 4);
    // The odd week has the next one too, which someone gets.
    const [first, second] = (await vacuuming()) ?? [];
    expect(first).toEqual(left);
    expect(second).toMatchObject({ date: '2026-10-21', cause: null });
    await startOn(h, 5);
    expect(await vacuuming()).toEqual([left]);
  });

  it('leaves a published week as it is: the odd one comes after it', async () => {
    const h = await household();
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    await plan(h, '2026-10-12');
    const published = await h.plan('2026-10-12');
    await startOn(h, 3);
    expect(await h.plan('2026-10-12')).toEqual(published);
    expect(await oddWeek(h)).toEqual(['2026-10-19', '2026-10-28', false]);
  });

  it('never touches a week that has begun, also without a published plan', async () => {
    const h = await household({ startedNow: true });
    at(h, '2026-10-13T08:00:00Z');
    await draftPlan(h.head, { week: '2026-10-12' });
    await startOn(h, 4);
    expect(await plansOf(h)).toEqual([{ from: '2026-10-12', to: '2026-10-19', status: 'draft' }]);
    expect(await oddWeek(h)).toEqual(['2026-10-19', '2026-10-29', false]);
  });

  it('fixes the day once the odd week is published, until it is over', async () => {
    const h = await household();
    await startOn(h, 4);
    await plan(h, '2026-10-12');
    expect(await oddWeek(h)).toEqual(['2026-10-12', '2026-10-22', true]);
    const refused = { ok: false, error: 'invalid', fields: ['weekStart'] };
    expect(await startOn(h, 1)).toEqual(refused);
    // Everything else can still change.
    expect(await changePlanSettings(h.head, { draft: 72, version: 2 })).toEqual({ ok: true });
    // Wednesday 21 October, 23:59 in Brussels, its last day.
    at(h, '2026-10-21T21:59:00Z');
    expect(await startOn(h, 1)).toEqual(refused);
    expect(await planSettings(h.head)).toMatchObject({ settings: { weekStart: 4, version: 3 } });
    h.clock.advance({ minutes: 1 });
    // Over, but not settled yet, which the scheduler does within a minute.
    expect(await startOn(h, 1)).toEqual(refused);
    await settlePlanWeek(h.scheduler, { week: '2026-10-12' });
    expect(await planSettings(h.head)).toMatchObject({ oddWeek: null });
    expect(await startOn(h, 1)).toEqual({ ok: true });
    expect(await oddWeek(h)).toEqual(['2026-10-29', '2026-11-02', false]);
  });

  it('fixes the day in an odd week that begins without a plan', async () => {
    const h = await household();
    await startOn(h, 4);
    at(h, '2026-10-12T08:00:00Z');
    expect(await oddWeek(h)).toEqual(['2026-10-12', '2026-10-22', true]);
  });

  it('plans and settles each day once through two changes, over a clock change (ADR-0040 §2)', async () => {
    const h = await household();
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    await startOn(h, 4);
    await plan(h, '2026-10-12');
    at(h, '2026-10-14T08:00:00Z');
    await h.doEverything('2026-10-12');
    at(h, '2026-10-20T08:00:00Z');
    await plan(h, '2026-10-22');
    at(h, '2026-10-21T22:00:00Z');
    expect(await settlePlanWeek(h.scheduler, { week: '2026-10-12' })).toEqual({
      ok: true,
      settled: true,
    });
    const ledger = await h.inIt((tx) =>
      tx.select({ week: ledgerEntries.week, change: ledgerEntries.change }).from(ledgerEntries),
    );
    expect(ledger.map(({ week }) => week)).toEqual(['2026-10-12', '2026-10-12']);
    expect(ledger.reduce((total, { change }) => total + change, 0)).toBeCloseTo(0);
    expect(Math.max(...ledger.map(({ change }) => change))).toBeGreaterThan(0);
    expect(await startOn(h, 1)).toEqual({ ok: true });

    at(h, '2026-10-27T08:00:00Z');
    await plan(h, '2026-10-29');
    await plan(h, '2026-11-02');
    expect(await plansOf(h)).toEqual([
      { from: '2026-10-12', to: '2026-10-22', status: 'published' },
      { from: '2026-10-22', to: '2026-10-29', status: 'published' },
      { from: '2026-10-29', to: '2026-11-02', status: 'published' },
      { from: '2026-11-02', to: '2026-11-09', status: 'published' },
    ]);
    // One wash-up a day, none twice and none left out.
    const days = await h.inIt((tx) =>
      tx.select({ date: occurrences.date }).from(occurrences).orderBy(occurrences.date),
    );
    expect(new Set(days.map(({ date }) => date)).size).toBe(28);
    expect(days).toHaveLength(28);
  });

  it('plans a monthly task that waited for a quiet week, also when its next date comes late in the odd week (ADR-0004 §4)', async () => {
    const h = await household({ started: '2026-11-02' });
    await h.task('Fridge', 30, 'monthly', '2026-11-08');
    const busy = ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23'];
    for (const week of busy) {
      await h.oneOff('Paint', 300, week);
      await plan(h, week);
    }
    at(h, '2026-11-24T08:00:00Z');
    // The next one, of Tuesday 8 December, is on the ninth day of the odd week.
    await startOn(h, 4);
    expect(await oddWeek(h)).toEqual(['2026-11-30', '2026-12-10', false]);
    const fridge = async (week: string) => {
      await plan(h, week);
      const rows = (await h.plan(week))?.rows ?? [];
      return rows.filter(({ task }) => task === 'Fridge').map(({ date }) => date);
    };
    expect(await fridge('2026-11-30')).toEqual(['2026-11-08']);
    at(h, '2026-12-01T08:00:00Z');
    await h.doEverything('2026-11-30');
    expect(await fridge('2026-12-10')).toEqual(['2026-12-08']);
  });

  describe('with a monthly task that waited for the odd week, and time away over it (ADR-0005 §5)', () => {
    /** Monthly from 8 November, in none of the full weeks up to that of 30 November, the odd one. */
    const waited = async (onMiss: string) => {
      const h = await household({ started: '2026-11-02' });
      await h.task('Fridge', 30, 'monthly', '2026-11-08', onMiss);
      for (const week of ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23']) {
        await h.oneOff('Paint', 300, week);
        await plan(h, week);
      }
      at(h, '2026-11-24T08:00:00Z');
      return h;
    };
    const planned = async (h: PlannedHousehold, week: string) =>
      (await h.plan(week))?.rows.filter(({ task }) => task === 'Fridge').map(({ date }) => date);
    const statuses = async (h: PlannedHousehold) =>
      (await h.occurrences())
        .filter(({ task }) => task === 'Fridge')
        .map(({ date, status }) => [date, status]);

    it.each([
      { odd: 'longer', day: 4, last: '2026-12-09', next: '2026-12-10' },
      { odd: 'shorter', day: 5, last: '2026-12-03', next: '2026-12-04' },
    ])(
      'plans it after a $odd odd week without a plan, or closes it as missed',
      async ({ day, last, next }) => {
        for (const onMiss of ['roll over', 'lapse']) {
          const h = await waited(onMiss);
          await startOn(h, day);
          await h.away('2026-11-30', last);
          expect(await oddWeek(h)).toEqual(['2026-11-30', next, false]);
          expect(await draftPlan(h.scheduler, { week: '2026-11-30' })).toEqual({
            ok: true,
            planned: false,
          });
          await h.oneOff('Paint', 300, next);
          await plan(h, next);
          const rolls = onMiss === 'roll over';
          expect(await planned(h, next)).toEqual(rolls ? ['2026-11-08'] : []);
          expect(await statuses(h)).toEqual([['2026-11-08', 'open']]);
          at(h, `${next}T08:00:00Z`);
          await closeDueOccurrences(h.scheduler);
          expect(await statuses(h)).toEqual([['2026-11-08', rolls ? 'open' : 'missed']]);
        }
      },
    );

    it('plans it on the days at home of a longer one, also when a later draft closed it before the change', async () => {
      const h = await waited('lapse');
      await h.away('2026-11-30', '2026-12-06');
      await h.oneOff('Paint', 300, '2026-12-07');
      await draftPlan(h.scheduler, { week: '2026-12-07' });
      expect(await planned(h, '2026-12-07')).toEqual([]);
      expect(await statuses(h)).toEqual([['2026-11-08', 'open']]);
      await startOn(h, 4);
      expect(await h.plan('2026-12-07')).toBeUndefined();
      await plan(h, '2026-11-30');
      expect(await planned(h, '2026-11-30')).toEqual(['2026-11-08']);
      at(h, '2026-12-07T08:00:00Z');
      await closeDueOccurrences(h.scheduler);
      expect(await statuses(h)).toEqual([['2026-11-08', 'open']]);
    });
  });

  describe('with a task done ahead (ADR-0002 §4, clarification)', () => {
    it.each([
      { day: 4, left: ['2026-10-28'] },
      { day: 5, left: [] },
    ])(
      'keeps it out of the odd week drafted again, and puts it back when undone, from day $day',
      async ({ day, left }) => {
        const h = await household();
        const vacuum = await h.task('Vacuum', 30, 'weekly', '2026-10-14');
        await plan(h, '2026-10-12');
        at(h, '2026-10-14T08:00:00Z');
        await h.doEverything('2026-10-12');
        const vacuuming = async () =>
          (await h.plan('2026-10-19'))?.rows.map(({ date }) => date).toSorted();
        const done = await completeAhead(h.adult, { task: vacuum, date: '2026-10-21' });
        if (!done.ok) throw new Error(`Not done: ${done.error}`);
        await draftPlan(h.scheduler, { week: '2026-10-19' });
        await startOn(h, day);
        expect(await vacuuming()).toEqual(left);
        h.clock.advance({ hours: 1 });
        expect(await undoCompletion(h.adult, { completion: done.completionId })).toEqual({
          ok: true,
        });
        expect(await vacuuming()).toEqual(['2026-10-21', ...left]);
        await publishPlan(h.scheduler, { week: '2026-10-19' });
        expect(await vacuuming()).toEqual(['2026-10-21', ...left]);
      },
    );

    it('offers the next time, not one done already whose weeks a shorter odd week makes longer', async () => {
      const h = await household({ started: '2026-11-02' });
      // Its next date is a Saturday, in the week the odd one, of four days, takes over in part.
      const fridge = await h.task('Fridge', 30, 'monthly', '2026-11-05');
      await plan(h, '2026-11-02');
      at(h, '2026-11-03T08:00:00Z');
      await h.doEverything('2026-11-02');
      for (const week of ['2026-11-09', '2026-11-16', '2026-11-23']) {
        await h.oneOff('Paint', 300, week);
        await plan(h, week);
      }
      at(h, '2026-11-24T08:00:00Z');
      await startOn(h, 5);
      expect(await oddWeek(h)).toEqual(['2026-11-30', '2026-12-04', false]);
      const seen = await viewAhead(h.adult);
      const offered = seen.ok ? seen.tasks.filter(({ id }) => id === fridge) : [];
      expect(offered.map(({ date }) => date.toString())).toEqual(['2026-12-05']);
      expect(await completeAhead(h.adult, { task: fridge, date: '2026-12-05' })).toMatchObject({
        ok: true,
      });
    });
  });

  it('counts days away and “since last done” over the odd week’s own days', async () => {
    const h = await household();
    await h.sinceLastDone('Bathroom', 30, { count: 12, unit: 'days' }, '2026-10-20');
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    // Alex is away on the days the odd week adds.
    await h.absent(h.alex, '2026-10-19', '2026-10-21');
    await draftPlan(h.scheduler, { week: '2026-10-12' });
    const names = async () => (await h.plan('2026-10-12'))?.rows.map(({ task }) => task);
    expect(await names()).not.toContain('Bathroom');
    await startOn(h, 4);
    const drafted = (await h.plan('2026-10-12'))?.rows ?? [];
    expect(drafted.map(({ task }) => task)).toContain('Bathroom');
    const added = drafted.filter(({ task, date }) => task === 'Dishes' && date >= '2026-10-19');
    expect(added.map(({ member }) => member)).toEqual(['Robin', 'Robin', 'Robin']);
  });
});
