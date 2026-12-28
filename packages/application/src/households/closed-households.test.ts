import {
  activityLog,
  areas,
  assignments,
  comparisons,
  completions,
  feedback,
  headProposals,
  households,
  inHousehold,
  invitations,
  ledgerEntries,
  members,
  notifications,
  occurrences,
  parentalConsents,
  profileGuardians,
  shareChanges,
  swaps,
  taskConstraints,
  unavailabilities,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountExport } from '../accounts/export-account';
import { completeOccurrence } from '../completions/complete-occurrence';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { lockWaits, recordingLogger } from '../testing';
import { deleteClosedHouseholds } from './closed-households';
import { deleteExpiredConsents } from './expired-consents';
import { leaveHousehold } from './leave';

// A household is deleted 14 days after it closed (ADR-0012 §6, ADR-0018 §2, clarifications), on a
// real database (TEST-11) with fixed dates (TEST-2).

let db: Database;
let owner: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, owner, close } = await testDatabase());
});
afterAll(() => close());

const at = (moment: string) => ({
  db,
  clock: { now: () => Temporal.Instant.from(moment) },
  logger: recordingLogger(),
});

/** Alex leaves, and then Robin, the last adult with an account, which closes the household. */
const closed = async (h: PlannedHousehold) => {
  expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
  const last = await leaveHousehold(h.head, { shownAs: 'name', expected: 'closes' });
  expect(last).toEqual({ ok: true, closed: true });
  return h;
};
// The households here close on Thursday 8 October 2026 at 08:00 UTC, so their 14 days end then.
const daysOver = '2026-10-22T08:00:00Z';
const justAfter = '2026-10-22T08:00:01Z';

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ id: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.id) throw new Error('No account');
  return row.id;
};

/** Adds a child called `name` to `h`, with Robin's consent, and returns their profile's id. */
const addChild = async (h: PlannedHousehold, name: string) => {
  const givenBy = await accountOf(h, h.robin);
  return h.inIt(async (tx) => {
    const { householdId } = h;
    const [child] = await tx
      .insert(members)
      .values({ householdId, name, role: 'child', birthDate: '2016-03-01' })
      .returning({ id: members.id });
    if (!child) throw new Error('No child');
    await tx.insert(parentalConsents).values({
      ...{ householdId, memberId: child.id, givenBy },
      ...{ givenAt: new Date('2026-10-01T10:00:00Z'), text: 'I consent.', language: 'en' },
    });
    return child.id;
  });
};

const exists = async (h: PlannedHousehold) =>
  (await h.inIt((tx) => tx.select({ id: households.id }).from(households))).length > 0;

const consentsOf = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx
      .select({
        member: parentalConsents.memberId,
        name: parentalConsents.childName,
        birthDate: parentalConsents.childBirthDate,
        deletedAt: parentalConsents.profileDeletedAt,
      })
      .from(parentalConsents)
      .orderBy(parentalConsents.childName),
  );

/** How many rows each table with a `household_id` holds of household `id`, past row-level security. */
const rowsOf = async (id: string) => {
  const { rows: tables } = await owner.execute<{ name: string }>(sql`
    select table_name as name from information_schema.columns
    where table_schema = 'public' and column_name = 'household_id'`);
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const { rows } = await owner.execute<{ count: number }>(
      sql`select count(*)::int as count from ${sql.identifier(name)} where household_id = ${id}`,
    );
    counts[name] = rows[0]?.count ?? 0;
  }
  return counts;
};

/** A closed household with something in every table: Kim, without an account, and Lou, a child. */
const full = async () => {
  const week = '2026-10-05';
  const h = await plannedHousehold(db, { started: week, startedNow: true });
  const { householdId } = h;
  const accountId = await accountOf(h, h.robin);
  const lou = await addChild(h, 'Lou');
  const dishes = await h.task('Dishes', 20, 'daily', '2026-10-08');
  const windows = await h.task('Windows', 45, 'weekly', '2026-10-09');
  await draftPlan(h.head, { week });
  const plan = await h.plan(week);
  expect(await publishPlan(h.head, { week, version: plan?.version })).toMatchObject({ ok: true });
  const done = await completeOccurrence(h.head, { occurrence: plan?.rows[0]?.occurrence });
  expect(done).toMatchObject({ ok: true });
  await h.away('2026-12-24', '2026-12-26');
  await closed(h);
  const [kim] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({ householdId, name: 'Kim', role: 'adult' })
      .returning({ id: members.id }),
  );
  if (!kim) throw new Error('No Kim');
  const own = { householdId, memberId: kim.id };
  const then = new Date('2026-10-08T08:00:00Z');
  await h.absent(kim.id, '2026-10-20', '2026-10-21');
  const evening = Temporal.PlainTime.from('18:00');
  await h.usually(
    kim.id,
    { kind: 'week', fromDay: 5, from: evening, toDay: 7, to: evening },
    '2026-10-08',
  );
  await h.temporaryShare(kim.id, '2026-10-12', '2026-10-18', 50);
  await h.inIt(async (tx) => {
    const [give] = await tx.select({ id: assignments.id }).from(assignments);
    if (!give) throw new Error('No assignment');
    await tx.insert(areas).values({ householdId, name: 'Kitchen' });
    await tx.insert(invitations).values({ ...own, tokenHash: kim.id, expiresAt: then });
    await tx.insert(profileGuardians).values({ householdId, memberId: lou, accountId });
    await tx.insert(shareChanges).values({ ...own, fromWeek: '2026-10-12', percent: 60 });
    await tx
      .insert(unavailabilities)
      .values({ ...own, startsAt: then, endsAt: new Date('2026-10-08T22:00:00Z') });
    await tx.insert(taskConstraints).values({ ...own, taskId: windows, constraint: 'excluded' });
    await tx
      .insert(comparisons)
      .values({ ...own, harderTaskId: windows, easierTaskId: dishes, answeredAt: then });
    const [done] = await tx.select({ id: completions.id }).from(completions);
    await tx.insert(feedback).values({
      ...{ ...own, completionId: done?.id ?? '', answer: 'harder' as const },
      ...{ estimate: 0, answeredAt: then },
    });
    await tx
      .insert(ledgerEntries)
      .values({ ...own, kind: 'settlement', week, change: 12.5, at: then });
    await tx.insert(notifications).values({ ...own, kind: 'plan.published', week, at: then });
    const [swap] = await tx
      .insert(swaps)
      .values({
        ...{ householdId, fromMember: h.robin, toMember: kim.id, give: give.id },
        ...{ status: 'declined', proposedAt: then, answeredAt: then },
      })
      .returning({ id: swaps.id });
    if (!swap) throw new Error('No swap');
    // Those that name a swap or a member, and an occurrence listed for one, go too.
    await tx.insert(notifications).values([
      { ...own, kind: 'swap.proposed', week, swapId: swap.id, at: then },
      { ...own, kind: 'membership.ended', subjectId: h.alex, at: then },
    ]);
    await tx.update(occurrences).set({ listedTo: [kim.id] });
    await tx.insert(headProposals).values({ ...own, proposedBy: h.robin, stepsDown: false });
    await tx.insert(activityLog).values({
      ...{ householdId, at: then, actorId: h.robin, subjectId: kim.id, action: 'share.changed' },
    });
  });
  return { ...h, accountId, lou };
};

describe('deleteClosedHouseholds (ADR-0012 §6, ADR-0018 §2, clarifications)', () => {
  it('deletes a household once it has been closed for 14 days, and never an open one', async () => {
    const h = await closed(await plannedHousehold(db));
    const open = await plannedHousehold(db);
    await deleteClosedHouseholds(at(daysOver));
    expect(await exists(h)).toBe(true);
    await deleteClosedHouseholds(at(justAfter));
    expect(await exists(h)).toBe(false);
    expect(await exists(open)).toBe(true);
    // Again finds nothing more to do (CODE-19).
    await deleteClosedHouseholds(at(justAfter));
    await deleteClosedHouseholds(at('2046-10-22T08:00:00Z'));
    expect(await exists(open)).toBe(true);
  });

  it('leaves nothing of it but the consent records, and nothing of another household touched', async () => {
    const [h, other] = [await full(), await full()];
    await other.inIt((tx) =>
      tx.update(households).set({ closedAt: new Date('2026-10-09T08:00:00Z') }),
    );
    const before = await rowsOf(h.householdId);
    // Every table has something to delete, a new one too, so none can keep the household from going.
    expect(Object.keys(before).filter((table) => before[table] === 0)).toEqual([]);
    const others = await rowsOf(other.householdId);

    await deleteClosedHouseholds(at(justAfter));
    const after = await rowsOf(h.householdId);
    expect(Object.entries(after).filter(([, count]) => count > 0)).toEqual([
      ['parental_consents', 1],
    ]);
    expect(await exists(h)).toBe(false);
    expect(await exists(other)).toBe(true);
    expect(await rowsOf(other.householdId)).toEqual(others);
    expect((await consentsOf(other)).map(({ member }) => member)).toEqual([other.lou]);
    // The account isn't the household's. Its export goes on with the consent it gave, and nothing
    // else of it (SEC-12, ADR-0012 §6, clarification).
    const templateName = (template: string) => template;
    const file = await accountExport({ db, clock: h.clock, templateName }, h.accountId);
    expect(file?.households).toMatchObject([
      {
        ...{ name: null, memberships: [], guardianOf: [], consentsForMe: [] },
        consentsGiven: [{ child: { member: true } }],
      },
    ]);
  });

  it('keeps each child’s consent record, with their name and birth date, for its year', async () => {
    const h = await plannedHousehold(db);
    await addChild(h, 'Kim');
    const lou = await addChild(h, 'Lou');
    // Lou turned 18, which clears the birth date (ADR-0010 §7).
    await h.inIt((tx) =>
      tx.update(members).set({ role: 'adult', birthDate: null }).where(eq(members.id, lou)),
    );
    await closed(h);
    await deleteClosedHouseholds(at(justAfter));
    const deletedAt = new Date(justAfter);
    expect(await consentsOf(h)).toEqual([
      { member: null, name: 'Kim', birthDate: '2016-03-01', deletedAt },
      { member: null, name: 'Lou', birthDate: null, deletedAt },
    ]);
    // The year counts from the deletion, as the profiles were there until then (§5).
    await deleteExpiredConsents(at('2027-10-22T08:00:00Z'));
    expect(await consentsOf(h)).toHaveLength(2);
    await deleteExpiredConsents(at('2027-10-22T08:00:02Z'));
    expect(await consentsOf(h)).toEqual([]);
  });

  it('keeps the year of a record detached before', async () => {
    const h = await plannedHousehold(db);
    const givenBy = await accountOf(h, h.robin);
    const deletedAt = new Date('2026-09-01T08:00:00Z');
    await h.inIt((tx) =>
      tx.insert(parentalConsents).values({
        ...{ householdId: h.householdId, childName: 'Kim', profileDeletedAt: deletedAt, givenBy },
        ...{ givenAt: new Date('2026-08-01T10:00:00Z'), text: 'I consent.', language: 'en' },
      }),
    );
    await closed(h);
    await deleteClosedHouseholds(at(justAfter));
    expect(await exists(h)).toBe(false);
    expect(await consentsOf(h)).toMatchObject([{ name: 'Kim', deletedAt }]);
  });

  it('goes on to the others after an error in one, whose deletion it undoes, and fails at the end (CODE-3)', async () => {
    const all = [];
    for (let i = 0; i < 3; i++) {
      const h = await plannedHousehold(db);
      await addChild(h, 'Kim');
      all.push(await closed(h));
    }
    const [one, two, three] = all;
    if (!one || !two || !three) throw new Error('No households');
    // Whichever comes first, one that fails comes before another.
    const failing = [one.householdId, two.householdId];
    await owner.execute(
      sql.raw(`
        create function refuse_deletion() returns trigger language plpgsql as $$ begin
          if old.id in ('${failing.join("', '")}') then raise 'Not deleted.'; end if;
          return old;
        end $$;
        create trigger refuse_deletion before delete on households
          for each row execute function refuse_deletion();`),
    );
    const context = at(justAfter);
    try {
      await expect(deleteClosedHouseholds(context)).rejects.toThrow(
        /^closed-households\.failed: 2 of \d+ households$/,
      );
    } finally {
      await owner.execute(sql`drop function refuse_deletion cascade`);
    }
    expect(await exists(three)).toBe(false);
    for (const h of [one, two]) {
      expect(await exists(h)).toBe(true);
      // Its consent is still its child's.
      expect(await consentsOf(h)).toMatchObject([{ name: null, deletedAt: null }]);
    }
    // By the household's id, and nothing about anyone in it.
    const { lines } = context.logger;
    expect(lines).toHaveLength(2);
    expect(lines).toEqual(
      expect.arrayContaining(
        failing.map((household) => ({
          level: 'error',
          event: 'closed-households.failed',
          fields: { household },
        })),
      ),
    );
    // The next night deletes them.
    await deleteClosedHouseholds(at(justAfter));
    expect([await exists(one), await exists(two)]).toEqual([false, false]);
  });
});

describe('deleteClosedHouseholds at the same moment as something else (TEST-10)', () => {
  const blocked = (count: number) =>
    expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(count);

  it('leaves a household that is opened again, as it was', async () => {
    const h = await plannedHousehold(db);
    const kim = await addChild(h, 'Kim');
    await closed(h);
    let deleting!: Promise<void>;
    await h.inIt(async (tx) => {
      await tx.update(households).set({ closedAt: null });
      deleting = deleteClosedHouseholds(at(justAfter));
      await blocked(1);
    });
    await deleting;
    expect(await exists(h)).toBe(true);
    expect(await consentsOf(h)).toMatchObject([{ member: kim, name: null }]);
  });

  it('waits for what is being added to it, and keeps a consent among that', async () => {
    const h = await plannedHousehold(db);
    const givenBy = await accountOf(h, h.robin);
    await closed(h);
    const { householdId } = h;
    let deleting!: Promise<void>;
    await inHousehold(db, householdId, async (tx) => {
      const [kim] = await tx
        .insert(members)
        .values({ householdId, name: 'Kim', role: 'child', birthDate: '2016-03-01' })
        .returning({ id: members.id });
      if (!kim) throw new Error('No Kim');
      deleting = deleteClosedHouseholds(at(justAfter));
      await blocked(1);
      await tx.insert(parentalConsents).values({
        ...{ householdId, memberId: kim.id, givenBy, givenAt: new Date('2026-10-01T10:00:00Z') },
        ...{ text: 'I consent.', language: 'en' },
      });
    });
    await deleting;
    expect(await exists(h)).toBe(false);
    expect(await consentsOf(h)).toMatchObject([{ member: null, name: 'Kim' }]);
  });

  it('runs beside itself without an error, as two workers may (ADR-0008 §10)', async () => {
    const h = await plannedHousehold(db);
    await addChild(h, 'Kim');
    await closed(h);
    const contexts = [at(justAfter), at(justAfter)];
    let both!: Promise<unknown>;
    await h.inIt(async (tx) => {
      await tx.select().from(households).for('update');
      both = Promise.all(contexts.map(deleteClosedHouseholds));
      await blocked(2);
    });
    await both;
    expect(await exists(h)).toBe(false);
    expect(await consentsOf(h)).toHaveLength(1);
    expect(contexts.flatMap(({ logger }) => logger.lines)).toEqual([]);
  });
});
