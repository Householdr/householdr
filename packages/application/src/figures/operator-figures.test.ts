import {
  assignments,
  completionCredits,
  completions,
  households,
  members,
  notifications,
  plans,
  suspensions,
  swaps,
  tasks,
  type Database,
  type JobQueue,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { makeGrownAdultsIn } from '../households/coming-of-age';
import { emptyProfile } from '../households/empty-profile';
import { suspendInHouseholds } from '../households/suspension';
import { draftPlan } from '../plans/draft-plan';
import { planningOf } from '../plans/planning';
import { publishPlan } from '../plans/publish-plan';
import { closeHouseholds, plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { shareColumns } from '../shares/member-share';
import { catalogueArea, followTemplate, settableClock, settableFlags } from '../testing';
import { helpImprove, leaveOutOfFigures } from './help-improve';
import { operatorFigures } from './operator-figures';

// The operator's figures over made-up households (ADR-0052 §3–§5), on a real database (TEST-11).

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

const first = '2026-10-12';
const second = '2026-10-19';
/** Noon on `day`, as the household's clock reads it. */
const until = (h: PlannedHousehold, day: string) => {
  h.clock.advance(h.clock.now().until(Temporal.Instant.from(`${day}T10:00:00Z`)));
};
const publish = async (h: PlannedHousehold, week: string) => {
  await draftPlan(h.scheduler, { week });
  expect(await publishPlan(h.scheduler, { week })).toEqual({ ok: true });
};

interface Made {
  country?: keyof typeof timeZones;
  started?: string;
  /** What happens in the second week, once both weeks are planned and the first was done. */
  then?: (h: PlannedHousehold) => Promise<unknown>;
  /** What happens before anything is planned. */
  before?: (h: PlannedHousehold) => Promise<unknown>;
}

/**
 * A household with vacuuming, which its copy calls otherwise, for 30 minutes a week, and a task and
 * an area of its own. Both did something in the first week, whose work is all done, and nothing in
 * the second.
 */
const timeZones = { BE: 'Europe/Brussels', NL: 'Europe/Amsterdam', FR: 'Europe/Paris' };
const make = async ({ country = 'BE', started = first, then, before }: Made = {}) => {
  const h = await plannedHousehold(db, { country, timeZone: timeZones[country], started });
  opened.push(h);
  const vacuum = await h.task('Hoover', 30, 'weekly', first, 'lapse');
  await followTemplate(h.head, vacuum, 'vacuum');
  const areaId = await catalogueArea(h.head, 'living-spaces');
  await h.inIt((tx) =>
    tx.update(tasks).set({ areaId, name: 'Grandpa’s hoover' }).where(eq(tasks.id, vacuum)),
  );
  await h.task('Secret chore', 60, 'weekly', first, 'lapse');
  await before?.(h);
  await publish(h, first);
  until(h, '2026-10-13');
  const rows = (await h.plan(first))?.rows ?? [];
  for (const [index, { occurrence }] of rows.entries()) {
    const actor = index % 2 === 0 ? h.head : h.adult;
    expect(await completeOccurrence(actor, { occurrence })).toMatchObject({ ok: true });
  }
  until(h, second);
  await publish(h, second);
  await then?.(h);
  return h;
};
/** That many of them, side by side. */
const makeAll = (count: number, made?: Made) =>
  Promise.all(Array.from({ length: count }, () => make(made)));

/** The figures of October 2026, made on `day`. */
const report = async ({ day = '2026-11-05', since = '2026-09-15' } = {}) =>
  operatorFigures(
    {
      db,
      clock: settableClock(Temporal.Instant.from(`${day}T10:00:00Z`)),
      flags: settableFlags({ 'operator-figures': true }),
      queue,
    },
    { since },
  );
const figures = async () => {
  const result = await report();
  if (!result.ok) throw new Error(result.error);
  return result.figures;
};
const madeJobs = async () =>
  (await queue.fetch('figures-made', { batchSize: 100 })).map(({ data }) => data);

describe('the figures of a month (ADR-0052 §3)', () => {
  it('are over the plan weeks that ended in it, and name only what is the catalogue’s', async () => {
    await makeAll(10);
    const result = await report();
    expect(result).toEqual({
      ok: true,
      month: Temporal.PlainYearMonth.from('2026-10'),
      figures: {
        active: 10,
        stayed: null,
        done: 50,
        byHand: 'under 10',
        countries: [
          { country: 'BE', active: 10, done: 50, minutesPerWeek: 90 },
          { country: null, active: null, done: null, minutesPerWeek: null },
        ],
        tasks: [
          { template: 'vacuum', households: 'over 90', minutes: 30, timesInFourWeeks: 4, done: 50 },
        ],
        areas: [{ area: 'living-spaces', minutesPerWeek: 30, done: 50 }],
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/Grandpa|Secret|Ash Lane|Robin|Alex/);
    // The worker logs the month, and nothing else.
    expect(await madeJobs()).toEqual([{ month: '2026-10' }]);
  });

  it('are none over nine households, and the same whether an eleventh is there', async () => {
    await makeAll(9);
    const nine = await figures();
    expect(nine).toMatchObject({ active: null, done: null, byHand: null, tasks: [], areas: [] });
    expect(nine.countries).toHaveLength(1);
    await makeAll(1);
    const ten = await figures();
    expect(ten).toMatchObject({ active: 10, done: 50 });
    await makeAll(1);
    expect(await figures()).toEqual(ten);
    await madeJobs();
  });

  it('name no country with fewer than 10 households', async () => {
    await makeAll(10);
    await makeAll(1, { country: 'NL' });
    expect((await figures()).countries).toMatchObject([
      { country: 'BE', active: 10 },
      { country: null, active: null, done: null, minutesPerWeek: null },
    ]);
  });

  it.each([
    // Eight weeks before 12 October, in which all of them did something.
    ['2026-08-17', 'over 90'],
    // Eight weeks before 19 October, in which nobody did.
    ['2026-08-24', 'under 10'],
  ])('tell how many are still there in the 8th week after %s', async (started, stayed) => {
    await makeAll(10, { started });
    expect((await figures()).stayed).toBe(stayed);
  });

  it('count work carried over once, and as not done in its week', async () => {
    await makeAll(10, {
      before: (h) => h.oneOff('Fix the shelf', 90, '2026-10-14'),
      then: async (h) => {
        // The shelf was done in the first week by the helper: undo that, and do it in the second.
        await h.inIt(async (tx) => {
          await tx.delete(completionCredits);
          await tx.delete(completions);
        });
      },
    });
    // 90 minutes in one of two weeks, besides 90 in each: 135 a week, not 180.
    expect((await figures()).countries[0]).toMatchObject({ minutesPerWeek: 135, active: null });
  });

  it('count what a head gave to someone, or was swapped', async () => {
    await makeAll(10, {
      then: (h) => h.inIt((tx) => tx.update(assignments).set({ reason: 'assigned by head' })),
    });
    expect((await figures()).byHand).toBe('over 90');
  });
});

describe('what children do (ADR-0052 §3)', () => {
  const asChild = (h: PlannedHousehold) =>
    h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2014-03-02' })
        .where(eq(members.id, h.alex)),
    );

  it('counts nowhere, neither given to them nor done by them', async () => {
    await makeAll(10, {
      then: async (h) => {
        await h.inIt((tx) => tx.update(assignments).set({ memberId: h.alex }));
        await asChild(h);
      },
    });
    expect(await figures()).toMatchObject({
      active: null,
      done: null,
      byHand: null,
      tasks: [{ template: 'vacuum', timesInFourWeeks: null, done: null }],
      areas: [],
    });
  });

  it('counts nowhere when an adult did it with them', async () => {
    await makeAll(10, {
      then: async (h) => {
        await h.inIt(async (tx) => {
          await tx.update(assignments).set({ memberId: h.robin });
          const done = await tx.select({ id: completions.id }).from(completions);
          await tx.delete(completionCredits);
          for (const { id } of done) {
            for (const memberId of [h.robin, h.alex]) {
              const { householdId } = h;
              await tx
                .insert(completionCredits)
                .values({ householdId, completionId: id, memberId, points: 1 });
            }
          }
        });
        await asChild(h);
      },
    });
    // Only the second week’s work is left, which nobody did.
    expect(await figures()).toMatchObject({
      active: null,
      done: 'under 10',
      areas: [{ minutesPerWeek: 15 }],
    });
  });

  it('counts nowhere once their profile is deleted, which leaves an adult’s record', async () => {
    await makeAll(10, {
      then: async (h) => {
        await h.inIt((tx) => tx.update(assignments).set({ memberId: h.alex }));
        await asChild(h);
        await h.inIt(async (tx) => {
          const leftAt = new Date(h.clock.now().epochMilliseconds);
          await tx.update(members).set({ leftAt, accountId: null }).where(eq(members.id, h.alex));
          const [row] = await tx.select(shareColumns).from(members).where(eq(members.id, h.alex));
          if (!row) throw new Error('No child');
          const planning = await planningOf(tx, { lock: true });
          const { householdId } = h;
          await emptyProfile(tx, { householdId, planning, now: h.clock.now() }, row);
        });
      },
    });
    expect(await figures()).toMatchObject({ active: null, done: null, areas: [] });
  });

  it.each(['offered', 'accepted'] as const)('counts nowhere in a swap they %s', async (did) => {
    await makeAll(10, {
      then: async (h) => {
        await h.inIt(async (tx) => {
          const at = new Date(h.clock.now().epochMilliseconds);
          await tx.update(assignments).set({ memberId: h.robin, reason: 'swapped' });
          const given = await tx.select({ id: assignments.id }).from(assignments);
          const [fromMember, toMember] = did === 'offered' ? [h.alex, h.robin] : [h.robin, h.alex];
          const { householdId } = h;
          await tx.insert(swaps).values(
            given.map(({ id }) => ({
              ...{ householdId, fromMember, toMember, give: id },
              ...{ status: 'accepted' as const, proposedAt: at, answeredAt: at },
            })),
          );
        });
        await asChild(h);
      },
    });
    expect(await figures()).toMatchObject({ done: null, byHand: null, areas: [] });
  });

  it('counts from the next full month after they turned 18', async () => {
    const [h] = await makeAll(10);
    if (!h) throw new Error('No household');
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2008-10-19' })
        .where(eq(members.id, h.alex)),
    );
    await makeGrownAdultsIn({ db, clock: h.clock }, h.householdId);
    expect((await h.inIt((tx) => tx.select().from(households)))[0]).toMatchObject({
      figuresFrom: '2026-11-01',
    });
    expect(await figures()).toMatchObject({ active: null, done: null });
  });
});

describe('the households that aren’t counted (ADR-0052 §3, §5)', () => {
  const without = async (leave: (h: PlannedHousehold) => Promise<unknown>) => {
    const [h] = await makeAll(10);
    if (!h) throw new Error('No household');
    expect((await figures()).active).toBe(10);
    await leave(h);
    expect(await figures()).toMatchObject({ active: null, done: null, tasks: [], areas: [] });
    return h;
  };

  it('are those a head switched off, also in the month they are switched on again', async () => {
    const h = await without((one) => helpImprove(one.head, { on: false }));
    await helpImprove(h.head, { on: true });
    expect((await figures()).active).toBeNull();
  });

  it('are those the operator left out', async () => {
    await without((h) =>
      leaveOutOfFigures(
        { db, clock: h.clock },
        { household: h.householdId, out: true },
        { preview: false },
      ),
    );
  });

  it('are closed ones', async () => {
    await without((h) => h.inIt((tx) => tx.update(households).set({ closedAt: new Date() })));
  });

  it('are those in setup', async () => {
    await without((h) => h.inIt((tx) => tx.update(households).set({ firstPlanWeek: null })));
  });

  it('are those paused', async () => {
    await without(async (h) => {
      const suspendedAt = new Date(h.clock.now().epochMilliseconds);
      const accounts = await h.inIt((tx) => tx.select({ id: members.accountId }).from(members));
      for (const { id } of accounts) {
        if (!id) continue;
        await db.transaction(async (tx) => {
          await tx
            .insert(suspensions)
            .values({ accountId: id, reason: 'taken-over', caseNumber: '1', suspendedAt });
          await suspendInHouseholds(tx, h.clock, id);
        });
      }
    });
  });
});

describe('when there is no report', () => {
  it('is before every household can switch it off (§7)', async () => {
    const clock = settableClock(Temporal.Instant.from('2026-11-05T10:00:00Z'));
    const context = { db, clock, queue, flags: settableFlags() };
    expect(await operatorFigures(context, { since: '2026-09-15' })).toEqual({
      ok: false,
      error: 'not-released',
    });
  });

  it('is without the day the privacy text takes effect, or about a month that began by then (§5)', async () => {
    for (const since of ['', 'September', '2026-02-30']) {
      expect(await report({ since })).toEqual({ ok: false, error: 'no-day' });
    }
    for (const since of ['2026-10-01', '2026-10-15', '2027-01-01']) {
      expect(await report({ since })).toEqual({ ok: false, error: 'too-early' });
    }
    expect(await report({ since: '2026-09-30' })).toMatchObject({ ok: true });
    // The month is the last finished one in UTC, whatever the day.
    expect(await report({ day: '2026-10-31' })).toEqual({ ok: false, error: 'too-early' });
    await madeJobs();
  });

  it('leaves out plan weeks that began before the privacy text took effect', async () => {
    await makeAll(10, {
      // Its first week, whose work was all done, becomes one from 28 September, without the
      // messages that name it by its days.
      then: (h) =>
        h.inIt(async (tx) => {
          await tx.delete(notifications);
          await tx
            .update(plans)
            .set({ weekStart: '2026-09-28', weekEnd: '2026-10-05' })
            .where(eq(plans.weekStart, first));
        }),
    });
    expect(await report()).toMatchObject({ figures: { done: 50 } });
    expect(await report({ since: '2026-09-30' })).toMatchObject({ figures: { done: 'under 10' } });
    await madeJobs();
  });

  it('is when a household can’t be read, without saying which, and nothing is logged', async () => {
    const [h] = await makeAll(1, { started: '2026-08-17' });
    await h?.inIt((tx) => tx.update(households).set({ timeZone: 'Nowhere/Land' }));
    expect(await report()).toEqual({ ok: false, error: 'failed', kind: 'RangeError' });
    expect(await madeJobs()).toEqual([]);
  });
});
