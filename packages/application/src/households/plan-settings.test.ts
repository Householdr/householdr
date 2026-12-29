import { assignments, members, type Database, type JobQueue, type Jobs } from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq, sum } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { draftPlan } from '../plans/draft-plan';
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

const defaults = { draft: 48, publish: 12, rebalance: 'normal', version: 1 } as const;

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
    expect(await planSettings(head)).toEqual({ ok: true, settings: defaults });
    const wanted = { draft: 72, publish: 6, rebalance: 'fast', version: 1 };
    expect(await changePlanSettings(head, wanted)).toEqual({ ok: true });
    expect(await planSettings(head)).toEqual({ ok: true, settings: { ...wanted, version: 2 } });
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
    const input = { draft: 24, publish: 47, rebalance: 'at once', version: 1 };
    expect(await changePlanSettings(head, input)).toEqual({
      ok: false,
      error: 'invalid',
      fields: ['draft', 'publish', 'rebalance'],
    });
    expect(await planSettings(head)).toMatchObject({ settings: defaults });
  });

  it('leaves what isn’t sent as it is, as for someone alone (ADR-0036 §2, §3)', async () => {
    const { head } = await household();
    await changePlanSettings(head, { ...defaults, publish: 24, rebalance: 'slow' });
    expect(await changePlanSettings(head, { draft: 96, version: 2 })).toEqual({ ok: true });
    expect(await planSettings(head)).toEqual({
      ok: true,
      settings: { draft: 96, publish: 24, rebalance: 'slow', version: 3 },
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
    const [sam] = await inIt((tx) =>
      tx
        .insert(members)
        .values({ householdId, name: 'Sam', role: 'head' })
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
