import {
  accounts,
  activityLog,
  availabilityPatterns,
  inHousehold,
  members,
  tasks,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import type { Member, Role } from '@householdr/domain';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { membership, type HouseholdContext } from '../households/membership';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { lockWaits } from '../testing';
import { viewAvailability } from './absences';
import { previewPattern, removePattern, setPattern, viewPattern } from './patterns';

// When members are normally here (ADR-0005 §2, clarification), who may set and see it (ADR-0018
// §3–§4, ADR-0010 §7) and what the week plan makes of it, on a real database (TEST-10, TEST-11) with
// a clock the tests set (TEST-2): it reads Thursday 8 October 2026, 10:00 in Brussels.

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const weekend = { kind: 'week', fromDay: 5, from: '18:00', toDay: 7, to: '18:00' };
/** Every other week, Friday to Friday, away in the week of Monday 12 October from its Friday. */
const everyOther = { kind: 'fortnight', start: '2026-10-09', from: '18:00', toDay: 5, to: '18:00' };
const evenings = { kind: 'days', days: [1, 2, 3, 4, 5], from: '18:00', to: '08:00' };

let next = 0;
/** Adds a profile, linked to a new account when `withAccount`; returns its id and context. */
async function add(h: PlannedHousehold, name: string, role: Role, withAccount: boolean) {
  const { householdId, clock } = h;
  const [account] = withAccount
    ? await db
        .insert(accounts)
        .values({ name, email: `pattern-${String(++next)}@example.org`, culture: 'en-BE' })
        .returning({ id: accounts.id })
    : [];
  const [row] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({
        householdId,
        name,
        role,
        accountId: account?.id ?? null,
        birthDate: role === 'child' ? '2014-05-01' : null,
        joinedAt: new Date('2026-10-01T00:00:00Z'),
      })
      .returning({ id: members.id }),
  );
  if (!row) throw new Error('No member');
  const member = account && (await membership({ db, clock }, account.id, householdId));
  return { id: row.id, context: member ? { db, clock, householdId, member } : null };
}

const signedIn = ({ context }: { context: HouseholdContext | null }) => {
  if (!context) throw new Error('A profile without an account');
  return context;
};

/** The patterns stored in a household: whose, which shape, and the days each counts on. */
const stored = (householdId: string) =>
  inHousehold(db, householdId, (tx) =>
    tx
      .select({
        member: availabilityPatterns.memberId,
        kind: availabilityPatterns.kind,
        first: availabilityPatterns.firstDay,
        last: availabilityPatterns.lastDay,
      })
      .from(availabilityPatterns)
      .orderBy(asc(availabilityPatterns.firstDay)),
  );

const currentId = async (context: HouseholdContext, member: string) => {
  const view = await viewPattern(context, { member });
  if (!view.ok) throw new Error(view.error);
  return view.current?.id;
};

const local = (at: Temporal.ZonedDateTime) =>
  at.toPlainDateTime().toString({ smallestUnit: 'minute' });

describe('setPattern (ADR-0005 §2)', () => {
  it('sets a member’s own, from today, in each shape', async () => {
    for (const pattern of [weekend, everyOther, evenings]) {
      const h = await plannedHousehold(db);
      expect(await setPattern(h.adult, { member: h.alex, ...pattern })).toEqual({ ok: true });
      expect(await stored(h.householdId)).toEqual([
        { member: h.alex, kind: pattern.kind, first: '2026-10-08', last: null },
      ]);
      const view = await viewPattern(h.adult, { member: h.alex });
      expect(view).toMatchObject({ ok: true, name: 'Alex' });
      const read =
        view.ok && view.current
          ? (JSON.parse(JSON.stringify(view.current.pattern)) as Record<string, unknown>)
          : {};
      expect(read).toEqual({ ...pattern, from: '18:00:00', to: `${pattern.to}:00` });
    }
  });

  it('lets a head set those of children and profiles without an account (ADR-0018 §4)', async () => {
    const h = await plannedHousehold(db);
    const kim = await add(h, 'Kim', 'child', true);
    const noa = await add(h, 'Noa', 'child', false);
    const sam = await add(h, 'Sam', 'adult', false);
    for (const { id } of [kim, noa, sam]) {
      expect(await setPattern(h.head, { member: id, ...everyOther })).toEqual({ ok: true });
    }
    // Kim sees what was set for them, and may change it (ADR-0010 §7).
    const loaded = await currentId(signedIn(kim), kim.id);
    const own = { member: kim.id, loaded, ...weekend };
    expect(await setPattern(signedIn(kim), own)).toEqual({ ok: true });
  });

  it('refuses everyone else, who can’t see, preview or remove it either (ADR-0018 §3–§4)', async () => {
    const h = await plannedHousehold(db);
    const jo = await add(h, 'Jo', 'head', true);
    const kim = await add(h, 'Kim', 'child', true);
    const sam = await add(h, 'Sam', 'adult', false);
    const notTheirs: [HouseholdContext, string][] = [
      // A head, for an adult with an account and another head.
      [h.head, h.alex],
      [h.head, jo.id],
      // An adult and a child, for anyone else.
      [h.adult, h.robin],
      [h.adult, kim.id],
      [h.adult, sam.id],
      [signedIn(kim), h.alex],
      [signedIn(kim), sam.id],
    ];
    const refused = { ok: false, error: 'not-allowed' };
    for (const [context, member] of notTheirs) {
      expect(await setPattern(context, { member, ...weekend })).toEqual(refused);
      expect(await previewPattern(context, { member, ...weekend })).toEqual(refused);
      expect(await viewPattern(context, { member })).toEqual(refused);
      expect(await removePattern(context, { member })).toEqual(refused);
    }
    expect(await stored(h.householdId)).toEqual([]);
  });

  it('refuses a head without two factors for anyone but themselves (ADR-0010 §3)', async () => {
    const h = await plannedHousehold(db);
    const kim = await add(h, 'Kim', 'child', false);
    const member: Member = { ...h.head.member, twoFactor: false };
    const context = { ...h.head, member };
    expect(await setPattern(context, { member: kim.id, ...weekend })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    expect(await setPattern(context, { member: h.robin, ...weekend })).toEqual({ ok: true });
  });

  it('finds no member of another household, and writes nothing there', async () => {
    const ash = await plannedHousehold(db);
    const birch = await plannedHousehold(db);
    const kim = await add(ash, 'Kim', 'child', false);
    await setPattern(ash.head, { member: kim.id, ...weekend });
    const missing = { ok: false, error: 'not-found' };
    for (const member of [kim.id, ash.robin, 'Kim', undefined]) {
      expect(await setPattern(birch.head, { member, ...weekend })).toEqual(missing);
      expect(await viewPattern(birch.head, { member })).toEqual(missing);
      expect(await previewPattern(birch.head, { member, ...weekend })).toEqual(missing);
      expect(await removePattern(birch.head, { member })).toEqual(missing);
    }
    expect(await stored(ash.householdId)).toHaveLength(1);
    expect(await stored(birch.householdId)).toEqual([]);
  });

  it('refuses what isn’t a pattern, naming its fields (CODE-12)', async () => {
    const h = await plannedHousehold(db);
    const fields = async (pattern: object) => {
      const input = { member: h.alex, ...pattern };
      const result = await setPattern(h.adult, input);
      expect(await previewPattern(h.adult, input)).toEqual(result);
      return result.ok || result.error !== 'invalid' ? result : result.fields;
    };
    expect(await fields({})).toEqual(['kind']);
    expect(await fields({ ...weekend, kind: 'month' })).toEqual(['kind']);
    expect(await fields({ kind: 'week' })).toEqual(['fromDay', 'from', 'toDay', 'to']);
    expect(await fields({ ...weekend, fromDay: 0, to: '25:00' })).toEqual(['fromDay', 'to']);
    expect(await fields({ ...evenings, days: [] })).toEqual(['days']);
    expect(await fields({ ...evenings, days: [1, 8] })).toEqual(['days']);
    expect(await fields({ ...everyOther, start: '2026-02-30' })).toEqual(['start']);
    expect(await fields({ ...everyOther, start: '2026-10-23' })).toEqual(['start']);
    // Never away: from a day to the same day and time a week later.
    expect(await fields({ ...weekend, toDay: 5 })).toEqual(['to']);
    expect(await stored(h.householdId)).toEqual([]);
  });

  it('counts a change from today, and keeps the days before as they were', async () => {
    const h = await plannedHousehold(db);
    await setPattern(h.adult, { member: h.alex, ...weekend });
    const change = async (pattern: object) =>
      setPattern(h.adult, {
        member: h.alex,
        loaded: await currentId(h.adult, h.alex),
        ...pattern,
      });
    // Another one the same day takes its place: it was never more than today's.
    expect(await change(evenings)).toEqual({ ok: true });
    expect(await stored(h.householdId)).toEqual([
      { member: h.alex, kind: 'days', first: '2026-10-08', last: null },
    ]);
    // 00:30 on Sunday in Brussels, still Saturday in UTC.
    h.clock.advance({ hours: 62, minutes: 30 });
    expect(await change(everyOther)).toEqual({ ok: true });
    expect(await stored(h.householdId)).toEqual([
      { member: h.alex, kind: 'days', first: '2026-10-08', last: '2026-10-10' },
      { member: h.alex, kind: 'fortnight', first: '2026-10-11', last: null },
    ]);
  });

  it('refuses a form loaded before someone else’s change (CODE-14)', async () => {
    const h = await plannedHousehold(db);
    const kim = await add(h, 'Kim', 'child', true);
    await setPattern(h.head, { member: kim.id, ...weekend });
    const conflict = { ok: false, error: 'conflict' };
    // Loaded while there was none.
    expect(await setPattern(signedIn(kim), { member: kim.id, ...evenings })).toEqual(conflict);
    expect(await removePattern(signedIn(kim), { member: kim.id })).toEqual(conflict);
    const loaded = await currentId(h.head, kim.id);
    expect(await removePattern(h.head, { member: kim.id, loaded })).toEqual({ ok: true });
    const late = { member: kim.id, loaded, ...evenings };
    expect(await setPattern(signedIn(kim), late)).toEqual(conflict);
    expect(await stored(h.householdId)).toEqual([]);
  });

  it('has one of two at once win, whoever comes first (TEST-10)', async () => {
    const h = await plannedHousehold(db);
    const kim = await add(h, 'Kim', 'child', true);
    let both: ReturnType<typeof setPattern>[] = [];
    await h.inIt(async (tx) => {
      await tx.select({ id: members.id }).from(members).for('update');
      await tx.execute('select id from households for no key update');
      both = [
        setPattern(h.head, { member: kim.id, ...weekend }),
        setPattern(signedIn(kim), { member: kim.id, ...evenings }),
      ];
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(2);
    });
    const results = await Promise.all(both);
    expect(results).toContainEqual({ ok: true });
    expect(results).toContainEqual({ ok: false, error: 'conflict' });
    expect(await stored(h.householdId)).toHaveLength(1);
  });
});

describe('previewPattern (ADR-0005 §2, clarification)', () => {
  it('gives the next times it has the member here, and sets nothing', async () => {
    const h = await plannedHousehold(db);
    const result = await previewPattern(h.adult, { member: h.alex, ...everyOther });
    if (!result.ok) throw new Error(result.error);
    expect(result.next).toHaveLength(5);
    expect(result.next.slice(0, 2).map(({ start, end }) => [local(start), local(end)])).toEqual([
      ['2026-10-09T18:00', '2026-10-16T18:00'],
      ['2026-10-23T18:00', '2026-10-30T18:00'],
    ]);
    expect(await stored(h.householdId)).toEqual([]);
  });
});

describe('removePattern (ADR-0005 §2)', () => {
  it('has the member always here again, from today', async () => {
    const h = await plannedHousehold(db);
    await setPattern(h.adult, { member: h.alex, ...weekend });
    h.clock.advance({ hours: 72 });
    const loaded = await currentId(h.adult, h.alex);
    expect(await removePattern(h.adult, { member: h.alex, loaded })).toEqual({ ok: true });
    expect(await viewPattern(h.adult, { member: h.alex })).toMatchObject({ current: null });
    // What it was until yesterday is still there for the week it is settled in.
    expect(await stored(h.householdId)).toEqual([
      { member: h.alex, kind: 'week', first: '2026-10-08', last: '2026-10-10' },
    ]);
  });
});

describe('the activity log (ADR-0018 §5)', () => {
  const actions = (h: PlannedHousehold) =>
    h.inIt((tx) =>
      tx
        .select({
          action: activityLog.action,
          actor: activityLog.actorId,
          subject: activityLog.subjectId,
        })
        .from(activityLog)
        .where(eq(activityLog.action, 'pattern.changed')),
    );

  it('shows a head acting for a profile without an account, and nobody’s own', async () => {
    const h = await plannedHousehold(db);
    const kim = await add(h, 'Kim', 'child', true);
    const noa = await add(h, 'Noa', 'child', false);
    await setPattern(h.adult, { member: h.alex, ...weekend });
    await setPattern(h.head, { member: kim.id, ...weekend });
    expect(await actions(h)).toEqual([]);
    await setPattern(h.head, { member: noa.id, ...weekend });
    const loaded = await currentId(h.head, noa.id);
    await removePattern(h.head, { member: noa.id, loaded });
    const entry = { action: 'pattern.changed', actor: h.robin, subject: noa.id };
    expect(await actions(h)).toEqual([entry, entry]);
  });

  it('shows nothing before the household has started', async () => {
    const h = await plannedHousehold(db, { started: null });
    const noa = await add(h, 'Noa', 'child', false);
    await setPattern(h.head, { member: noa.id, ...weekend });
    expect(await actions(h)).toEqual([]);
  });
});

describe('what the household sees (ADR-0018 §3, clarification)', () => {
  it('is the whole days away in the next four weeks, never the pattern', async () => {
    const h = await plannedHousehold(db);
    await setPattern(h.adult, { member: h.alex, ...everyOther });
    const seen = await viewAvailability(h.head);
    if (!seen.ok) throw new Error(seen.error);
    const alex = seen.members.find(({ id }) => id === h.alex);
    expect(alex?.usuallyAway.map(({ from, to }) => `${from.toString()}/${to.toString()}`)).toEqual([
      '2026-10-08/2026-10-08',
      '2026-10-17/2026-10-22',
      '2026-10-31/2026-11-04',
    ]);
    expect(Object.keys(alex ?? {}).sort()).toEqual([
      'absences',
      'id',
      'mayManage',
      'name',
      'role',
      'unavailableUntil',
      'usuallyAway',
    ]);
    expect(seen.members.find(({ id }) => id === h.robin)?.usuallyAway).toEqual([]);
  });
});

describe('the week plan (ADR-0001 §2 and §6)', () => {
  /** Whose the dishes are each day of the week of Monday 12 October, once drafted. */
  const drafted = async (h: PlannedHousehold) => {
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    expect(await draftPlan(h.head, { week: '2026-10-12' })).toMatchObject({ ok: true });
    const plan = await h.plan('2026-10-12');
    if (!plan) throw new Error('No plan');
    return plan;
  };

  it('gives a member nothing at the times they aren’t here, and less work (ADR-0001 §6)', async () => {
    const h = await plannedHousehold(db);
    // Here from Friday 9 to Friday 16 October at 09:00, so not on Saturday 17 and Sunday 18.
    await setPattern(h.adult, { member: h.alex, ...everyOther, to: '09:00' });
    // Each day's dishes are for that evening.
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    const evening = {
      windowFromDay: 0,
      windowFromTime: '18:00',
      windowToDay: 0,
      windowToTime: '20:00',
    };
    await h.inIt((tx) => tx.update(tasks).set({ timing: 'fixed', ...evening }));
    expect(await draftPlan(h.head, { week: '2026-10-12' })).toMatchObject({ ok: true });
    const whose = (await h.plan('2026-10-12'))?.rows.map((row) => [row.date, row.member]) ?? [];
    const alexs = whose.filter(([, name]) => name === 'Alex').map(([date]) => date ?? '');
    // Here 4 and a bit of the 7 days, so about 5 thirteenths of the 7.
    expect([2, 3]).toContain(alexs.length);
    expect(alexs.every((date) => date <= '2026-10-15')).toBe(true);
  });

  it('gives a member nothing in a week they aren’t here at all', async () => {
    const h = await plannedHousehold(db);
    const weekOn = { ...everyOther, start: '2026-10-05', from: '00:00', toDay: 1, to: '00:00' };
    expect(await setPattern(h.adult, { member: h.alex, ...weekOn })).toEqual({ ok: true });
    const plan = await drafted(h);
    expect(plan.rows).toHaveLength(7);
    expect(new Set(plan.rows.map(({ member }) => member))).toEqual(new Set(['Robin']));
  });

  it('is drafted, shown and settled over a short time here that summer time moves', async () => {
    const h = await plannedHousehold(db);
    const night = { kind: 'days', days: [1, 7], from: '02:30', to: '03:15' };
    // Thursday 18 March 2027; the clocks go from 02:00 to 03:00 on Sunday 28 March.
    h.clock.advance({ hours: 161 * 24 });
    const week = '2027-03-22';
    await h.task('Dishes', 20, 'daily', week);
    expect(await previewPattern(h.adult, { member: h.alex, ...night })).toMatchObject({ ok: true });
    expect(await setPattern(h.adult, { member: h.alex, ...night })).toEqual({ ok: true });
    expect(await viewPattern(h.adult, { member: h.alex })).toMatchObject({ ok: true });
    expect(await viewAvailability(h.head)).toMatchObject({ ok: true });
    expect(await draftPlan(h.head, { week })).toMatchObject({ ok: true });
    expect(await publishPlan(h.scheduler, { week })).toMatchObject({ ok: true });
    h.clock.advance({ hours: 12 * 24 });
    expect(await settlePlanWeek(h.scheduler, { week })).toMatchObject({ ok: true, settled: true });
  });

  it('stays as it was made when a pattern changes; the next draft follows it', async () => {
    const h = await plannedHousehold(db);
    const before = await drafted(h);
    await setPattern(h.adult, { member: h.alex, ...everyOther, start: '2026-10-02', to: '09:00' });
    expect(await h.plan('2026-10-12')).toEqual(before);
  });
});
