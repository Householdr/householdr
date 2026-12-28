import {
  activityLog,
  invitations,
  ledgerEntries,
  members,
  parentalConsents,
  profileGuardians,
  shareChanges,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { changeShare, householdShares } from '../shares/shares';
import { householdActivity } from './activity';
import { correctProfile, profileToCorrect } from './correct-profile';
import { viewHousehold, type HouseholdContext } from './membership';
import { removeMember } from './remove-member';

// Correcting a profile (ADR-0012 §6), on a real database (TEST-11) with a clock the tests set
// (TEST-2).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// The household's clock reads Thursday 8 October 2026, 10:00 in Brussels; weeks start on Mondays.
const thisWeek = '2026-10-05';
const nextWeek = '2026-10-12';

const consentText = { text: 'I agree to them using Householdr.', language: 'en' };

type Sent = Omit<Parameters<typeof correctProfile>[1], 'member'>;

/** Corrects `member` as `context`, from version 1, with nothing sent but `sent`. */
const correct = (context: HouseholdContext, member: string, sent: Partial<Sent>) =>
  correctProfile(
    { ...context, consentText },
    {
      member,
      name: undefined,
      role: undefined,
      birthDate: undefined,
      consent: undefined,
      version: 1,
      ...sent,
    },
  );

/** Adds a member without an account unless said: an adult, or a child born `birthDate`. */
const profile = async (
  h: PlannedHousehold,
  name: string,
  { birthDate, accountId }: { birthDate?: string; accountId?: string } = {},
) => {
  const [added] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({
        householdId: h.householdId,
        name,
        role: birthDate ? 'child' : 'adult',
        birthDate,
        accountId,
        joinedAt: new Date('2026-10-01T00:00:00Z'),
      })
      .returning({ id: members.id }),
  );
  if (!added) throw new Error('No profile');
  return added.id;
};

/** A member's name, role, birth date and version, as stored. */
const stored = async (h: PlannedHousehold, id: string) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({
        name: members.name,
        role: members.role,
        birthDate: members.birthDate,
        version: members.version,
      })
      .from(members)
      .where(eq(members.id, id)),
  );
  return row;
};

const accountOf = async (h: PlannedHousehold, id: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ accountId: members.accountId }).from(members).where(eq(members.id, id)),
  );
  if (!row?.accountId) throw new Error('No account');
  return row.accountId;
};

const guardiansOf = (h: PlannedHousehold, id: string) =>
  h.inIt((tx) =>
    tx
      .select({ accountId: profileGuardians.accountId })
      .from(profileGuardians)
      .where(eq(profileGuardians.memberId, id)),
  );
const consentsOf = (h: PlannedHousehold, id: string) =>
  h.inIt((tx) =>
    tx
      .select({
        givenBy: parentalConsents.givenBy,
        givenAt: parentalConsents.givenAt,
        text: parentalConsents.text,
        language: parentalConsents.language,
      })
      .from(parentalConsents)
      .where(eq(parentalConsents.memberId, id)),
  );

const notAllowed = { ok: false, error: 'not-allowed' };
const notFound = { ok: false, error: 'not-found' };

describe('correcting your own name (ADR-0012 §6)', () => {
  it('is for every member, changes only the name, and isn’t logged', async () => {
    const h = await plannedHousehold(db);
    expect(
      await correct(h.adult, h.alex, { name: '  Alexis ', role: 'child', birthDate: '2016-03-01' }),
    ).toEqual({ ok: true });
    expect(await stored(h, h.alex)).toEqual({
      name: 'Alexis',
      role: 'adult',
      birthDate: null,
      version: 2,
    });
    expect(await correct(h.head, h.robin, { name: 'Rob' })).toEqual({ ok: true });
    expect(await stored(h, h.robin)).toMatchObject({ name: 'Rob', role: 'head' });
    expect(await h.inIt((tx) => tx.select().from(activityLog))).toEqual([]);
  });

  it('refuses no name, and one over 100 characters', async () => {
    const h = await plannedHousehold(db);
    for (const name of ['  ', 'a'.repeat(101), undefined]) {
      expect(await correct(h.adult, h.alex, { name })).toEqual({
        ok: false,
        error: 'invalid',
        problems: ['name'],
      });
    }
  });

  it('is a child’s with an account too, who keeps their birth date to themselves', async () => {
    const h = await plannedHousehold(db);
    const birthDate = '2011-03-01';
    await h.inIt((tx) =>
      tx.update(members).set({ role: 'child', birthDate }).where(eq(members.id, h.alex)),
    );
    const child = { ...h.adult, member: { ...h.adult.member, role: 'child' as const } };
    expect(await profileToCorrect(child, { member: h.alex })).toEqual({
      ok: true,
      household: 'Ash Lane',
      profile: { name: 'Alex', role: 'child', birthDate: null, version: 1 },
      details: false,
      own: true,
      deletable: false,
      ...{ guarded: false, asked: false },
    });
    expect(
      await correct(child, h.alex, { name: 'Lex', role: 'adult', birthDate: '2001-01-01' }),
    ).toEqual({ ok: true });
    expect(await stored(h, h.alex)).toMatchObject({ name: 'Lex', role: 'child', birthDate });
  });
});

describe('a head correcting a profile (ADR-0012 §6)', () => {
  it('corrects the name and birth date of a child without an account, and logs that they did', async () => {
    const h = await plannedHousehold(db);
    const kim = await profile(h, 'Kim', { birthDate: '2016-03-01' });
    expect(await profileToCorrect(h.head, { member: kim })).toEqual({
      ok: true,
      household: 'Ash Lane',
      profile: { name: 'Kim', role: 'child', birthDate: '2016-03-01', version: 1 },
      details: true,
      own: false,
      deletable: true,
      ...{ guarded: false, asked: false },
    });
    expect(
      await correct(h.head, kim, { name: 'Kimi', role: 'child', birthDate: '2015-03-01' }),
    ).toEqual({ ok: true });
    expect(await stored(h, kim)).toEqual({
      name: 'Kimi',
      role: 'child',
      birthDate: '2015-03-01',
      version: 2,
    });
    // No new consent: the child was one already.
    expect(await consentsOf(h, kim)).toEqual([]);
    const log = await householdActivity(h.adult);
    expect(log.ok && log.entries.map((e) => [e.action, e.actor, e.subject])).toEqual([
      ['profile.corrected', 'Robin', 'Kimi'],
    ]);
  });

  it('changes and logs nothing when nothing is corrected, nor logs before the start', async () => {
    const h = await plannedHousehold(db);
    const sam = await profile(h, 'Sam');
    expect(await correct(h.head, sam, { name: 'Sam', role: 'adult' })).toEqual({ ok: true });
    expect(await stored(h, sam)).toMatchObject({ version: 1 });
    expect(await h.inIt((tx) => tx.select().from(activityLog))).toEqual([]);

    const setup = await plannedHousehold(db, { started: null });
    const lee = await profile(setup, 'Lee');
    expect(await correct(setup.head, lee, { name: 'Leigh', role: 'adult' })).toEqual({ ok: true });
    expect(await stored(setup, lee)).toMatchObject({ name: 'Leigh' });
    expect(await setup.inIt((tx) => tx.select().from(activityLog))).toEqual([]);
  });

  it('makes an adult a child only with a birth date and consent, as adding one (ADR-0010 §9)', async () => {
    const h = await plannedHousehold(db);
    const sam = await profile(h, 'Sam');
    await h.inIt((tx) =>
      tx.insert(invitations).values({
        householdId: h.householdId,
        memberId: sam,
        tokenHash: `hash-${sam}`,
        expiresAt: new Date('2026-10-15T10:00:00Z'),
      }),
    );
    expect(await correct(h.head, sam, { name: 'Sam', role: 'child' })).toEqual({
      ok: false,
      error: 'invalid',
      problems: ['birthDate', 'consent'],
    });
    expect(await stored(h, sam)).toMatchObject({ role: 'adult', version: 1 });
    expect(
      await correct(h.head, sam, {
        name: 'Sam',
        role: 'child',
        birthDate: '2016-03-01',
        consent: true,
      }),
    ).toEqual({ ok: true });
    expect(await stored(h, sam)).toMatchObject({ role: 'child', birthDate: '2016-03-01' });
    const robin = await accountOf(h, h.robin);
    expect(await guardiansOf(h, sam)).toEqual([{ accountId: robin }]);
    expect(await consentsOf(h, sam)).toEqual([
      { givenBy: robin, givenAt: new Date('2026-10-08T08:00:00Z'), ...consentText },
    ]);
    // Only adults are invited (ADR-0010 §5).
    expect(await h.inIt((tx) => tx.select().from(invitations))).toEqual([]);
  });

  it('makes a child an adult without a birth date or guardians, and the head who makes them a child again their guardian (ADR-0029)', async () => {
    const h = await plannedHousehold(db);
    // 18 today.
    const kim = await profile(h, 'Kim', { birthDate: '2008-10-08' });
    // Alex is Kim's guardian, not Robin, the head.
    const alex = await accountOf(h, h.alex);
    await h.inIt((tx) =>
      tx
        .insert(profileGuardians)
        .values({ householdId: h.householdId, memberId: kim, accountId: alex }),
    );
    expect(await correct(h.head, kim, { name: 'Kim', role: 'adult' })).toEqual({ ok: true });
    expect(await stored(h, kim)).toMatchObject({ role: 'adult', birthDate: null });
    expect(await guardiansOf(h, kim)).toEqual([]);
    const back = { name: 'Kim', role: 'child', birthDate: '2016-03-01', consent: true, version: 2 };
    expect(await correct(h.head, kim, back)).toEqual({ ok: true });
    expect(await guardiansOf(h, kim)).toEqual([{ accountId: await accountOf(h, h.robin) }]);
  });

  it('never makes a child an adult while the birth date kept, and any sent, says under 18 (§6, clarification)', async () => {
    const h = await plannedHousehold(db);
    // 18 tomorrow.
    const kim = await profile(h, 'Kim', { birthDate: '2008-10-09' });
    const adult = { name: 'Kimi', role: 'adult' };
    for (const sent of [adult, { ...adult, birthDate: '2010-03-01' }]) {
      expect(await correct(h.head, kim, sent)).toEqual({
        ok: false,
        error: 'invalid',
        problems: ['underAge'],
      });
    }
    expect(await stored(h, kim)).toEqual({
      name: 'Kim',
      role: 'child',
      birthDate: '2008-10-09',
      version: 1,
    });
    expect(await h.inIt((tx) => tx.select().from(activityLog))).toEqual([]);
    h.clock.advance({ hours: 24 });
    expect(await correct(h.head, kim, adult)).toEqual({ ok: true });
    expect(await stored(h, kim)).toMatchObject({ role: 'adult', birthDate: null });
  });

  it('refuses a role that isn’t adult or child, and a birth date that isn’t a child’s', async () => {
    const h = await plannedHousehold(db);
    const kim = await profile(h, 'Kim', { birthDate: '2016-03-01' });
    const refused = async (sent: Partial<Sent>) => {
      const result = await correct(h.head, kim, { name: 'Kim', role: 'child', ...sent });
      return !result.ok && result.error === 'invalid' ? result.problems : result;
    };
    expect(await refused({ role: 'head' })).toEqual(['role']);
    expect(await refused({ role: '' })).toEqual(['role']);
    expect(await refused({ birthDate: '' })).toEqual(['birthDate']);
    expect(await refused({ birthDate: '2016-02-30' })).toEqual(['birthDate']);
    expect(await refused({ birthDate: '2026-10-09' })).toEqual(['birthDate']);
    expect(await refused({ birthDate: '2008-10-09' })).toEqual({ ok: true });
    // 18 today: an adult already isn't made a child with it.
    const sam = await profile(h, 'Sam');
    const sent = { name: 'Sam', role: 'child', birthDate: '2008-10-08', consent: true };
    expect(await correct(h.head, sam, sent)).toMatchObject({ problems: ['adult'] });
  });

  it('changes nothing of a child with an account, whose birth date is its guardians’', async () => {
    const h = await plannedHousehold(db);
    const birthDate = '2011-03-01';
    await h.inIt((tx) =>
      tx.update(members).set({ role: 'child', birthDate }).where(eq(members.id, h.alex)),
    );
    expect(await profileToCorrect(h.head, { member: h.alex })).toEqual(notAllowed);
    for (const role of ['adult', 'child']) {
      expect(await correct(h.head, h.alex, { name: 'Lex', role, birthDate })).toEqual(notAllowed);
    }
    expect(await stored(h, h.alex)).toEqual({ name: 'Alex', role: 'child', birthDate, version: 1 });
    const view = await viewHousehold(h.head);
    expect(view.ok && view.members.find(({ id }) => id === h.alex)?.correctable).toBe(false);
  });
});

describe('who corrects a profile (TEST-4)', () => {
  it('is never anyone but a head with two factors, and never an adult’s with an account', async () => {
    const h = await plannedHousehold(db);
    const sam = await profile(h, 'Sam');
    const kim = await profile(h, 'Kim', { birthDate: '2016-03-01' });
    const pendingHead = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    const child = { ...h.adult, member: { ...h.adult.member, role: 'child' as const } };
    for (const [context, member] of [
      [h.adult, sam],
      [h.adult, kim],
      [h.adult, h.robin],
      [child, sam],
      [pendingHead, sam],
      [pendingHead, kim],
      // Nobody makes an adult with an account a child (ADR-0012 §6).
      [h.head, h.alex],
    ] as const) {
      const before = await stored(h, member);
      const sent = { name: 'X', role: 'child', birthDate: '2016-03-01', consent: true };
      expect(await correct(context, member, sent)).toEqual(notAllowed);
      expect(await profileToCorrect(context, { member })).toEqual(notAllowed);
      expect(await stored(h, member)).toEqual(before);
    }
  });

  it('finds no member of another household, no former member, and nothing that isn’t an id', async () => {
    const h = await plannedHousehold(db);
    const other = await plannedHousehold(db);
    const elsewhere = await profile(other, 'Sam');
    const kim = await profile(h, 'Kim', { birthDate: '2016-03-01' });
    // Kept as a former member, for the consent record.
    await h.inIt(async (tx) =>
      tx.insert(parentalConsents).values({
        householdId: h.householdId,
        memberId: kim,
        givenBy: await accountOf(h, h.robin),
        givenAt: new Date('2026-10-01T10:00:00Z'),
        ...consentText,
      }),
    );
    await removeMember({ ...h.head, recentSignIn: true }, { member: kim });
    expect(await stored(h, kim)).toBeDefined();
    for (const member of [elsewhere, other.alex, kim, 'Sam']) {
      expect(await correct(h.head, member, { name: 'X', role: 'adult' })).toEqual(notFound);
      expect(await profileToCorrect(h.head, { member })).toEqual(notFound);
    }
    expect(await stored(other, elsewhere)).toMatchObject({ name: 'Sam' });
  });
});

it('never overwrites a change made since the form was loaded (ADR-0019 §5)', async () => {
  const h = await plannedHousehold(db);
  const kim = await profile(h, 'Kim', { birthDate: '2016-03-01' });
  const sent = { role: 'child', birthDate: '2015-03-01' };
  expect(await correct(h.head, kim, { ...sent, name: 'Kimi' })).toEqual({ ok: true });
  expect(await correct(h.head, kim, { ...sent, name: 'Kimmy' })).toEqual({
    ok: false,
    error: 'conflict',
    current: { name: 'Kimi', role: 'child', birthDate: '2015-03-01', version: 2 },
  });
  expect(await stored(h, kim)).toMatchObject({ name: 'Kimi', version: 2 });
});

it('reports the conflict before anything the form couldn’t know (ADR-0019 §5)', async () => {
  const h = await plannedHousehold(db);
  // 18 today.
  const kim = await profile(h, 'Kim', { birthDate: '2008-10-08' });
  // Made an adult's on another device; this form still has a child, who needed no consent.
  expect(await correct(h.head, kim, { name: 'Kim', role: 'adult' })).toEqual({ ok: true });
  const sent = { name: 'Kimi', role: 'child', birthDate: '2016-03-01' };
  expect(await correct(h.head, kim, sent)).toEqual({
    ok: false,
    error: 'conflict',
    current: { name: 'Kim', role: 'adult', birthDate: null, version: 2 },
  });
  // Saved again from the profile now, it asks for the consent.
  expect(await correct(h.head, kim, { ...sent, version: 2 })).toEqual({
    ok: false,
    error: 'invalid',
    problems: ['consent'],
  });
  expect(await correct(h.head, kim, { ...sent, version: 2, consent: true })).toEqual({ ok: true });
});

describe('the share a corrected role and age give (ADR-0001 §4, ADR-0002 §1)', () => {
  /**
   * This week's plan published before it began, with Sam in it, as an adult or born `birthDate`. By
   * Thursday, Robin has done all of it, 700 points.
   */
  const published = async ({ share, birthDate }: { share?: number; birthDate?: string } = {}) => {
    const h = await plannedHousehold(db, { started: thisWeek });
    const sam = await profile(h, 'Sam', { birthDate });
    if (share !== undefined) await h.share(sam, share);
    h.clock.advance({ hours: -5 * 24 });
    await h.task('Dishes', 100, 'daily', thisWeek);
    await draftPlan(h.scheduler, { week: thisWeek });
    await publishPlan(h.scheduler, { week: thisWeek });
    h.clock.advance({ hours: 5 * 24 });
    await h.doEverything(thisWeek);
    return { ...h, sam };
  };
  /** What this week changes each balance by, once it is over. */
  const settled = async (h: PlannedHousehold) => {
    h.clock.advance({ hours: 5 * 24 });
    expect(await settlePlanWeek(h.scheduler, { week: thisWeek })).toEqual({
      ok: true,
      settled: true,
    });
    const rows = await h.inIt((tx) =>
      tx
        .select({ name: members.name, change: ledgerEntries.change })
        .from(ledgerEntries)
        .innerJoin(members, eq(members.id, ledgerEntries.memberId)),
    );
    return Object.fromEntries(rows.map(({ name, change }) => [name, change]));
  };
  const child = { name: 'Sam', role: 'child', birthDate: '2016-03-01', consent: true };
  /** The shares kept for Sam, by the week they apply from. */
  const sharesKept = (h: PlannedHousehold & { sam: string }) =>
    h.inIt((tx) =>
      tx
        .select({ fromWeek: shareChanges.fromWeek, percent: shareChanges.percent })
        .from(shareChanges)
        .where(eq(shareChanges.memberId, h.sam))
        .orderBy(shareChanges.fromWeek),
    );
  const percentNow = async (h: PlannedHousehold, id: string) => {
    const result = await householdShares(h.head);
    return result.ok ? result.shares.find((share) => share.id === id)?.percent : result;
  };

  it('counts from the next unpublished plan, never in a week already published', async () => {
    const h = await published();
    expect(await correct(h.head, h.sam, child)).toEqual({ ok: true });
    // 10 years old: 0.1 + 6 × 0.9 / 14.
    expect(await percentNow(h, h.sam)).toBe(49);
    const changes = await settled(h);
    // The three were adults with a full share as the plan was published: a third of 700 each.
    for (const name of ['Alex', 'Sam']) expect(changes[name]).toBeCloseTo(-700 / 3);
    expect(changes.Robin).toBeCloseTo((2 * 700) / 3);
    expect(await sharesKept(h)).toEqual([
      { fromWeek: thisWeek, percent: 100 },
      { fromWeek: nextWeek, percent: null },
    ]);
  });

  it('leaves every week not settled yet as it was, also one the scheduler missed', async () => {
    const h = await published();
    h.clock.advance({ hours: 5 * 24 });
    expect(await correct(h.head, h.sam, child)).toEqual({ ok: true });
    expect(await settlePlanWeek(h.scheduler, { week: thisWeek })).toMatchObject({ settled: true });
    const [sam] = await h.inIt((tx) =>
      tx
        .select({ change: ledgerEntries.change })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.memberId, h.sam)),
    );
    expect(sam?.change).toBeCloseTo(-700 / 3);
  });

  it('leaves a share a head set as it is', async () => {
    const h = await published({ share: 50 });
    expect(await correct(h.head, h.sam, child)).toEqual({ ok: true });
    expect(await percentNow(h, h.sam)).toBe(50);
    expect(await h.inIt((tx) => tx.select().from(shareChanges))).toEqual([]);
    expect((await settled(h)).Sam).toBeCloseTo(-700 / 5);
  });

  it('keeps a share set since for the weeks it applies to', async () => {
    const h = await published();
    expect(await changeShare(h.head, { member: h.sam, percent: 50, version: 1 })).toMatchObject({
      ok: true,
    });
    expect(await correct(h.head, h.sam, { ...child, version: 2 })).toEqual({ ok: true });
    expect(await percentNow(h, h.sam)).toBe(50);
    expect((await settled(h)).Sam).toBeCloseTo(-700 / 3);
  });
  it('keeps a child’s share when they are made an adult', async () => {
    // 18 this Wednesday, after the week began.
    const h = await published({ birthDate: '2008-10-07' });
    expect(await correct(h.head, h.sam, { name: 'Sam', role: 'adult' })).toEqual({ ok: true });
    expect(await percentNow(h, h.sam)).toBe(100);
    expect(await sharesKept(h)).toEqual([
      { fromWeek: thisWeek, percent: 94 },
      { fromWeek: nextWeek, percent: null },
    ]);
    expect((await settled(h)).Sam).toBeCloseTo((-700 * 94) / 294);
  });

  it('keeps the share of the age before when only the birth date is corrected, also none under 4', async () => {
    for (const [birthDate, percent] of [
      ['2016-03-01', 49],
      ['2024-03-01', 0],
    ] as const) {
      const h = await published({ birthDate });
      const older = { name: 'Sam', role: 'child', birthDate: '2012-03-01' };
      expect(await correct(h.head, h.sam, older)).toEqual({ ok: true });
      // 14 years old: 0.1 + 10 × 0.9 / 14.
      expect(await percentNow(h, h.sam)).toBe(74);
      expect(await sharesKept(h)).toEqual([
        { fromWeek: thisWeek, percent },
        { fromWeek: nextWeek, percent: null },
      ]);
      expect((await settled(h)).Sam).toBeCloseTo((-700 * percent) / (200 + percent));
    }
  });

  it('keeps it in both weeks when two published ones are still to be settled', async () => {
    const h = await published();
    await draftPlan(h.scheduler, { week: nextWeek });
    await publishPlan(h.scheduler, { week: nextWeek });
    expect(await correct(h.head, h.sam, child)).toEqual({ ok: true });
    expect(await sharesKept(h)).toEqual([
      { fromWeek: thisWeek, percent: 100 },
      { fromWeek: nextWeek, percent: 100 },
      { fromWeek: '2026-10-19', percent: null },
    ]);
  });

  it('keeps the first share, not the one in between, when corrected again in the same week', async () => {
    const h = await published();
    expect(await correct(h.head, h.sam, child)).toEqual({ ok: true });
    const again = { ...child, birthDate: '2012-03-01', version: 2 };
    expect(await correct(h.head, h.sam, again)).toEqual({ ok: true });
    expect(await percentNow(h, h.sam)).toBe(74);
    expect(await sharesKept(h)).toEqual([
      { fromWeek: thisWeek, percent: 100 },
      { fromWeek: nextWeek, percent: null },
    ]);
    expect((await settled(h)).Sam).toBeCloseTo(-700 / 3);
  });
});
