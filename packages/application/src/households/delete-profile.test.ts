import {
  absences,
  activityLog,
  inHousehold,
  ledgerEntries,
  members,
  parentalConsents,
  profileGuardians,
  taskConstraints,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { viewPlan } from '../plans/view-plan';
import { householdActivity } from './activity';
import { deleteProfile, profileToDelete } from './delete-profile';
import { viewHousehold, type HouseholdContext } from './membership';
import { removeMember } from './remove-member';

// Heads deleting a profile without an account (ADR-0012 §2, §5, §6, with their clarifications), on
// a real database (TEST-11) with a clock the tests set (TEST-2).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// The household's clock reads Thursday 8 October 2026, 10:00 in Brussels; weeks start on Mondays.
const thisWeek = '2026-10-05';

const recently = (context: HouseholdContext, recentSignIn = true) => ({
  ...context,
  recentSignIn,
});

const row = async (h: PlannedHousehold, id: string) => {
  const [found] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, id)));
  return found;
};

/** Adds Kim, a child of ten without an account, with Robin as guardian and Robin's consent. */
const addKim = async (h: PlannedHousehold) => {
  const accountId = (await row(h, h.robin))?.accountId;
  if (!accountId) throw new Error('No account');
  return h.inIt(async (tx) => {
    const { householdId } = h;
    const [kim] = await tx
      .insert(members)
      .values({
        householdId,
        name: 'Kim',
        role: 'child',
        birthDate: '2016-03-01',
        joinedAt: new Date('2026-09-01T00:00:00Z'),
      })
      .returning({ id: members.id });
    if (!kim) throw new Error('No Kim');
    await tx.insert(profileGuardians).values({ householdId, memberId: kim.id, accountId });
    await tx.insert(parentalConsents).values({
      householdId,
      memberId: kim.id,
      givenBy: accountId,
      givenAt: new Date('2026-09-01T10:00:00Z'),
      text: 'I consent.',
      language: 'en',
    });
    return kim.id;
  });
};

/** Robin, Alex and Kim, with this week's plan published, dishes every day from Monday. */
const started = async () => {
  const h = await plannedHousehold(db, { started: thisWeek, startedNow: true });
  const kim = await addKim(h);
  h.clock.advance({ hours: -3 * 24 });
  await h.task('Dishes', 100, 'daily', thisWeek);
  await draftPlan(h.head, { week: thisWeek });
  const plan = await h.plan(thisWeek);
  await publishPlan(h.head, { week: thisWeek, version: plan?.version });
  h.clock.advance({ hours: 3 * 24 });
  return { ...h, kim };
};

/** Every value stored in the household that has `text` in it, by table and column. */
const storedWith = (h: PlannedHousehold, text: string) =>
  h.inIt(async (tx) => {
    const found: string[] = [];
    for (const [name, table] of Object.entries({ members, activityLog, parentalConsents })) {
      for (const stored of await tx.select().from(table)) {
        for (const [column, value] of Object.entries(stored)) {
          if (JSON.stringify(value)?.includes(text)) found.push(`${name}.${column}`);
        }
      }
    }
    return found;
  });

describe('deleteProfile (ADR-0012 §6)', () => {
  it('deletes all of a profile with no history, and detaches its consent for its year', async () => {
    const h = await plannedHousehold(db, { started: null });
    const kim = await addKim(h);
    expect(await deleteProfile(recently(h.head), { member: kim })).toEqual({ ok: true });
    expect(await row(h, kim)).toBeUndefined();
    expect(await h.inIt((tx) => tx.select().from(profileGuardians))).toEqual([]);
    expect(await h.inIt((tx) => tx.select().from(parentalConsents))).toMatchObject([
      {
        householdId: h.householdId,
        memberId: null,
        childName: 'Kim',
        childBirthDate: '2016-03-01',
        profileDeletedAt: new Date('2026-10-08T08:00:00Z'),
        givenAt: new Date('2026-09-01T10:00:00Z'),
        text: 'I consent.',
        language: 'en',
      },
    ]);
    // Not logged before the start (ADR-0018 §5).
    expect(await h.inIt((tx) => tx.select().from(activityLog))).toEqual([]);
  });

  it('keeps only a nameless record of one the others’ balances depend on (ADR-0002 §7)', async () => {
    const h = await started();
    const task = await h.task('Bins', 10, 'weekly', '2026-10-12');
    await h.inIt((tx) =>
      tx
        .insert(taskConstraints)
        .values({
          householdId: h.householdId,
          taskId: task,
          memberId: h.kim,
          constraint: 'excluded',
        }),
    );
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    expect(await row(h, h.kim)).toMatchObject({
      name: '',
      role: 'adult',
      birthDate: null,
      accountId: null,
      sharePercent: null,
      showsName: false,
      leftAt: new Date('2026-10-08T08:00:00Z'),
    });
    expect(await h.inIt((tx) => tx.select().from(profileGuardians))).toEqual([]);
    expect(await h.inIt((tx) => tx.select().from(taskConstraints))).toEqual([]);
    // The name and birth date are left in the detached consent record alone.
    expect(await storedWith(h, 'Kim')).toEqual(['parentalConsents.childName']);
    expect(await storedWith(h, '2016-03-01')).toEqual(['parentalConsents.childBirthDate']);
  });

  it('shows them as a former member, whose open work goes to the others, and logs it', async () => {
    const h = await started();
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    const plan = await viewPlan(h.head);
    expect(JSON.stringify(plan)).not.toContain('Kim');
    const household = await viewHousehold(h.head);
    expect(JSON.stringify(household)).not.toContain('Kim');
    const log = await householdActivity(h.adult);
    expect(log.ok && log.entries.map((e) => [e.action, e.actor, e.subject])).toEqual([
      ['member.removed', 'Robin', null],
    ]);
  });

  it('settles the week as if they had only been removed (ADR-0005 §4)', async () => {
    const settledAfter = async (end: typeof deleteProfile) => {
      const h = await started();
      expect(await end(recently(h.head), { member: h.kim })).toEqual({ ok: true });
      h.clock.advance({ hours: 5 * 24 });
      expect(await settlePlanWeek(h.scheduler, { week: thisWeek })).toMatchObject({
        settled: true,
      });
      const entries = await h.inIt((tx) =>
        tx
          .select({ member: ledgerEntries.memberId, change: ledgerEntries.change })
          .from(ledgerEntries)
          .where(eq(ledgerEntries.kind, 'settlement')),
      );
      const change = (id: string) => entries.find(({ member }) => member === id)?.change ?? NaN;
      return [change(h.robin), change(h.alex), change(h.kim)];
    };
    const removed = await settledAfter(removeMember);
    const deleted = await settledAfter(deleteProfile);
    expect(Math.abs(removed[2] ?? 0)).toBeGreaterThan(10);
    // The share is kept in whole percent, so to a minute or two.
    for (const [i, change] of removed.entries()) {
      expect(Math.abs((deleted[i] ?? NaN) - change)).toBeLessThan(2);
    }
  });

  it('takes the absences of the days to come along', async () => {
    const h = await started();
    await h.inIt((tx) =>
      tx.insert(absences).values({
        householdId: h.householdId,
        memberId: h.kim,
        firstDay: '2026-10-20',
        lastDay: '2026-10-22',
      }),
    );
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    expect(await h.inIt((tx) => tx.select().from(absences))).toEqual([]);
  });

  it('needs a recent sign-in, and changes nothing without one (ADR-0010 §6)', async () => {
    const h = await started();
    expect(await deleteProfile(recently(h.head, false), { member: h.kim })).toEqual({
      ok: false,
      error: 'not-recent',
    });
    expect(await row(h, h.kim)).toMatchObject({ name: 'Kim', leftAt: null });
    expect(await h.inIt((tx) => tx.select().from(parentalConsents))).toMatchObject([
      { memberId: h.kim, childName: null },
    ]);
  });

  it('is for heads with two factors, on a profile without an account (TEST-4)', async () => {
    const h = await started();
    const single = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    for (const [context, member] of [
      [h.adult, h.kim],
      [single, h.kim],
      [h.head, h.alex],
      [h.head, h.robin],
    ] as const) {
      expect(await deleteProfile(recently(context), { member })).toEqual({
        ok: false,
        error: 'not-allowed',
      });
      expect(await profileToDelete(recently(context), { member })).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
  });

  it('finds no profile of another household, nor one deleted already (ADR-0017 §2, TEST-4)', async () => {
    const h = await started();
    const other = await started();
    for (const member of [other.kim, 'Kim']) {
      expect(await deleteProfile(recently(h.head), { member })).toEqual({
        ok: false,
        error: 'not-found',
      });
    }
    expect(await row(other, other.kim)).toMatchObject({ name: 'Kim', leftAt: null });
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({ ok: true });
    expect(await deleteProfile(recently(h.head), { member: h.kim })).toEqual({
      ok: false,
      error: 'not-found',
    });
    // The detached consent stays inside its household (SEC-14).
    expect(
      await inHousehold(db, other.householdId, (tx) =>
        tx.select({ child: parentalConsents.childName }).from(parentalConsents),
      ),
    ).toEqual([{ child: null }]);
  });
});

describe('profileToDelete (ADR-0012 §6)', () => {
  it('gives whose profile it is, whether a consent is kept, and whether to confirm first', async () => {
    const h = await started();
    expect(await profileToDelete(recently(h.head), { member: h.kim })).toEqual({
      ok: true,
      household: 'Ash Lane',
      name: 'Kim',
      consent: true,
      confirm: false,
    });
    expect(await profileToDelete(recently(h.head, false), { member: h.kim })).toMatchObject({
      confirm: true,
    });
  });
});
