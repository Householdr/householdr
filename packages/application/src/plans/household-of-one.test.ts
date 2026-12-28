import {
  ledgerEntries,
  members,
  taskConstraints,
  tasks,
  unavailabilities,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAdult } from '../households/add-adult';
import { leaveHousehold } from '../households/leave';
import { balancesOf } from '../ledger/balances';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { remindersOf } from '../notifications/reminders';
import { listTasks } from '../tasks/list-tasks';
import { settableFlags } from '../testing';
import { draftPlan } from './draft-plan';
import { publishPlan } from './publish-plan';
import { plannedHousehold } from './testing';

// Planning for a household of one (ADR-0036 §2, §4), on a real database with a clock the tests set
// (TEST-11). Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const [week1, week2] = ['2026-10-12', '2026-10-19'] as const;

/** Robin and Alex, with the flag as given, and what Robin alone needs of them. */
const household = async (on = true) => {
  const h = await plannedHousehold(db);
  const flags = settableFlags({ 'household-of-one': on });
  const [head, adult, scheduler] = [h.head, h.adult, h.scheduler].map((c) => ({ ...c, flags }));
  if (!head || !adult || !scheduler) throw new Error('Nobody');
  return {
    ...h,
    head: head as typeof h.head,
    adult: adult as typeof h.adult,
    scheduler,
    /** Moves the clock, which only goes forward, to `day` at 10:00 in Brussels. */
    on: (day: string) => {
      const at = Temporal.ZonedDateTime.from(`${day}T10:00[Europe/Brussels]`).toInstant();
      h.clock.advance(h.clock.now().until(at));
    },
    /** Whose each task is in the plan of `week`, by its date. */
    whose: async (week: string) =>
      (await h.plan(week))?.rows.map(({ task, date, member, cause }) => [
        task,
        date,
        member ?? cause,
      ]),
  };
};
type Household = Awaited<ReturnType<typeof household>>;

/** Alex was never there. */
const alone = async (on?: boolean) => {
  const h = await household(on);
  await h.inIt((tx) => tx.delete(members).where(eq(members.id, h.alex)));
  return h;
};

const neverFor = (h: Household, taskId: string, memberId: string) =>
  h.inIt((tx) =>
    tx
      .insert(taskConstraints)
      .values({ householdId: h.householdId, taskId, memberId, constraint: 'excluded' }),
  );

const drafted = async (h: Household, week: string) => {
  expect(await draftPlan(h.scheduler, { week })).toMatchObject({ ok: true, planned: true });
};
const published = async (h: Household, week: string) => {
  await drafted(h, week);
  expect(await publishPlan(h.scheduler, { week })).toEqual({ ok: true });
};

/** Adds the bins, which go out on Mondays at set times. */
const binsAtNight = async (h: Household) => {
  const bins = await h.task('Bins', 10, 'weekly', '2026-10-12');
  await h.inIt((tx) =>
    tx
      .update(tasks)
      .set({
        timing: 'fixed',
        windowFromDay: 0,
        windowFromTime: '18:00',
        windowToDay: 0,
        windowToTime: '22:00',
      })
      .where(eq(tasks.id, bins)),
  );
};

/** The bins, with Robin never here on Mondays. */
const binsOnMonday = async (h: Household) => {
  await binsAtNight(h);
  await h.usually(
    h.robin,
    {
      kind: 'days',
      days: [2, 3, 4, 5, 6, 7],
      from: Temporal.PlainTime.from('00:00'),
      to: Temporal.PlainTime.from('23:59'),
    },
    '2026-10-01',
  );
};

describe('what counts for the only member (ADR-0036 §2)', () => {
  it('gives them every task, whatever their share and who may do it', async () => {
    const h = await alone();
    const vacuum = await h.task('Vacuum', 30, 'weekly', '2026-10-12');
    const paint = await h.task('Paint', 60, 'weekly', '2026-10-12');
    await neverFor(h, vacuum, h.robin);
    await h.inIt((tx) => tx.update(tasks).set({ minimumAge: 16 }).where(eq(tasks.id, paint)));
    await h.share(h.robin, 0);
    await drafted(h, week1);
    expect(await h.whose(week1)).toEqual([
      ['Paint', '2026-10-12', 'Robin'],
      ['Vacuum', '2026-10-12', 'Robin'],
    ]);
  });

  it('gives them a task on a day their weekly pattern has them away', async () => {
    const h = await alone();
    await binsOnMonday(h);
    await drafted(h, week1);
    expect(await h.whose(week1)).toEqual([['Bins', '2026-10-12', 'Robin']]);
  });

  it('gives them a task in a time they said they can’t', async () => {
    const h = await alone();
    const [startsAt, endsAt] = [new Date('2026-10-12T04:00Z'), new Date('2026-10-12T22:00Z')];
    await h.inIt((tx) =>
      tx
        .insert(unavailabilities)
        .values({ householdId: h.householdId, memberId: h.robin, startsAt, endsAt }),
    );
    await binsAtNight(h);
    await drafted(h, week1);
    expect(await h.whose(week1)).toEqual([['Bins', '2026-10-12', 'Robin']]);
  });

  it('keeps all of that for a household of two', async () => {
    const h = await household();
    await neverFor(h, await h.task('Vacuum', 30, 'weekly', '2026-10-12'), h.robin);
    await binsOnMonday(h);
    await drafted(h, week1);
    expect(await h.whose(week1)).toEqual([
      ['Bins', '2026-10-12', 'Alex'],
      ['Vacuum', '2026-10-12', 'Alex'],
    ]);
  });

  it('changes nothing while the flag is off', async () => {
    const h = await alone(false);
    await neverFor(h, await h.task('Vacuum', 30, 'weekly', '2026-10-12'), h.robin);
    await drafted(h, week1);
    expect(await h.whose(week1)).toEqual([['Vacuum', '2026-10-12', 'nobody eligible']]);
  });

  it('counts again from the next draft once someone joins', async () => {
    const h = await alone();
    await neverFor(h, await h.task('Vacuum', 30, 'weekly', '2026-10-12'), h.robin);
    await drafted(h, week1);
    expect(await addAdult(h.head, { name: 'Sam' })).toMatchObject({ ok: true });
    await drafted(h, week2);
    expect(await h.whose(week1)).toEqual([['Vacuum', '2026-10-12', 'Robin']]);
    expect((await h.whose(week2))?.at(-1)).toEqual(['Vacuum', '2026-10-19', 'Sam']);
  });

  it('gives whoever is left what a leaver had, also what was never for them', async () => {
    const h = await household();
    await neverFor(h, await h.task('Vacuum', 30, 'weekly', '2026-10-12'), h.robin);
    await published(h, week1);
    await drafted(h, week2);
    expect(await h.whose(week1)).toEqual([['Vacuum', '2026-10-12', 'Alex']]);
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toMatchObject({ ok: true });
    expect(await h.whose(week1)).toEqual([['Vacuum', '2026-10-12', 'Robin']]);
    expect((await h.whose(week2))?.map(([, , member]) => member)).not.toContain('nobody eligible');
  });
});

describe('dates away the only member entered (ADR-0036 §2)', () => {
  it('make no plan for a week they cover, as the household’s own do', async () => {
    const h = await alone();
    await h.task('Vacuum', 30, 'weekly', '2026-10-12');
    await h.absent(h.robin, '2026-10-12', '2026-10-18');
    expect(await draftPlan(h.scheduler, { week: week1 })).toEqual({ ok: true, planned: false });
  });

  it('skip what falls in them, instead of leaving it to nobody', async () => {
    const h = await alone();
    await h.task('Dishes', 15, 'daily', '2026-10-12');
    await h.absent(h.robin, '2026-10-13', '2026-10-18');
    await drafted(h, week1);
    expect(await h.whose(week1)).toEqual([['Dishes', '2026-10-12', 'Robin']]);
    const away = (await h.occurrences()).filter(({ status }) => status === 'away');
    expect(away).toHaveLength(6);
  });

  it('pause the clock of a task counted from when it was last done', async () => {
    const due = async (on: boolean) => {
      const h = await alone(on);
      await h.sinceLastDone('Oven', 40, { count: 1, unit: 'weeks' }, '2026-10-12');
      await h.absent(h.robin, '2026-10-10', '2026-10-13');
      const list = await listTasks(h.head);
      return list.ok ? list.tasks[0]?.dueness : undefined;
    };
    const [paused, counted] = [await due(true), await due(false)];
    expect(paused).toMatchObject({ daysUntilDue: 6 });
    expect(counted).toMatchObject({ daysUntilDue: 4 });
  });

  it('keep the reminders of tasks with set times silent', async () => {
    const h = await alone();
    await binsOnMonday(h);
    await published(h, week1);
    await h.absent(h.robin, '2026-10-12', '2026-10-13');
    h.on('2026-10-12');
    const awayBy = async (on: boolean) => {
      const flags = settableFlags({ 'household-of-one': on });
      const now = h.clock.now();
      return (await h.inIt((tx) => remindersOf(tx, now, flags))).awayPeriods;
    };
    expect(await awayBy(true)).toHaveLength(1);
    expect(await awayBy(false)).toEqual([]);
  });

  it('stay their own in a household of two', async () => {
    const h = await household();
    await h.task('Vacuum', 30, 'weekly', '2026-10-12');
    await h.absent(h.robin, '2026-10-12', '2026-10-18');
    await drafted(h, week1);
    expect(await h.whose(week1)).toEqual([['Vacuum', '2026-10-12', 'Alex']]);
  });
});

describe('the ledger, which has no rule of its own for it (ADR-0036 §4)', () => {
  const changes = (h: Household, week: string) =>
    h.inIt(async (tx) => {
      const rows = await tx
        .select({ member: members.name, change: ledgerEntries.change })
        .from(ledgerEntries)
        .innerJoin(members, eq(members.id, ledgerEntries.memberId))
        .where(eq(ledgerEntries.week, week));
      return Object.fromEntries(rows.map(({ member, change }) => [member, change]));
    });

  it('changes nothing in a week alone, whether the tasks were done or not', async () => {
    const h = await alone();
    await h.correction(h.robin, -40);
    await h.task('Vacuum', 30, 'weekly', '2026-10-12');
    await published(h, week1);
    h.on('2026-10-14');
    await h.doEverything(week1);
    await published(h, week2);
    h.on('2026-10-26');
    await settlePlanWeek(h.scheduler, { week: week1 });
    await settlePlanWeek(h.scheduler, { week: week2 });
    expect(await changes(h, week1)).toEqual({ Robin: 0 });
    expect(await changes(h, week2)).toEqual({ Robin: 0 });
    // What there was before is kept, and counts again once someone joins.
    expect((await h.inIt((tx) => balancesOf(tx))).get(h.robin)).toBe(-40);
  });

  it('settles a week that had two by the shares and days of both, though one is left now', async () => {
    const settled = async (on: boolean) => {
      const h = await household(on);
      await h.task('Dishes', 20, 'daily', '2026-10-12');
      await h.share(h.robin, 50);
      await published(h, week1);
      await h.absent(h.robin, '2026-10-12', '2026-10-14');
      h.on('2026-10-16');
      await h.doEverything(week1);
      h.on('2026-10-19');
      await leaveHousehold(h.adult, { shownAs: 'name' });
      await settlePlanWeek(h.scheduler, { week: week1 });
      return changes(h, week1);
    };
    const off = await settled(false);
    expect(off.Robin).toBeGreaterThan(0);
    expect(await settled(true)).toEqual(off);
  });
});
