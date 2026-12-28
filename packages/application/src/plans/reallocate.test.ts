import {
  assignments,
  comparisons,
  members,
  occurrences,
  tasks,
  unavailabilities,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { householdBurdens } from '../burdens/household-burdens';
import { completeAhead } from '../completions/complete-ahead';
import { completeOccurrence } from '../completions/complete-occurrence';
import { leaveHousehold } from '../households/leave';
import { writeRules, type TaskRules } from '../tasks/task-rules';
import { endUnavailable, reportUnavailable } from '../availability/unavailability';
import { draftPlan } from './draft-plan';
import { publishPlan } from './publish-plan';
import { plannedHousehold, type PlannedHousehold } from './testing';

// Re-allocating what a member can no longer do once they say they can't today (ADR-0005 §3, with
// its clarification; ADR-0006 §3), on a real database (TEST-11) with a clock the tests set
// (TEST-2). The domain tests the allocator itself; these test which occurrences it is given, from
// what, and what is stored.

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// The household's clock reads Thursday 8 October 2026, 10:00 in Brussels; weeks start on Mondays,
// and this one is the household's first.
const week = '2026-10-05';

/**
 * A household whose plan for this week is published, with the dishes every day from today and
 * the windows once, all Alex's: every task on a simple frequency may be done any time this week.
 * `before` is what a head sets before it is drafted.
 */
async function published(
  before: (h: PlannedHousehold, tasks: { dishes: string; windows: string }) => Promise<void> = () =>
    Promise.resolve(),
) {
  const h = await plannedHousehold(db, { started: week, startedNow: true });
  const dishes = await h.task('Dishes', 20, 'daily', '2026-10-08');
  const windows = await h.task('Windows', 15, 'weekly', '2026-10-08');
  await before(h, { dishes, windows });
  const drafted = await draftPlan(h.head, { week });
  if (!drafted.ok || !drafted.planned) throw new Error('Not drafted');
  await everything(h, h.alex);
  const plan = await h.plan(week);
  if (!plan) throw new Error('No plan');
  expect(await publishPlan(h.head, { week, version: plan.version })).toEqual({ ok: true });
  h.clock.advance({ hours: 1 });
  return h;
}

/** Gives every occurrence in the household's plans to `memberId`, at its minutes. */
const everything = (h: PlannedHousehold, memberId: string) =>
  h.inIt((tx) => tx.update(assignments).set({ memberId, reason: 'lowest relative load' }));

/** Who has each occurrence of this week's plan, and why: `task date: member (reason)`. */
const whoHas = async (h: PlannedHousehold) => {
  const plan = await h.plan(week);
  return (plan?.rows ?? []).map(
    (row) => `${row.task} ${row.date}: ${row.member ?? '-'} (${row.reason ?? row.cause ?? ''})`,
  );
};

/** Sets the window of `task`'s occurrence on `date` in this week's plan, as a fixed one would have. */
const window = (h: PlannedHousehold, task: string, date: string, start: string, end: string) =>
  h.inIt(async (tx) => {
    const plan = await h.plan(week);
    const row = plan?.rows.find((r) => r.task === task && r.date === date);
    if (!row) throw new Error(`No ${task} on ${date}`);
    const set = { windowStart: new Date(start), windowEnd: new Date(end) };
    await tx.update(occurrences).set(set).where(eq(occurrences.id, row.occurrence));
    await tx.update(assignments).set(set).where(eq(assignments.occurrenceId, row.occurrence));
  });

/** Adds Sam, an adult who joined before the plan was drafted, and returns their id. */
const withSam = async (h: PlannedHousehold) => {
  const [sam] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({
        householdId: h.householdId,
        name: 'Sam',
        role: 'adult',
        joinedAt: new Date('2026-10-01T00:00:00Z'),
      })
      .returning({ id: members.id }),
  );
  if (!sam) throw new Error('No Sam');
  return sam.id;
};

/** The points each member has in this week's plan, by name. */
const loads = async (h: PlannedHousehold) => {
  const points = new Map<string, number>();
  for (const row of (await h.plan(week))?.rows ?? []) {
    if (row.member) points.set(row.member, (points.get(row.member) ?? 0) + (row.cost ?? 0));
  }
  return Object.fromEntries(points);
};

const cant = (h: PlannedHousehold, lastDay: string) =>
  reportUnavailable(h.adult, { member: h.alex, lastDay });

describe('re-allocation when a member can’t (ADR-0005 §3)', () => {
  it('moves what they can no longer do this week to someone available, with its reason', async () => {
    const h = await published();
    expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
    const moved = 'Robin (re-allocated: member unavailable)';
    expect(await whoHas(h)).toEqual([
      `Dishes 2026-10-08: ${moved}`,
      `Windows 2026-10-08: ${moved}`,
      `Dishes 2026-10-09: ${moved}`,
      `Dishes 2026-10-10: ${moved}`,
      `Dishes 2026-10-11: ${moved}`,
    ]);
    // At the cost for whoever has it now, with a new version for anyone editing it (ADR-0019 §5).
    const plan = await h.plan(week);
    expect(plan?.rows.map((row) => [row.cost, row.version])).toEqual(
      [20, 15, 20, 20, 20].map((cost) => [cost, 2]),
    );
  });

  it('charges whoever takes it over their own learned burden (ADR-0003 §1–§4)', async () => {
    const h = await published();
    const tasks = await h.inIt((tx) => tx.query.tasks.findMany());
    const windows = tasks.find((t) => t.name === 'Windows')?.id;
    const dishes = tasks.find((t) => t.name === 'Dishes')?.id;
    if (!windows || !dishes) throw new Error('No tasks');
    // Robin finds the windows harder than the dishes, every time they are asked.
    await h.inIt((tx) =>
      tx.insert(comparisons).values(
        Array.from({ length: 5 }, () => ({
          householdId: h.householdId,
          memberId: h.robin,
          harderTaskId: windows,
          easierTaskId: dishes,
          answeredAt: new Date('2026-10-08T08:00:00Z'),
        })),
      ),
    );
    expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
    const burdenOf = await h.inIt((tx) =>
      householdBurdens(tx, Temporal.PlainDate.from('2026-10-08')),
    );
    expect(burdenOf(windows, h.robin)).toBeGreaterThan(1);
    const plan = await h.plan(week);
    for (const row of plan?.rows ?? []) {
      const task = row.task === 'Windows' ? windows : dishes;
      const minutes = row.task === 'Windows' ? 15 : 20;
      expect(row.cost).toBeCloseTo(minutes * burdenOf(task, h.robin));
    }
  });

  it('leaves what they can still do later in the week with them', async () => {
    const h = await published();
    // Tonight's windows and today's dishes can't wait; the other days' dishes can (ADR-0038 §2).
    await window(h, 'Windows', '2026-10-08', '2026-10-08T16:00:00Z', '2026-10-08T20:00:00Z');
    expect(await cant(h, '2026-10-08')).toEqual({ ok: true });
    expect(await whoHas(h)).toEqual([
      'Dishes 2026-10-08: Robin (re-allocated: member unavailable)',
      'Windows 2026-10-08: Robin (re-allocated: member unavailable)',
      'Dishes 2026-10-09: Alex (lowest relative load)',
      'Dishes 2026-10-10: Alex (lowest relative load)',
      'Dishes 2026-10-11: Alex (lowest relative load)',
    ]);
  });

  it('gives each only to someone available during what is left of its window', async () => {
    const h = await published();
    // The windows are for today, until 22:00; Robin couldn't from 10:30, half an hour ago.
    await window(h, 'Windows', '2026-10-08', '2026-10-08T06:00:00Z', '2026-10-08T20:00:00Z');
    await h.inIt((tx) =>
      tx.insert(unavailabilities).values({
        householdId: h.householdId,
        memberId: h.robin,
        startsAt: new Date('2026-10-08T08:30:00Z'),
        endsAt: new Date('2026-10-08T22:00:00Z'),
      }),
    );
    expect(await cant(h, '2026-10-08')).toEqual({ ok: true });
    expect(await whoHas(h)).toContain('Windows 2026-10-08: Alex (lowest relative load)');
  });

  it('leaves what nobody else can do, done work and windows gone by with them', async () => {
    const h = await published();
    await h.absent(h.robin, '2026-10-08', '2026-10-11');
    // The windows were for this morning, and the dishes of today are done.
    await window(h, 'Windows', '2026-10-08', '2026-10-08T05:00:00Z', '2026-10-08T07:00:00Z');
    const [today] = (await h.plan(week))?.rows ?? [];
    expect(
      await completeOccurrence(h.adult, { occurrence: today?.occurrence, doers: [h.alex] }),
    ).toMatchObject({ ok: true });
    const before = await h.plan(week);
    expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
    expect(await h.plan(week)).toEqual(before);
  });

  it('gives nothing to someone who normally isn’t here then (ADR-0005 §2)', async () => {
    const h = await published();
    const time = (iso: string) => Temporal.PlainTime.from(iso);
    // Robin is here on Mondays only, and it is Thursday.
    await h.usually(
      h.robin,
      { kind: 'days', days: [1], from: time('00:00'), to: time('00:00') },
      '2026-10-01',
    );
    const before = await h.plan(week);
    expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
    expect(await h.plan(week)).toEqual(before);
  });

  it('moves nothing in a plan that isn’t published yet, or another week’s', async () => {
    const h = await plannedHousehold(db, { started: week, startedNow: true });
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    await draftPlan(h.head, { week });
    await everything(h, h.alex);
    const before = await h.plan(week);
    expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
    expect(await h.plan(week)).toEqual(before);
  });

  it('counts what everyone has in the plan already, by the allocator’s usual rule', async () => {
    const h = await published();
    await withSam(h);
    // Robin has the windows already; Sam, nothing.
    await h.inIt(async (tx) => {
      const plan = await h.plan(week);
      const windows = plan?.rows.find((row) => row.task === 'Windows');
      if (!windows) throw new Error('No windows');
      await tx
        .update(assignments)
        .set({ memberId: h.robin })
        .where(eq(assignments.occurrenceId, windows.occurrence));
    });
    expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
    // 95 points between Robin and Sam, as evenly as whole tasks go.
    expect(await loads(h)).toEqual({ Robin: 55, Sam: 40 });
  });

  it('gives more to a member who is behind, also after a correction (ADR-0002 §3)', async () => {
    const h = await published();
    await h.correction(await withSam(h), -200);
    expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
    // The plan catches up on a quarter of 200 points, so Sam starts 50 below Robin: Sam gets three
    // dishes of 20, up to 10 above, Robin the fourth, and Sam, 10 below again, the windows of 15.
    expect(await loads(h)).toEqual({ Robin: 20, Sam: 75 });
  });

  it('gives nothing to someone who joined after the plan was drafted (ADR-0002 §1)', async () => {
    const h = await published();
    await h.absent(h.robin, '2026-10-08', '2026-10-11');
    await h.inIt((tx) =>
      tx.insert(members).values({ householdId: h.householdId, name: 'Sam', role: 'adult' }),
    );
    const before = await h.plan(week);
    expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
    expect(await h.plan(week)).toEqual(before);
  });

  it('moves what a later end adds, and nothing back when it ends early', async () => {
    const h = await published();
    await window(h, 'Windows', '2026-10-08', '2026-10-09T06:00:00Z', '2026-10-09T10:00:00Z');
    expect(await cant(h, '2026-10-08')).toEqual({ ok: true });
    expect(await whoHas(h)).toContain('Windows 2026-10-08: Alex (lowest relative load)');
    expect(await cant(h, '2026-10-09')).toEqual({ ok: true });
    expect(await whoHas(h)).toContain(
      'Windows 2026-10-08: Robin (re-allocated: member unavailable)',
    );
    const moved = await h.plan(week);
    expect(await endUnavailable(h.adult, { member: h.alex })).toMatchObject({ ok: true });
    expect(await h.plan(week)).toEqual(moved);
  });

  it('moves a profile’s work when a head says they can’t (ADR-0018 §4)', async () => {
    const h = await published();
    const [noa] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values({
          householdId: h.householdId,
          name: 'Noa',
          role: 'adult',
          joinedAt: new Date('2026-10-01T00:00:00Z'),
        })
        .returning({ id: members.id }),
    );
    if (!noa) throw new Error('No Noa');
    await everything(h, noa.id);
    await h.absent(h.robin, '2026-10-08', '2026-10-11');
    expect(await reportUnavailable(h.head, { member: noa.id, lastDay: '2026-10-11' })).toEqual({
      ok: true,
    });
    const plan = await h.plan(week);
    expect(new Set(plan?.rows.map((row) => `${row.member ?? '-'} (${row.reason ?? ''})`))).toEqual(
      new Set(['Alex (re-allocated: member unavailable)']),
    );
  });
});

describe('who re-allocating gives a task to (ADR-0001 §3, §7, ADR-0005 §3–§4)', () => {
  /** Adds a member who joined before the plans: an adult, or a child born on `birthDate`. */
  const add = async (h: PlannedHousehold, name: string, birthDate: string | null = null) => {
    const [row] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values({
          householdId: h.householdId,
          name,
          role: birthDate ? 'child' : 'adult',
          birthDate,
          joinedAt: new Date('2026-10-01T00:00:00Z'),
        })
        .returning({ id: members.id }),
    );
    if (!row) throw new Error(`No ${name}`);
    return row.id;
  };
  const rules = (h: PlannedHousehold, task: string, set: TaskRules) =>
    h.inIt((tx) => writeRules(tx, h.householdId, task, set));
  /** Who has `task` in this week's plan, and why: once each, by name. */
  const have = async (h: PlannedHousehold, task: string) => {
    const rows = (await h.plan(week))?.rows.filter((row) => row.task === task) ?? [];
    expect(rows).not.toEqual([]);
    return [...new Set(rows.map((r) => `${r.member ?? '-'} (${r.reason ?? r.cause ?? ''})`))];
  };
  const moved = (name: string) => [`${name} (re-allocated: member unavailable)`];
  const stays = ['Alex (lowest relative load)'];
  const bound = (memberId: string) => ({ memberId, constraint: 'bound' as const });
  const excluded = (memberId: string) => ({ memberId, constraint: 'excluded' as const });

  it('leaves a task bound only to a member who can’t with them (ADR-0005 §3)', async () => {
    const h = await published((h, { dishes }) =>
      rules(h, dishes, { constraints: [bound(h.alex)] }),
    );
    expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
    expect(await have(h, 'Dishes')).toEqual(stays);
    expect(await have(h, 'Windows')).toEqual(moved('Robin'));
  });

  describe.each([
    {
      when: 'can’t for the rest of the week',
      stop: (h: PlannedHousehold) => cant(h, '2026-10-11'),
      nobody: stays,
    },
    {
      when: 'leaves',
      stop: (h: PlannedHousehold) => leaveHousehold(h.adult, { shownAs: 'former member' }),
      nobody: ['- (nobody eligible)'],
    },
  ])('when a member $when', ({ stop, nobody }) => {
    it('never gives it to someone excluded from it', async () => {
      const h = await published(async (h, { dishes }) => {
        await add(h, 'Sam');
        await rules(h, dishes, { constraints: [{ memberId: h.robin, constraint: 'excluded' }] });
      });
      expect(await stop(h)).toEqual({ ok: true });
      expect(await have(h, 'Dishes')).toEqual(moved('Sam'));
    });

    it('gives it to a child under its minimum age only when a head allows it', async () => {
      const withKim = (constraint?: 'allowed') =>
        published(async (h, { dishes, windows }) => {
          // Kim is 10, and the only one at home.
          const kim = await add(h, 'Kim', '2016-03-01');
          await h.absent(h.robin, '2026-10-08', '2026-10-11');
          const constraints = constraint ? [{ memberId: kim, constraint }] : [];
          await rules(h, dishes, { minimumAge: 12, constraints });
          await rules(h, windows, { minimumAge: 10, constraints: [] });
        });
      const tooYoung = await withKim();
      expect(await stop(tooYoung)).toEqual({ ok: true });
      expect(await have(tooYoung, 'Dishes')).toEqual(nobody);
      expect(await have(tooYoung, 'Windows')).toEqual(moved('Kim'));
      const allowed = await withKim('allowed');
      expect(await stop(allowed)).toEqual({ ok: true });
      expect(await have(allowed, 'Dishes')).toEqual(moved('Kim'));
    });

    it('gives a task bound to them and to another to that one', async () => {
      const h = await published(async (h, { windows }) => {
        const sam = await add(h, 'Sam');
        await rules(h, windows, { constraints: [bound(h.alex), bound(sam)] });
        // With so small a share, Sam wouldn't get the windows otherwise.
        await h.share(sam, 10);
      });
      expect(await stop(h)).toEqual({ ok: true });
      expect(await have(h, 'Windows')).toEqual(moved('Sam'));
    });

    it('leaves it when everyone else is excluded', async () => {
      const h = await published(async (h, { dishes }) => {
        const sam = await add(h, 'Sam');
        await h.share(sam, 10);
        await rules(h, dishes, { constraints: [excluded(h.robin), excluded(sam)] });
      });
      expect(await stop(h)).toEqual({ ok: true });
      expect(await have(h, 'Dishes')).toEqual(nobody);
      expect(await have(h, 'Windows')).toEqual(moved('Robin'));
    });

    it('counts a rule changed since the plan was drafted', async () => {
      const tasks = { dishes: '' };
      const h = await published(async (h, { dishes }) => {
        await add(h, 'Sam');
        tasks.dishes = dishes;
      });
      await rules(h, tasks.dishes, {
        constraints: [{ memberId: h.robin, constraint: 'excluded' }],
      });
      expect(await stop(h)).toEqual({ ok: true });
      expect(await have(h, 'Dishes')).toEqual(moved('Sam'));
    });

    it('gives two linked tasks to one person who can do both, or to nobody', async () => {
      for (const samToo of [true, false]) {
        const h = await published(async (h, { windows }) => {
          // Robin may do only the plants, and would get them if they went on their own.
          const plants = await h.task('Plants', 20, 'weekly', '2026-10-08');
          await rules(h, plants, { constraints: [], linkedTo: windows });
          const sam = await add(h, 'Sam');
          await h.share(sam, 10);
          const never = [excluded(h.robin), ...(samToo ? [] : [excluded(sam)])];
          await rules(h, windows, { constraints: never });
        });
        expect(await stop(h)).toEqual({ ok: true });
        expect(await have(h, 'Plants')).toEqual(samToo ? moved('Sam') : nobody);
        expect(await have(h, 'Windows')).toEqual(samToo ? moved('Sam') : nobody);
      }
    });

    it.each(['done', 'someone else’s'])(
      'pairs linked tasks as the whole plan does when one is %s',
      async (dishesAre) => {
        const members = { sam: '' };
        const h = await published(async (h, { dishes }) => {
          const cook = await h.task('Cook', 30, 'daily', '2026-10-08');
          await rules(h, cook, { constraints: [], linkedTo: dishes });
          // Only Sam may do the dishes, but isn't there on Thursday.
          await rules(h, dishes, { constraints: [{ memberId: h.robin, constraint: 'excluded' }] });
          members.sam = await add(h, 'Sam');
          await h.share(members.sam, 10);
          await h.absent(members.sam, '2026-10-08', '2026-10-08');
        });
        const fromFriday = ['2026-10-09', '2026-10-10', '2026-10-11'];
        for (const date of ['2026-10-08', ...fromFriday]) {
          for (const task of ['Cook', 'Dishes']) {
            await window(h, task, date, `${date}T14:00:00Z`, `${date}T20:00:00Z`);
          }
        }
        const rowOf = async (task: string, date: string) => {
          const row = (await h.plan(week))?.rows.find((r) => r.task === task && r.date === date);
          if (!row) throw new Error(`No ${task} on ${date}`);
          return row;
        };
        const { occurrence } = await rowOf('Dishes', '2026-10-08');
        if (dishesAre === 'done') {
          expect(await completeOccurrence(h.adult, { occurrence })).toMatchObject({ ok: true });
        } else {
          await h.inIt((tx) =>
            tx
              .update(assignments)
              .set({ memberId: members.sam })
              .where(eq(assignments.occurrenceId, occurrence)),
          );
        }
        expect(await stop(h)).toEqual({ ok: true });
        // Thursday's cooking goes on its own, not with Friday's; the others go with their dishes.
        expect((await rowOf('Cook', '2026-10-08')).member).toBe('Robin');
        for (const date of fromFriday) {
          expect((await rowOf('Cook', date)).member).toBe('Sam');
          expect((await rowOf('Dishes', date)).member).toBe('Sam');
        }
      },
    );
  });

  describe('one of two linked tasks, on its own (ADR-0001 §7, clarification)', () => {
    /**
     * The plants, linked to the windows, both Alex's; Robin would get either of them, as Sam has
     * so small a share.
     */
    const linked = async (before?: (h: PlannedHousehold, sam: string) => Promise<void>) => {
      const ids = { sam: '' };
      const h = await published(async (h, { windows }) => {
        const plants = await h.task('Plants', 20, 'weekly', '2026-10-08');
        await rules(h, plants, { constraints: [], linkedTo: windows });
        ids.sam = await add(h, 'Sam');
        await h.share(ids.sam, 10);
        await before?.(h, ids.sam);
      });
      return { h, sam: ids.sam };
    };
    const taskNamed = async (h: PlannedHousehold, name: string) => {
      const [row] = await h.inIt((tx) =>
        tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.name, name)),
      );
      if (!row) throw new Error(`No ${name}`);
      return row.id;
    };
    const occurrenceOf = async (h: PlannedHousehold, task: string) => {
      const row = (await h.plan(week))?.rows.find((r) => r.task === task);
      if (!row) throw new Error(`No ${task}`);
      return row.occurrence;
    };
    const give = async (h: PlannedHousehold, task: string, memberId: string) => {
      const occurrence = await occurrenceOf(h, task);
      await h.inIt((tx) =>
        tx.update(assignments).set({ memberId }).where(eq(assignments.occurrenceId, occurrence)),
      );
    };

    it.each([
      { theirs: 'Windows', moves: 'Plants' },
      { theirs: 'Plants', moves: 'Windows' },
    ])('goes to whoever has the $theirs', async ({ theirs, moves }) => {
      const { h, sam } = await linked();
      await give(h, theirs, sam);
      expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
      expect(await have(h, moves)).toEqual(moved('Sam'));
      expect(await have(h, theirs)).toEqual(stays.map((text) => text.replace('Alex', 'Sam')));
    });

    it('goes by the usual rule when they may not do it', async () => {
      const { h, sam } = await linked();
      await give(h, 'Windows', sam);
      const plants = await taskNamed(h, 'Plants');
      const windows = await taskNamed(h, 'Windows');
      await rules(h, plants, {
        constraints: [{ memberId: sam, constraint: 'excluded' }],
        linkedTo: windows,
      });
      expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
      expect(await have(h, 'Plants')).toEqual(moved('Robin'));
    });

    it('stays with the member it is bound to', async () => {
      const { h, sam } = await linked(async (h) => {
        const windows = await taskNamed(h, 'Windows');
        const constraints = [{ memberId: h.robin, constraint: 'bound' as const }];
        await rules(h, await taskNamed(h, 'Plants'), { constraints, linkedTo: windows });
      });
      await give(h, 'Windows', sam);
      await give(h, 'Plants', h.alex);
      expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
      expect(await have(h, 'Plants')).toEqual(moved('Robin'));
    });

    it.each([
      { first: 'sam', excluded: false, who: 'the first in the week of two others' },
      { first: 'robin', excluded: true, who: 'the next of them when the first may not do it' },
    ] as const)('goes to $who', async ({ first, excluded }) => {
      const { h, sam } = await linked(async (h) => {
        const herbs = await h.task('Herbs', 20, 'weekly', '2026-10-09');
        await rules(h, await taskNamed(h, 'Windows'), {
          constraints: excluded ? [{ memberId: h.robin, constraint: 'excluded' }] : [],
          linkedTo: herbs,
        });
      });
      await give(h, 'Plants', first === 'sam' ? sam : h.robin);
      await give(h, 'Herbs', first === 'sam' ? h.robin : sam);
      expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
      expect(await have(h, 'Windows')).toEqual(moved('Sam'));
    });

    it.each([
      { by: 'someone else alone', assignee: 'alex', doers: ['sam'], goesTo: 'Sam' },
      { by: 'its assignee and another', assignee: 'sam', doers: ['robin', 'sam'], goesTo: 'Sam' },
      { by: 'two others', assignee: 'alex', doers: ['sam', 'robin'], goesTo: 'Robin' },
    ] as const)('goes to $goesTo when the other was done by $by', async (given) => {
      const { h, sam } = await linked();
      const ids = { sam, robin: h.robin, alex: h.alex };
      await give(h, 'Windows', ids[given.assignee]);
      expect(
        await completeOccurrence(h.head, {
          occurrence: await occurrenceOf(h, 'Windows'),
          doers: given.doers.map((doer) => ids[doer]),
        }),
      ).toMatchObject({ ok: true });
      expect(await cant(h, '2026-10-11')).toEqual({ ok: true });
      expect(await have(h, 'Plants')).toEqual(moved(given.goesTo));
    });
  });

  describe('a link into next week, when a member leaves', () => {
    const nextWeek = '2026-10-12';
    /** Publishes next week's plan too, everything in it Alex's. */
    const publishNext = async (h: PlannedHousehold) => {
      const drafted = await draftPlan(h.head, { week: nextWeek });
      if (!drafted.ok || !drafted.planned) throw new Error('Not drafted');
      await everything(h, h.alex);
      const plan = await h.plan(nextWeek);
      expect(await publishPlan(h.head, { week: nextWeek, version: plan?.version })).toEqual({
        ok: true,
      });
    };
    /** Alex has the bins out this week and in the next, both published, and only Sam may put them out. */
    const bins = async (before: (h: PlannedHousehold, sam: string) => Promise<void>) => {
      const h = await published(async (h) => {
        const out = await h.task('Bins out', 5, 'weekly', '2026-10-08');
        const back = await h.task('Bins in', 5, 'weekly', '2026-10-12');
        await rules(h, out, {
          constraints: [{ memberId: h.robin, constraint: 'excluded' }],
          linkedTo: back,
        });
        const sam = await add(h, 'Sam');
        // With so small a share, Sam wouldn't get the bins back in otherwise.
        await h.share(sam, 1);
        await before(h, sam);
      });
      await publishNext(h);
      return h;
    };
    const leaves = async (h: PlannedHousehold) => {
      expect(await leaveHousehold(h.adult, { shownAs: 'former member' })).toEqual({ ok: true });
      const next = (await h.plan(nextWeek))?.rows.find((row) => row.task === 'Bins in');
      return `${next?.member ?? '-'} (${next?.reason ?? next?.cause ?? ''})`;
    };

    it('goes to whoever gets the first part', async () => {
      const h = await bins(() => Promise.resolve());
      expect(await leaves(h)).toBe('Sam (re-allocated: member unavailable)');
      expect(await have(h, 'Bins out')).toEqual(moved('Sam'));
    });

    it('doesn’t count for one part when the other is in another plan and stays', async () => {
      // The bins out go by the usual rule, so to Robin, with Sam's share.
      const ids = { sam: '' };
      const h = await published(async (h) => {
        const out = await h.task('Bins out', 5, 'weekly', '2026-10-08');
        const back = await h.task('Bins in', 5, 'weekly', '2026-10-12');
        await rules(h, out, { constraints: [], linkedTo: back });
        ids.sam = await add(h, 'Sam');
        await h.share(ids.sam, 1);
      });
      await publishNext(h);
      const rowIn = async (monday: string, task: string) =>
        (await h.plan(monday))?.rows.find((row) => row.task === task);
      const occurrence = (await rowIn(nextWeek, 'Bins in'))?.occurrence;
      if (!occurrence) throw new Error('No bins');
      await h.inIt((tx) =>
        tx
          .update(assignments)
          .set({ memberId: ids.sam })
          .where(eq(assignments.occurrenceId, occurrence)),
      );
      expect(await leaveHousehold(h.adult, { shownAs: 'former member' })).toEqual({ ok: true });
      expect((await rowIn(week, 'Bins out'))?.member).toBe('Robin');
    });

    it('is left when they are away for the second (ADR-0001 §7, clarification)', async () => {
      const h = await bins(async (h, sam) => {
        await h.absent(sam, '2026-10-12', '2026-10-18');
      });
      expect(await leaves(h)).toBe('- (linked member not eligible)');
    });

    it('isn’t made with a later occurrence when nobody can do the one it belongs with', async () => {
      const h = await published(async (h, { dishes }) => {
        const cook = await h.task('Cook', 30, 'daily', '2026-10-08');
        await rules(h, cook, { constraints: [], linkedTo: dishes });
        // Only Sam is there on Sunday, and only Robin next week.
        await h.absent(h.robin, '2026-10-11', '2026-10-11');
        await h.absent(await add(h, 'Sam'), '2026-10-12', '2026-10-18');
      });
      const sunday = '2026-10-11';
      await window(h, 'Dishes', sunday, `${sunday}T06:00:00Z`, `${sunday}T08:00:00Z`);
      await window(h, 'Cook', sunday, `${sunday}T14:00:00Z`, `${sunday}T20:00:00Z`);
      await publishNext(h);
      // Sunday 14:00: the morning for the dishes has gone by, and the cooking can still be done.
      h.clock.advance({ hours: 75 });
      expect(await leaveHousehold(h.adult, { shownAs: 'former member' })).toEqual({ ok: true });
      const on = async (monday: string, date: string) =>
        ((await h.plan(monday))?.rows ?? [])
          .filter((row) => row.date === date)
          .map((row) => `${row.task}: ${row.member ?? '-'}`)
          .toSorted();
      expect(await on(week, sunday)).toEqual(['Cook: Sam', 'Dishes: -']);
      expect(await on(nextWeek, nextWeek)).toEqual(['Cook: Robin', 'Dishes: Robin']);
    });

    it('isn’t made with a later occurrence by one that rolled over', async () => {
      const h = await published(async (h, { dishes }) => {
        // Sunday's fridge goes with Sunday's dishes, but nobody else may do both.
        const fridge = await h.task('Fridge', 30, 'biweekly', '2026-10-11');
        const sam = await add(h, 'Sam');
        const excluded = (memberId: string) => [{ memberId, constraint: 'excluded' as const }];
        await rules(h, fridge, { constraints: excluded(h.robin), linkedTo: dishes });
        await rules(h, dishes, { constraints: excluded(sam) });
      });
      await publishNext(h);
      expect(await leaveHousehold(h.adult, { shownAs: 'former member' })).toEqual({ ok: true });
      expect(await have(h, 'Fridge')).toEqual(['- (nobody eligible)']);
      // It is in next week's plan too, where Monday's dishes aren't its own.
      const next = (await h.plan(nextWeek))?.rows ?? [];
      expect(next.find((row) => row.task === 'Fridge')?.member).toBe('Sam');
      expect(next.find((row) => row.date === nextWeek)?.member).toBe('Robin');
    });

    it('goes on its own when the member had done the first part', async () => {
      const h = await bins(() => Promise.resolve());
      const out = (await h.plan(week))?.rows.find((row) => row.task === 'Bins out');
      expect(await completeOccurrence(h.adult, { occurrence: out?.occurrence })).toMatchObject({
        ok: true,
      });
      expect(await leaves(h)).toBe('Robin (re-allocated: member unavailable)');
    });
  });

  it('says why nobody has it once a member it is bound to leaves and the other is away', async () => {
    const h = await published(async (h, { dishes }) => {
      const sam = await add(h, 'Sam');
      await h.absent(sam, '2026-10-08', '2026-10-11');
      await rules(h, dishes, { constraints: [bound(h.alex), bound(sam)] });
    });
    expect(await leaveHousehold(h.adult, { shownAs: 'former member' })).toEqual({ ok: true });
    expect(await have(h, 'Dishes')).toEqual(['- (bound member not eligible)']);
  });
});

describe('re-allocating beside work done ahead (ADR-0002 §2, §4, clarifications)', () => {
  it('leaves it out of what its assignee has that week', async () => {
    const h = await plannedHousehold(db, { started: week, startedNow: true });
    const sam = await withSam(h);
    const vacuum = await h.task('Vacuum', 100, 'weekly', '2026-10-14');
    await h.task('Dishes', 20, 'weekly', '2026-10-15');
    await h.task('Windows', 30, 'weekly', '2026-10-16');
    const next = '2026-10-12';
    for (const each of [week, next]) {
      await draftPlan(h.scheduler, { week: each });
      await publishPlan(h.scheduler, { week: each });
    }
    const has = { Vacuum: h.robin, Dishes: h.alex, Windows: sam };
    await h.inIt(async (tx) => {
      for (const row of (await h.plan(next))?.rows ?? []) {
        const memberId = has[row.task as keyof typeof has];
        await tx
          .update(assignments)
          .set({ memberId })
          .where(eq(assignments.occurrenceId, row.occurrence));
      }
    });
    expect(await completeAhead(h.adult, { task: vacuum, date: '2026-10-14' })).toMatchObject({
      ok: true,
    });
    h.clock.advance({ hours: 5 * 24 });
    expect(await cant(h, '2026-10-18')).toMatchObject({ ok: true });
    // With the vacuuming done, Robin has nothing left that week, and Sam the windows.
    const dishes = (await h.plan(next))?.rows.find(({ task }) => task === 'Dishes');
    expect(dishes?.member).toBe('Robin');
  });
});
