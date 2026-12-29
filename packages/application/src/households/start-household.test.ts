import {
  activityLog,
  assignments,
  households,
  members,
  taskConstraints,
  tasks,
  type Database,
  type JobQueue,
} from '@householdr/db';
import { testDatabase, startTestQueue } from '@householdr/db/testing';
import { catalogueAreas } from '@householdr/domain';
import { eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { draftPlan } from '../plans/draft-plan';
import { queueDuePlanSteps } from '../plans/plan-schedule';
import { planningOf } from '../plans/planning';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { viewPlan } from '../plans/view-plan';
import { addTemplates } from '../tasks/add-templates';
import { removeTask } from '../tasks/remove-task';
import { lockWaits, recordingLogger, settableClock } from '../testing';
import { householdActivity } from './activity';
import { correctProfile } from './correct-profile';
import { viewHousehold } from './membership';
import { removeMember } from './remove-member';
import { startHousehold, startOptions } from './start-household';

// Starting a household, the last step of setting it up (ADR-0007 §2 step 7, §3): now, with this
// week drafted for the days left, or on the week start day, for the scheduler; with one entry in
// the activity log listing what was set for others before (ADR-0018 §5), on a real database
// (TEST-11).

let db: Database;
let owner: Database;
let close: () => Promise<void>;
let queue: JobQueue;
beforeAll(async () => {
  ({ db, owner, close } = await testDatabase());
  queue = await startTestQueue(db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await close();
});

// Thursday 8 October 2026: this plan week runs from Monday 5 October, the next from 12 October.
const thisWeek = '2026-10-05';
const nextWeek = '2026-10-12';

/**
 * A household in setup since Monday 5 October, when Robin added its tasks; the clock then reads
 * Thursday 8 October, 10:00 in Brussels. Dishes every day, vacuuming on Wednesdays and the bathroom
 * on Fridays; with `windows`, the windows on Saturdays too; and the fridge once a month, floating.
 */
const inSetup = async ({ windows = false } = {}) => {
  const h = await plannedHousehold(db, { started: null });
  h.clock.advance({ hours: -72 });
  await h.task('Dishes', 20, 'daily', '2026-10-05');
  await h.task('Vacuum', 30, 'weekly', '2026-10-07');
  await h.task('Bathroom', 45, 'weekly', '2026-10-09');
  if (windows) await h.task('Windows', 40, 'weekly', '2026-10-10');
  await h.task('Fridge', 60, 'monthly', '2026-10-05');
  h.clock.advance({ hours: 72 });
  return h;
};

/** Adds a daily task from today for `from` to `to`, by Robin, and returns its id. */
const daily = async (h: PlannedHousehold, name: string, from: string, to: string) => {
  const id = await h.task(name, 5, 'daily', '2026-10-08', 'lapse');
  await h.inIt((tx) =>
    tx
      .update(tasks)
      .set({
        timing: 'fixed',
        windowFromDay: 0,
        windowFromTime: from,
        windowToDay: 0,
        windowToTime: to,
      })
      .where(eq(tasks.id, id)),
  );
  return id;
};

const started = async (h: PlannedHousehold, when: string) => {
  const result = await startHousehold(h.head, { when });
  if (!result.ok) throw new Error(`Not started: ${result.error}`);
  return result;
};

const firstPlanWeek = async (h: PlannedHousehold) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ week: households.firstPlanWeek }).from(households),
  );
  return row?.week;
};

const startedNow = async (h: PlannedHousehold) => {
  const [row] = await h.inIt((tx) => tx.select({ now: households.startedNow }).from(households));
  return row?.now;
};

const entries = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx
      .select({
        actorId: activityLog.actorId,
        action: activityLog.action,
        setBeforeStart: activityLog.setBeforeStart,
      })
      .from(activityLog)
      .orderBy(activityLog.id),
  );

/** Adds a profile without an account, named `name`, and returns its id. */
const profile = async (h: PlannedHousehold, name: string) => {
  const [row] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({ householdId: h.householdId, name, role: 'adult' })
      .returning({ id: members.id }),
  );
  if (!row) throw new Error('No profile');
  return row.id;
};

/** Waits until `count` connections to this database wait for another one's lock. */
const blocked = (count: number) => expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(count);

/** The tasks of the plan of `week`, as `[task, date, member]`. */
const rows = async (h: PlannedHousehold, week: string) =>
  ((await h.plan(week))?.rows ?? []).map((row) => [row.task, row.date, row.member]);

describe('startHousehold now (ADR-0007 §3)', () => {
  it('drafts this week for the days left: nothing on the days gone, and the first week recorded', async () => {
    const h = await inSetup();
    expect(await started(h, 'now')).toEqual({
      ok: true,
      when: 'now',
      firstWeek: Temporal.PlainDate.from(thisWeek),
      drafted: true,
    });
    expect(await firstPlanWeek(h)).toBe(thisWeek);
    // Its draft waits for a head to publish it (ADR-0006 §2, clarification).
    expect(await startedNow(h)).toBe(true);
    const plan = await h.plan(thisWeek);
    expect(plan).toMatchObject({ weekEnd: nextWeek, status: 'draft', publishedAt: null });
    expect(plan?.draftedAt).toEqual(new Date('2026-10-08T08:00:00Z'));
    // Monday to Wednesday are gone: neither their dishes nor Wednesday's vacuuming are planned.
    // Four days of dishes and the bathroom make 125 minutes, below the average week (about 229
    // minutes) × 4 / 7 ≈ 131, so the fridge comes in too (ADR-0004 §4).
    expect(plan?.rows.map((row) => [row.task, row.date])).toEqual([
      ['Fridge', '2026-10-05'],
      ['Dishes', '2026-10-08'],
      ['Bathroom', '2026-10-09'],
      ['Dishes', '2026-10-09'],
      ['Dishes', '2026-10-10'],
      ['Dishes', '2026-10-11'],
    ]);
    for (const row of plan?.rows ?? []) expect(row.member).not.toBeNull();
    // Only what the draft holds is stored.
    expect((await h.occurrences()).map((o) => [o.task, o.date])).toEqual(
      plan?.rows.map((row) => [row.task, row.date]),
    );
  });

  it('leaves out what can’t be done any more, and plans what still can today', async () => {
    const h = await inSetup();
    // Of today's windows, the bins closed at 07:00 and the plants still have until 12:00.
    await daily(h, 'Bins', '05:00', '07:00');
    await daily(h, 'Plants', '08:00', '12:00');
    await h.oneOff('Parcel', 15, '2026-10-06', { deadline: '2026-10-07' });
    await started(h, 'now');
    const first = async (task: string) =>
      (await rows(h, thisWeek)).filter((row) => row[0] === task)[0]?.[1];
    expect(await first('Bins')).toBe('2026-10-09');
    expect(await first('Plants')).toBe('2026-10-08');
    expect(await first('Parcel')).toBeUndefined();
    expect((await h.occurrences()).map((o) => o.status)).not.toContain('missed');
    // Drafted again after 12:00, the plants of today are out too.
    h.clock.advance({ hours: 3 });
    await draftPlan(h.head, { week: thisWeek });
    expect(await first('Plants')).toBe('2026-10-09');
  });

  it('gives what is still open today only to who is here for what is left of it', async () => {
    const h = await inSetup();
    // At 10:00 Alex, usually here until 09:00, was here for the first hour of today's window only.
    await h.usually(
      h.alex,
      {
        kind: 'days',
        days: [1, 2, 3, 4, 5, 6, 7],
        from: Temporal.PlainTime.from('06:00'),
        to: Temporal.PlainTime.from('09:00'),
      },
      '2026-10-05',
    );
    const plants = await daily(h, 'Plants', '08:00', '12:00');
    await h.inIt((tx) =>
      tx.insert(taskConstraints).values({
        householdId: h.householdId,
        taskId: plants,
        memberId: h.robin,
        constraint: 'excluded',
      }),
    );
    await started(h, 'now');
    expect((await rows(h, thisWeek)).filter(([task]) => task === 'Plants')).toEqual([
      ['Plants', '2026-10-08', null],
      ['Plants', '2026-10-09', 'Alex'],
      ['Plants', '2026-10-10', 'Alex'],
      ['Plants', '2026-10-11', 'Alex'],
    ]);
    // The plan still shows the whole window.
    const [today] = await h.inIt((tx) =>
      tx
        .select({ start: assignments.windowStart })
        .from(assignments)
        .where(isNull(assignments.memberId)),
    );
    expect(today?.start).toEqual(new Date('2026-10-08T06:00:00Z'));
  });

  it('plans a template’s copy last done long ago, overdue, in the days left (ADR-0004 §8, clarification)', async () => {
    const h = await inSetup();
    const areaNames = { en: Object.fromEntries(catalogueAreas.map((area) => [area, area])) };
    const result = await addTemplates(h.head, {
      templates: [{ template: 'clean-fridge', lastDone: '2025-10-08' }],
      areaNames,
    });
    if (!result.ok) throw new Error(`Not added: ${result.error}`);
    await started(h, 'now');
    // Monthly, due since 8 November 2025: the days before today don't pause it, and a chore that
    // is due stays due, so someone gets it in the days left.
    const copy = (await h.plan(thisWeek))?.rows.find((row) => row.task === 'clean-fridge');
    expect(copy).toMatchObject({ date: '2025-11-08', member: expect.any(String) as string });
  });

  it('places a floating task only while the days left are below the scaled average', async () => {
    // Forty minutes of windows on Saturday make 165, over about 269 × 4 / 7 ≈ 154: the fridge
    // waits for a quieter week of its month. A full week's target would have let it in.
    const h = await inSetup({ windows: true });
    await started(h, 'now');
    expect((await rows(h, thisWeek)).map(([task]) => task)).not.toContain('Fridge');
    expect((await rows(h, thisWeek)).map(([task]) => task)).toContain('Windows');
  });

  it('counts fair portions over the days left only (ADR-0005 §5)', async () => {
    // Alex is away for every day left: at home on the days gone, which no longer count, so they
    // get nothing.
    const h = await inSetup();
    await h.absent(h.alex, '2026-10-08', '2026-10-11');
    await started(h, 'now');
    const people = new Set((await rows(h, thisWeek)).map(([, , member]) => member));
    expect(people).toEqual(new Set(['Robin']));
  });

  it('leaves the draft for a head to publish with one tap, with no publish time (ADR-0006 §2)', async () => {
    const h = await inSetup();
    await started(h, 'now');
    const forHead = await viewPlan(h.head);
    if (!forHead.ok) throw new Error('Not shown');
    expect(forHead.thisWeek).toMatchObject({ status: 'draft', version: 1, publishAt: null });
    expect(forHead.nextWeek).toBeNull();
    // Only heads see it until then.
    expect(await viewPlan(h.adult)).toMatchObject({ ok: true, thisWeek: null });
    expect(await publishPlan(h.head, { week: thisWeek, version: 1 })).toEqual({ ok: true });
    expect(await viewPlan(h.adult)).toMatchObject({ thisWeek: { status: 'published' } });
  });

  it('drafts nothing when the household is away for the rest of the week', async () => {
    const h = await inSetup();
    await h.away('2026-10-08', '2026-10-13');
    expect(await started(h, 'now')).toMatchObject({
      firstWeek: Temporal.PlainDate.from(thisWeek),
      drafted: false,
    });
    expect(await h.plan(thisWeek)).toBeUndefined();
  });
});

describe('startHousehold on the week start day (ADR-0007 §3)', () => {
  it('records next week as the first, drafts nothing, and leaves it to the scheduler', async () => {
    const h = await inSetup();
    expect(await started(h, 'week start')).toEqual({
      ok: true,
      when: 'week start',
      firstWeek: Temporal.PlainDate.from(nextWeek),
      drafted: false,
    });
    expect(await firstPlanWeek(h)).toBe(nextWeek);
    expect(await startedNow(h)).toBe(false);
    expect(await h.plan(thisWeek)).toBeUndefined();
    expect(await h.plan(nextWeek)).toBeUndefined();
    expect(await h.occurrences()).toEqual([]);

    // The scheduler drafts it at its draft time, Saturday 10 October 00:00 in Brussels, for the
    // whole week (ADR-0006 §2).
    const tick = async (at: string) => {
      const clock = settableClock(Temporal.Instant.from(at));
      await queueDuePlanSteps({
        db,
        clock,
        queue,
        logger: recordingLogger(),
      });
      const jobs = await queue.fetch<{ household: string; week: string }>('plan-draft', {
        batchSize: 100,
      });
      return jobs.filter((job) => job.data.household === h.householdId).map((job) => job.data.week);
    };
    expect(await tick('2026-10-09T21:59:00Z')).toEqual([]);
    expect(await tick('2026-10-09T22:00:00Z')).toEqual([nextWeek]);
    const scheduler = {
      ...h.scheduler,
      clock: settableClock(Temporal.Instant.from('2026-10-09T22:00:00Z')),
    };
    expect(await draftPlan(scheduler, { week: nextWeek })).toMatchObject({
      ok: true,
      planned: true,
    });
    expect((await rows(h, nextWeek)).filter(([task]) => task === 'Dishes')).toHaveLength(7);
    expect(await h.plan(thisWeek)).toBeUndefined();
  });
});

describe('startHousehold, once and by heads only (ADR-0007 §2, TEST-4)', () => {
  it('refuses a second start, which changes nothing (CODE-19)', async () => {
    const h = await inSetup();
    await started(h, 'now');
    const plan = await h.plan(thisWeek);
    const log = await entries(h);
    h.clock.advance({ hours: 1 });
    for (const when of ['now', 'week start']) {
      expect(await startHousehold(h.head, { when })).toEqual({
        ok: false,
        error: 'already-started',
      });
    }
    expect(await firstPlanWeek(h)).toBe(thisWeek);
    expect(await h.plan(thisWeek)).toEqual(plan);
    expect(await h.plan(nextWeek)).toBeUndefined();
    expect(await entries(h)).toEqual(log);
  });

  it('starts once, as chosen first, when it is started twice at the same moment (TEST-10)', async () => {
    const h = await inSetup();
    let both!: Promise<unknown[]>;
    await h.inIt(async (tx) => {
      // Holds the household, so that both wait for it, in this order.
      await planningOf(tx, { lock: true });
      const first = startHousehold(h.head, { when: 'now' });
      await blocked(1);
      const second = startHousehold(h.head, { when: 'week start' });
      both = Promise.all([first, second]);
      await blocked(2);
    });
    expect(await both).toMatchObject([
      { ok: true, when: 'now' },
      { ok: false, error: 'already-started' },
    ]);
    expect(await firstPlanWeek(h)).toBe(thisWeek);
    const starts = (await entries(h)).filter(({ action }) => action === 'household.started');
    expect(starts).toHaveLength(1);
  });

  it('is for heads with two factors only', async () => {
    const h = await inSetup();
    for (const member of [
      h.adult.member,
      { ...h.head.member, twoFactor: false },
      { ...h.head.member, role: 'child' as const },
      { ...h.head.member, hasAccount: false },
    ]) {
      expect(await startHousehold({ ...h.head, member }, { when: 'now' })).toEqual({
        ok: false,
        error: 'not-allowed',
      });
      expect(await startOptions({ ...h.head, member })).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
    expect(await firstPlanWeek(h)).toBeNull();
    expect(await entries(h)).toEqual([]);
    expect(await h.occurrences()).toEqual([]);
  });

  it('refuses anything but now or the week start day (CODE-12)', async () => {
    const h = await inSetup();
    for (const input of [{ when: 'later' }, { when: 'Now' }, {}, null, 'now']) {
      expect(await startHousehold(h.head, input)).toEqual({ ok: false, error: 'invalid' });
    }
    expect(await firstPlanWeek(h)).toBeNull();
  });

  it('starts its own household only', async () => {
    const ash = await inSetup();
    const birch = await inSetup();
    await started(ash, 'now');
    expect(await firstPlanWeek(birch)).toBeNull();
    expect(await entries(birch)).toEqual([]);
    expect(await birch.plan(thisWeek)).toBeUndefined();
  });
});

describe('the start entry of the activity log (ADR-0007 §2, ADR-0018 §5, clarifications)', () => {
  it('lists exactly whose shares and which profiles’ days away were set, never a value', async () => {
    const h = await inSetup();
    const sam = await profile(h, 'Sam');
    const kim = await profile(h, 'Kim');
    await profile(h, 'Lee');
    // Robin's own share is listed too (ADR-0018 §4, clarification); Alex's days away are their own
    // to set (ADR-0018 §4).
    await h.share(h.robin, 80);
    await h.share(h.alex, 60);
    await h.temporaryShare(sam, '2026-10-12', '2026-10-18', 50);
    await h.absent(sam, '2026-10-20', '2026-10-21');
    // Not here on weekends, rather than on days of their own (ADR-0005 §2).
    const midnight = Temporal.PlainTime.from('00:00');
    await h.usually(
      kim,
      { kind: 'week', fromDay: 1, from: midnight, toDay: 6, to: midnight },
      '2026-10-08',
    );
    await h.absent(h.alex, '2026-10-22', '2026-10-23');
    // A pattern that was removed again before the start isn't listed, as a removed absence isn't.
    const jo = await profile(h, 'Jo');
    await h.usually(
      jo,
      { kind: 'week', fromDay: 1, from: midnight, toDay: 6, to: midnight },
      '2026-10-01',
      '2026-10-07',
    );
    await started(h, 'week start');
    expect(await entries(h)).toEqual([
      {
        actorId: h.robin,
        action: 'household.started',
        setBeforeStart: {
          shares: [h.robin, h.alex, sam].sort(),
          daysAway: [kim, sam].sort(),
          profiles: [],
          limits: [],
        },
      },
    ]);
    // Every member sees it, by name, the reader apart as "you" (ADR-0018 §5, clarification).
    const shown = await householdActivity(h.adult);
    if (!shown.ok) throw new Error(shown.error);
    const said = shown.entries.map(({ at, day, ...entry }) => ({
      ...entry,
      at: at.toString(),
      day: day.toString(),
    }));
    expect(said).toEqual([
      {
        id: expect.any(String) as string,
        at: '2026-10-08T08:00:00Z',
        // The day only, read the same day (ADR-0008 §6, ADR-0018 §3).
        day: '2026-10-08',
        when: 'today',
        actor: 'Robin',
        action: 'household.started',
        subject: null,
        task: null,
        setBeforeStart: {
          shares: ['Robin', 'Sam'],
          daysAway: ['Kim', 'Sam'],
          profiles: [],
          limits: [],
          reader: { shares: true, daysAway: false, profiles: false, limits: false },
        },
        byReader: false,
        toReader: false,
        toActor: false,
      },
    ]);
  });

  it('lists the starting head’s own share, and nothing when nothing was set', async () => {
    const h = await inSetup();
    await h.share(h.robin, 80);
    await started(h, 'now');
    expect(await entries(h)).toEqual([
      {
        actorId: h.robin,
        action: 'household.started',
        setBeforeStart: { shares: [h.robin], daysAway: [], profiles: [], limits: [] },
      },
    ]);
    expect(await householdActivity(h.head)).toMatchObject({
      entries: [
        {
          actor: 'Robin',
          byReader: true,
          setBeforeStart: { shares: [], daysAway: [], reader: { shares: true, daysAway: false } },
        },
      ],
    });
    const birch = await inSetup();
    await started(birch, 'week start');
    expect(await householdActivity(birch.head)).toMatchObject({
      entries: [
        {
          actor: 'Robin',
          setBeforeStart: { shares: [], daysAway: [], reader: { shares: false, daysAway: false } },
        },
      ],
    });
  });

  it('lists whose profile a head corrected, never their own name or a profile only added', async () => {
    const h = await inSetup();
    const correct = (member: string, name: string) =>
      correctProfile(
        { ...h.head, consentText: { text: 'I agree.', language: 'en' } },
        { member, name, role: 'adult', birthDate: '', consent: false, version: 1 },
      );
    const sam = await profile(h, 'Sma');
    const kim = await profile(h, 'Kmi');
    const lee = await profile(h, 'Leee');
    await profile(h, 'Jo');
    for (const [id, name] of [
      [sam, 'Sam'],
      [kim, 'Kim'],
      [lee, 'Lee'],
      [h.robin, 'Rob'],
    ] as const) {
      expect(await correct(id, name)).toEqual({ ok: true });
    }
    // Lee goes again before the start, and leaves nothing behind.
    expect(await removeMember({ ...h.head, recentSignIn: true }, { member: lee })).toEqual({
      ok: true,
    });
    await started(h, 'week start');
    expect(await entries(h)).toMatchObject([
      { setBeforeStart: { shares: [], daysAway: [], profiles: [kim, sam].sort(), limits: [] } },
    ]);
    // The marks are gone with it.
    const marks = await h.inIt((tx) =>
      tx.select({ on: members.correctedBeforeStart }).from(members),
    );
    expect(marks.filter(({ on }) => on)).toEqual([]);
    expect(await householdActivity(h.adult)).toMatchObject({
      entries: [{ setBeforeStart: { profiles: ['Kim', 'Sam'], reader: { profiles: false } } }],
    });
    // Sam, who has joined since, reads that it was them.
    const asSam = { ...h.adult, member: { ...h.adult.member, id: sam } };
    expect(await householdActivity(asSam)).toMatchObject({
      entries: [{ setBeforeStart: { profiles: ['Kim'], reader: { profiles: true } } }],
    });
  });

  it('lists a correction made at the same moment, or logs it on its own, never neither', async () => {
    for (const correctedFirst of [true, false]) {
      const h = await inSetup();
      const sam = await profile(h, 'Sma');
      const steps = [
        () =>
          correctProfile(
            { ...h.head, consentText: { text: 'I agree.', language: 'en' } },
            { member: sam, name: 'Sam', role: 'adult', birthDate: '', consent: false, version: 1 },
          ),
        () => startHousehold(h.head, { when: 'week start' }),
      ];
      if (!correctedFirst) steps.reverse();
      const [first, second] = steps;
      if (!first || !second) throw new Error('No steps');
      let both!: Promise<PromiseSettledResult<unknown>[]>;
      await h.inIt(async (tx) => {
        // Holds the household, so that both wait for it, in this order.
        await planningOf(tx, { lock: true });
        const one = first();
        both = Promise.allSettled([one]);
        await blocked(1);
        both = Promise.allSettled([one, second()]);
        await blocked(2);
      });
      const done = { status: 'fulfilled', value: { ok: true } };
      expect(await both).toMatchObject([done, done]);
      const logged = await entries(h);
      const start = logged.find(({ action }) => action === 'household.started');
      expect(start?.setBeforeStart?.profiles).toEqual(correctedFirst ? [sam] : []);
      expect(logged.filter(({ action }) => action === 'profile.corrected')).toHaveLength(
        correctedFirst ? 0 : 1,
      );
    }
  });

  it('shows a member whose profile went as a former member (ADR-0012 §6)', async () => {
    const h = await inSetup();
    const sam = await profile(h, 'Sam');
    await h.absent(sam, '2026-10-20', '2026-10-21');
    await h.share(h.alex, 60);
    await started(h, 'week start');
    // Profiles are deleted by a use case not built yet; the owner stands in for it here.
    await owner.delete(members).where(eq(members.id, sam));
    expect(await householdActivity(h.adult)).toMatchObject({
      entries: [{ setBeforeStart: { shares: [], daysAway: [null], reader: { shares: true } } }],
    });
  });
});

describe('startOptions (ADR-0007 §2 step 7)', () => {
  it('shows a head in setup this week’s days left, and when next week’s plan comes', async () => {
    const h = await inSetup();
    const result = await startOptions(h.head);
    if (!result.ok) throw new Error(result.error);
    expect(result.timeZone).toBe('Europe/Brussels');
    expect(result.now.today.toString()).toBe('2026-10-08');
    expect(result.now.last.toString()).toBe('2026-10-11');
    expect(result.weekStart.week.toString()).toBe(nextWeek);
    expect(result.weekStart.draftAt.toString()).toBe('2026-10-10T00:00:00+02:00[Europe/Brussels]');
    expect(result.weekStart.publishAt.toString()).toBe(
      '2026-10-11T12:00:00+02:00[Europe/Brussels]',
    );
  });

  it('says the household has started, once it has', async () => {
    const h = await inSetup();
    await started(h, 'now');
    expect(await startOptions(h.head)).toEqual({ ok: false, error: 'already-started' });
  });
});

describe('a household without tasks (ADR-0007 §2, clarification)', () => {
  it('starts once it has one, and nothing of the start is kept before', async () => {
    const h = await plannedHousehold(db, { started: null });
    const noTasks = { ok: false, error: 'no-tasks' };
    // One that was removed again counts for nothing.
    const taskId = await h.task('Dishes', 20, 'daily', '2026-10-08');
    expect(await removeTask(h.head, { taskId, version: 1 })).toEqual({ ok: true });
    for (const when of ['now', 'week start'])
      expect(await startHousehold(h.head, { when })).toEqual(noTasks);
    expect(await startOptions(h.head)).toEqual(noTasks);
    expect(await viewHousehold(h.head)).toMatchObject({ mayStart: true, hasTasks: false });
    expect(await firstPlanWeek(h)).toBeNull();
    expect(await entries(h)).toEqual([]);

    await h.task('Dishes', 20, 'daily', '2026-10-08');
    expect(await viewHousehold(h.head)).toMatchObject({ mayStart: true, hasTasks: true });
    expect(await startOptions(h.head)).toMatchObject({ ok: true });
    expect(await startHousehold(h.head, { when: 'now' })).toMatchObject({ ok: true });
  });
});

describe('viewHousehold, before and after the start (ADR-0007 §2)', () => {
  it('lets heads start it while it is in setup, and nobody once it started', async () => {
    const h = await inSetup();
    expect(await viewHousehold(h.head)).toMatchObject({ mayStart: true, firstPlan: null });
    expect(await viewHousehold(h.adult)).toMatchObject({ mayStart: false, firstPlan: null });
    await started(h, 'now');
    expect(await viewHousehold(h.head)).toMatchObject({ mayStart: false, firstPlan: null });
  });

  it('says when the first plan comes, until its week begins', async () => {
    const h = await inSetup();
    await started(h, 'week start');
    const result = await viewHousehold(h.adult);
    if (!result.ok) throw new Error(result.error);
    expect(result.mayStart).toBe(false);
    expect(result.firstPlan?.week.toString()).toBe(nextWeek);
    expect(result.firstPlan?.draftAt.toString()).toBe('2026-10-10T00:00:00+02:00[Europe/Brussels]');
    expect(result.firstPlan?.publishAt.toString()).toBe(
      '2026-10-11T12:00:00+02:00[Europe/Brussels]',
    );
    h.clock.advance({ hours: 4 * 24 });
    expect(await viewHousehold(h.adult)).toMatchObject({ firstPlan: null });
  });
});
