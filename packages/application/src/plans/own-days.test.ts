import { assignments, members, tasks, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteAccount } from '../accounts/delete-account';
import { reportUnavailable } from '../availability/unavailability';
import { completeOccurrence } from '../completions/complete-occurrence';
import { deleteProfile } from '../households/delete-profile';
import { leaveHousehold } from '../households/leave';
import { removeMember } from '../households/remove-member';
import { startHousehold } from '../households/start-household';
import { addTask } from '../tasks/add-task';
import { writeRules } from '../tasks/task-rules';
import { settableFlags } from '../testing';
import { draftPlan } from './draft-plan';
import { publishPlan } from './publish-plan';
import { plannedHousehold, type PlannedHousehold } from './testing';

// Tasks that come several times a week belong to their days (ADR-0038): who gets them, what "I can't
// today" and leaving move, and what the household's time away skips, on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const week = '2026-10-12';
const flags = settableFlags({ 'tasks-own-days': true });
const at = (text: string) => Temporal.Instant.from(text);
const until = (h: PlannedHousehold, text: string) => {
  h.clock.advance(h.clock.now().until(at(text)));
};

/** Who has each time of `task` in this week's plan, by day of the month: `12 Robin`, or `12 -`. */
const whoHas = async (h: PlannedHousehold, task = 'Dinner', of = week) =>
  ((await h.plan(of))?.rows ?? [])
    .filter((row) => row.task === task)
    .map((row) => `${row.date.slice(-2)} ${row.member ?? '-'}`);
const days = ['12', '13', '14', '15', '16', '17', '18'];
/** Every day with `name`, but for those in `others`. */
const everyDay = (name: string, others: Record<string, string> = {}) =>
  days.map((day) => `${day} ${others[day] ?? name}`);

/** Dinner every day of the week from Monday 12 October, and the windows once. */
const household = async () => {
  const h = await plannedHousehold(db);
  const dinner = await h.task('Dinner', 30, 'daily', week, 'lapse');
  const windows = await h.task('Windows', 20, 'weekly', week);
  return { h, dinner, windows };
};

/**
 * That household, its week drafted (by the rule, unless `drafted` says otherwise) and published on
 * Thursday, with everything Alex's, on Wednesday 14 October at 10:00.
 */
const published = async (
  before: (h: PlannedHousehold) => Promise<unknown> = () => Promise.resolve(),
  drafted = flags,
) => {
  const made = await household();
  const { h } = made;
  await before(h);
  await draftPlan({ ...h.scheduler, flags: drafted }, { week });
  await publishPlan(h.scheduler, { week });
  await h.inIt((tx) =>
    tx
      .update(assignments)
      .set({ memberId: h.alex, unassignedCause: null, cost: 30, reason: 'lowest relative load' }),
  );
  until(h, '2026-10-14T08:00:00Z');
  return made;
};
const cant = (h: PlannedHousehold, lastDay: string, on = flags) =>
  reportUnavailable({ ...h.adult, flags: on }, { member: h.alex, lastDay });

describe('who gets a task that comes several times a week (ADR-0038 §2)', () => {
  it('is someone there on its day', async () => {
    const { h } = await household();
    await h.absent(h.robin, '2026-10-14', '2026-10-14');
    await h.absent(h.alex, '2026-10-16', '2026-10-17');
    await draftPlan({ ...h.scheduler, flags }, { week });
    const dinners = await whoHas(h);
    expect(dinners).toContain('14 Alex');
    expect(dinners).toEqual(expect.arrayContaining(['16 Robin', '17 Robin']));
  });

  it('is nobody when everyone is away, as the heads see', async () => {
    const { h } = await household();
    for (const member of [h.robin, h.alex]) await h.absent(member, '2026-10-14', '2026-10-14');
    await draftPlan({ ...h.scheduler, flags }, { week });
    const rows = (await h.plan(week))?.rows.filter((row) => row.member === null);
    expect(rows).toMatchObject([
      { task: 'Dinner', date: '2026-10-14', cause: 'nobody eligible', cost: null },
    ]);
  });

  it('is anyone there that week while the flag is off, as before', async () => {
    const { h } = await household();
    for (const member of [h.robin, h.alex]) await h.absent(member, '2026-10-14', '2026-10-14');
    await draftPlan(h.scheduler, { week });
    expect((await h.plan(week))?.rows.filter((row) => row.member === null)).toEqual([]);
  });

  it('is one person for all of the week when linked to a weekly one, there each day', async () => {
    const h = await plannedHousehold(db);
    const dinner = await h.task('Dinner', 30, 'daily', week, 'lapse');
    const windows = await h.task('Windows', 20, 'weekly', '2026-10-18');
    await h.inIt((tx) =>
      writeRules(tx, h.householdId, dinner, { constraints: [], linkedTo: windows }),
    );
    await h.absent(h.robin, '2026-10-14', '2026-10-14');
    await draftPlan({ ...h.scheduler, flags }, { week });
    expect(await whoHas(h)).toEqual(everyDay('Alex'));
    expect(await whoHas(h, 'Windows')).toEqual(['18 Alex']);
    await h.absent(h.alex, '2026-10-13', '2026-10-13');
    await draftPlan({ ...h.head, flags }, { week });
    expect(await whoHas(h)).toEqual(everyDay('-'));
    expect(await whoHas(h, 'Windows')).toEqual(['18 -']);
  });

  it('skips the days the household is away, and no more (ADR-0005 §5)', async () => {
    const { h } = await household();
    await h.away('2026-10-12', '2026-10-15');
    await draftPlan({ ...h.scheduler, flags }, { week });
    expect((await whoHas(h)).map((dinner) => dinner.slice(0, 2))).toEqual(['16', '17', '18']);
    const skipped = (await h.occurrences()).filter(({ status }) => status === 'away');
    expect(skipped.map(({ date }) => date.slice(-2))).toEqual(['12', '13', '14', '15']);
    expect(await whoHas(h, 'Windows')).toHaveLength(1);
  });

  it('goes by its days in the week a household starts in', async () => {
    const h = await plannedHousehold(db, { started: null });
    // The clock reads Thursday 8 October.
    await h.task('Dinner', 30, 'daily', '2026-10-08');
    for (const member of [h.robin, h.alex]) await h.absent(member, '2026-10-09', '2026-10-09');
    expect(await startHousehold({ ...h.head, flags }, { when: 'now' })).toMatchObject({ ok: true });
    const dinners = await whoHas(h, 'Dinner', '2026-10-05');
    expect(dinners).toHaveLength(4);
    expect(dinners.filter((dinner) => dinner.endsWith('-'))).toEqual(['09 -']);
  });
});

describe('“I can’t today” (ADR-0038 §2, ADR-0005 §3)', () => {
  it('moves today’s, and leaves other days’ and what comes once', async () => {
    const { h } = await published();
    expect(await cant(h, '2026-10-14')).toEqual({ ok: true });
    expect(await whoHas(h)).toEqual(everyDay('Alex', { '14': 'Robin' }));
    expect(await whoHas(h, 'Windows')).toEqual(['12 Alex']);
  });

  it('moves today’s in a plan made before the rule too, and nothing odd', async () => {
    const { h } = await published(undefined, settableFlags());
    expect(await cant(h, '2026-10-14')).toEqual({ ok: true });
    expect(await whoHas(h)).toEqual(everyDay('Alex', { '14': 'Robin' }));
  });

  it('moves nothing of a daily task while the flag is off, as before', async () => {
    const { h } = await published();
    expect(await cant(h, '2026-10-14', settableFlags())).toEqual({ ok: true });
    expect(await whoHas(h)).toEqual(everyDay('Alex'));
  });

  it('leaves days gone by and what is done with them, up to a later day', async () => {
    const { h } = await published();
    const friday = (await h.plan(week))?.rows.find((row) => row.date === '2026-10-16');
    const done = { occurrence: friday?.occurrence, doers: [h.alex] };
    expect(await completeOccurrence(h.adult, done)).toMatchObject({ ok: true });
    expect(await cant(h, '2026-10-17')).toEqual({ ok: true });
    const moved = { '14': 'Robin', '15': 'Robin', '17': 'Robin' };
    expect(await whoHas(h)).toEqual(everyDay('Alex', moved));
  });

  it('keeps today’s with them when nobody else is there today', async () => {
    const { h } = await published();
    await h.absent(h.robin, '2026-10-14', '2026-10-14');
    expect(await cant(h, '2026-10-15')).toEqual({ ok: true });
    expect(await whoHas(h)).toEqual(everyDay('Alex', { '15': 'Robin' }));
  });

  it('goes by the dates the plan was made with, whatever the task’s schedule became', async () => {
    const { h, windows } = await published();
    // The windows come every day by now, which counts from the next draft; dinner once a week.
    await h.inIt(async (tx) => {
      const [dinner] = await tx.select().from(tasks).where(eq(tasks.name, 'Dinner'));
      const [other] = await tx.select().from(tasks).where(eq(tasks.id, windows));
      if (!dinner || !other) throw new Error('No tasks');
      await tx.update(tasks).set({ scheduleId: dinner.scheduleId }).where(eq(tasks.id, windows));
      await tx.update(tasks).set({ scheduleId: other.scheduleId }).where(eq(tasks.id, dinner.id));
    });
    expect(await cant(h, '2026-10-14')).toEqual({ ok: true });
    expect(await whoHas(h)).toEqual(everyDay('Alex', { '14': 'Robin' }));
    expect(await whoHas(h, 'Windows')).toEqual(['12 Alex']);
  });

  it('counts the days the household was away among a task’s times', async () => {
    const h = await plannedHousehold(db);
    const added = await addTask(h.head, {
      name: 'Laundry',
      duration: 30,
      frequency: 'advanced',
      rules: [{ kind: 'weeks', every: 1, days: [1, 4], start: week }],
      extraDates: [],
      exceptionDates: [],
      onMiss: 'lapse',
      when: 'week',
    });
    expect(added).toMatchObject({ ok: true });
    await h.away('2026-10-12', '2026-10-14');
    await draftPlan({ ...h.scheduler, flags }, { week });
    // Thursday's is for Thursday to Sunday, though Monday's was skipped.
    expect(await whoHas(h, 'Laundry')).toHaveLength(1);
    await publishPlan(h.scheduler, { week });
    await h.inIt((tx) => tx.update(assignments).set({ memberId: h.alex }));
    // Robin is there until Wednesday only, which isn't among those days.
    await h.absent(h.robin, '2026-10-15', '2026-10-18');
    until(h, '2026-10-12T08:00:00Z');
    expect(await cant(h, '2026-10-18')).toEqual({ ok: true });
    expect(await whoHas(h, 'Laundry')).toEqual(['15 Alex']);
  });

  it('leaves a “since last done” task that comes again this week for any time in it (ADR-0004 §8)', async () => {
    const { h } = await published((h) =>
      h.sinceLastDone('Plants', 10, { count: 3, unit: 'days' }, week),
    );
    const plants = (await h.plan(week))?.rows.find((row) => row.task === 'Plants');
    const done = { occurrence: plants?.occurrence, doers: [h.alex] };
    expect(await completeOccurrence(h.adult, done)).toMatchObject({ ok: true });
    await h.inIt((tx) => tx.update(assignments).set({ memberId: h.alex, unassignedCause: null }));
    expect(await whoHas(h, 'Plants')).toEqual(['12 Alex', '17 Alex']);
    // Alex isn't there from Saturday, when it is due, but still can on Thursday.
    await h.absent(h.alex, '2026-10-17', '2026-10-18');
    expect(await cant(h, '2026-10-14')).toEqual({ ok: true });
    expect(await whoHas(h, 'Plants')).toEqual(['12 Alex', '17 Alex']);
  });
});

describe('a member who leaves (ADR-0038 §2, ADR-0005 §4)', () => {
  /** Dinners of days gone by, which nobody can take over, go to nobody; the rest to Robin. */
  const left = everyDay('Robin', { '12': '-', '13': '-' });

  it('hands over the days still to come, as they leave', async () => {
    const { h } = await published();
    expect(await leaveHousehold({ ...h.adult, flags }, { shownAs: 'former member' })).toEqual({
      ok: true,
    });
    expect(await whoHas(h)).toEqual(left);
    expect(await whoHas(h, 'Windows')).toEqual(['12 Robin']);
  });

  it('as a head removes them', async () => {
    const { h } = await published();
    const context = { ...h.head, flags, recentSignIn: true };
    expect(await removeMember(context, { member: h.alex })).toEqual({ ok: true });
    expect(await whoHas(h)).toEqual(left);
  });

  it('as a head deletes their profile', async () => {
    const { h } = await published();
    const [noa] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values({ householdId: h.householdId, name: 'Noa', role: 'adult' })
        .returning({ id: members.id }),
    );
    if (!noa) throw new Error('No Noa');
    await h.inIt((tx) => tx.update(assignments).set({ memberId: noa.id }));
    await h.absent(h.alex, '2026-10-12', '2026-10-18');
    const context = { ...h.head, flags, recentSignIn: true };
    expect(await deleteProfile(context, { member: noa.id })).toEqual({ ok: true });
    expect(await whoHas(h)).toEqual(left);
  });

  it('as they delete their account', async () => {
    const { h } = await published();
    const account = await h.inIt((tx) =>
      tx.select({ id: members.accountId }).from(members).where(eq(members.id, h.alex)),
    );
    const context = {
      db,
      clock: h.clock,
      queue: h.adult.queue,
      flags,
      account: account[0]?.id ?? '',
      recentSignIn: true,
      holdAccount: () => Promise.resolve('held' as const),
    };
    const input = { shownAs: 'former member', expected: '', shownAgain: 2 };
    expect(await deleteAccount(context, input)).toEqual({ ok: true });
    expect(await whoHas(h)).toEqual(left);
  });
});
