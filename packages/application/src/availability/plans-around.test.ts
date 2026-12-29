import { plans, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HouseholdContext } from '../households/membership';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import {
  addAbsence,
  addAwayPeriod,
  removeAbsence,
  removeAwayPeriod,
  viewAvailability,
} from './absences';

// Days away count from the next draft, so whoever changes them hears which plans stay as they are
// (ADR-0005 §2), on a real database (TEST-11). Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// The week of Monday 12 October 2026, the household's first; the clock reads Thursday 8 October.
const week1 = '2026-10-12';
const wholeWeek = { firstDay: '2026-10-12', lastDay: '2026-10-18' };

const drafted = async (h: PlannedHousehold) => {
  expect(await draftPlan(h.scheduler, { week: week1 })).toMatchObject({ ok: true });
};
const published = async (h: PlannedHousehold) => {
  await drafted(h);
  expect(await publishPlan(h.scheduler, { week: week1 })).toMatchObject({ ok: true });
};

/** The weeks whose draft `context` hears was made before days away changed. */
const before = async (context: HouseholdContext) => {
  const page = await viewAvailability(context);
  if (!page.ok) throw new Error('Not shown');
  return page.draftsBefore.map(({ from, to }) => [from.toString(), to.toString()]);
};

/** Alex has every task: Robin, the only other member, is away. */
const alexHasAll = async () => {
  const h = await plannedHousehold(db);
  await h.absent(h.robin, '2026-10-12', '2026-10-18');
  return h;
};

describe('days away in a published plan (ADR-0005 §2)', () => {
  it('name the member’s open tasks that they can no longer do, which stay theirs', async () => {
    const h = await alexHasAll();
    await h.task('Vacuum', 30, 'weekly', '2026-10-13');
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    await published(h);
    const plan = await h.plan(week1);
    // Until Wednesday: vacuuming can be done from Thursday, unlike the dishes of the first days.
    const some = { member: h.alex, firstDay: '2026-10-12', lastDay: '2026-10-14' };
    expect(await addAbsence(h.adult, some)).toMatchObject({
      ok: true,
      published: { stays: [{ name: 'Dishes' }] },
    });
    // With the days before, the whole week is gone.
    const rest = { member: h.alex, firstDay: '2026-10-15', lastDay: '2026-10-18' };
    const added = await addAbsence(h.adult, rest);
    expect(added.ok && added.published?.stays.map(({ name }) => name).toSorted()).toEqual([
      'Dishes',
      'Vacuum',
    ]);
    expect(await h.plan(week1)).toEqual(plan);
  });

  it('name none that others have, that is done, or that can still be done', async () => {
    const h = await alexHasAll();
    await h.task('Vacuum', 30, 'weekly', '2026-10-13');
    await published(h);
    const one = { firstDay: '2026-10-13', lastDay: '2026-10-13' };
    expect(await addAbsence(h.adult, { member: h.alex, ...one })).toMatchObject({
      published: { stays: [] },
    });
    expect(await addAbsence(h.head, { member: h.robin, ...wholeWeek })).toMatchObject({
      published: { stays: [] },
    });
    h.clock.advance({ hours: 4 * 24 });
    await h.doEverything(week1);
    expect(await addAbsence(h.adult, { member: h.alex, ...wholeWeek })).toMatchObject({
      published: { stays: [] },
    });
  });

  it('count when the member is usually away as well (ADR-0005 §2, clarification)', async () => {
    const h = await alexHasAll();
    await h.task('Vacuum', 30, 'weekly', '2026-10-13');
    await published(h);
    // Alex is only here on Mondays and Tuesdays, which are the days away.
    const mondayAndTuesday = {
      kind: 'days',
      days: [1, 2],
      from: Temporal.PlainTime.from('08:00'),
      to: Temporal.PlainTime.from('20:00'),
    } as const;
    await h.usually(h.alex, mondayAndTuesday, '2026-10-08');
    const days = { member: h.alex, firstDay: '2026-10-12', lastDay: '2026-10-13' };
    expect(await addAbsence(h.adult, days)).toMatchObject({
      published: { stays: [{ name: 'Vacuum' }] },
    });
  });

  it('say so once removed too, and for the whole household', async () => {
    const h = await plannedHousehold(db);
    await h.task('Vacuum', 30, 'weekly', '2026-10-13');
    await published(h);
    const added = await addAbsence(h.adult, { member: h.alex, ...wholeWeek });
    if (!added.ok) throw new Error('Not added');
    expect(await removeAbsence(h.adult, { absence: added.absenceId })).toEqual({
      ok: true,
      published: { stays: [] },
    });
    const away = await addAwayPeriod(h.head, wholeWeek);
    expect(away).toMatchObject({ ok: true, published: { stays: [] } });
    if (!away.ok) throw new Error('Not added');
    expect(await removeAwayPeriod(h.head, { period: away.periodId })).toEqual({
      ok: true,
      published: { stays: [] },
    });
  });

  it('say nothing of a plan for other days, or one that is over', async () => {
    const h = await plannedHousehold(db);
    await h.task('Vacuum', 30, 'weekly', '2026-10-13');
    await published(h);
    const later = { member: h.alex, firstDay: '2026-10-19', lastDay: '2026-10-25' };
    const added = await addAbsence(h.adult, later);
    expect(added.ok && added.published).toBeUndefined();
    const across = { member: h.alex, firstDay: '2026-10-18', lastDay: '2026-10-25' };
    const crossing = await addAbsence(h.adult, across);
    if (!crossing.ok) throw new Error('Not added');
    expect(crossing.published).toEqual({ stays: [] });
    h.clock.advance({ hours: 12 * 24 });
    expect(await removeAbsence(h.adult, { absence: crossing.absenceId })).toEqual({ ok: true });
  });
});

describe('days away and a draft (ADR-0005 §2, ADR-0006 §2)', () => {
  it('tell heads only that it was made before, until it is drafted again', async () => {
    const h = await plannedHousehold(db);
    await h.task('Vacuum', 30, 'weekly', '2026-10-13');
    await drafted(h);
    expect(await before(h.head)).toEqual([]);
    const added = await addAbsence(h.adult, { member: h.alex, ...wholeWeek });
    // Nobody but heads sees a draft, so whoever adds the days doesn't hear of one.
    expect(added.ok && added.published).toBeUndefined();
    expect(await before(h.adult)).toEqual([]);
    expect(await before(h.head)).toEqual([['2026-10-12', '2026-10-18']]);
    expect(await draftPlan(h.head, { week: week1 })).toMatchObject({ ok: true });
    expect(await before(h.head)).toEqual([]);

    if (!added.ok) throw new Error('Not added');
    await removeAbsence(h.adult, { absence: added.absenceId });
    expect(await before(h.head)).toEqual([['2026-10-12', '2026-10-18']]);
    // Once published it stays as it is, which the member hears instead.
    await publishPlan(h.scheduler, { week: week1 });
    expect(await before(h.head)).toEqual([]);
  });

  it('count the whole household’s days, and not those of another week', async () => {
    const h = await plannedHousehold(db);
    await h.task('Vacuum', 30, 'weekly', '2026-10-13');
    await drafted(h);
    await addAbsence(h.adult, { member: h.alex, firstDay: '2026-10-19', lastDay: '2026-10-25' });
    expect(await before(h.head)).toEqual([]);
    await addAwayPeriod(h.head, { firstDay: '2026-10-18', lastDay: '2026-10-25' });
    expect(await before(h.head)).toEqual([['2026-10-12', '2026-10-18']]);
  });

  it('leave the draft a head is about to publish as they saw it (ADR-0019 §5)', async () => {
    const h = await plannedHousehold(db);
    await h.task('Vacuum', 30, 'weekly', '2026-10-13');
    await drafted(h);
    const version = () =>
      h.inIt((tx) =>
        tx.select({ version: plans.version }).from(plans).where(eq(plans.weekStart, week1)),
      );
    const seen = await version();
    await addAbsence(h.adult, { member: h.alex, ...wholeWeek });
    expect(await version()).toEqual(seen);
  });
});
