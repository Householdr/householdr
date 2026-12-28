import {
  accounts,
  activityLog,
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
import { recordingLogger } from '../testing';
import { deleteClosedHouseholds } from './closed-households';
import { closeHousehold } from './closing';
import { deleteFormerNames } from './former-names';
import { removeMember } from './remove-member';

// The names of former members nobody can show by name any more (ADR-0012 §5, clarification), on a
// real database (TEST-11). Deleting an account is tested in `delete-account.test.ts`.

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const leftAt = new Date('2026-10-07T08:00:00Z');

/** Adds a former member called `name` to `h`, who had an account that is gone, unless `other`. */
const former = async (
  h: PlannedHousehold,
  name: string,
  other: Partial<typeof members.$inferInsert> = {},
) => {
  const [row] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({
        ...{ householdId: h.householdId, name, role: 'adult', leftAt, hadAccount: true },
        ...other,
      })
      .returning({ id: members.id }),
  );
  if (!row) throw new Error('No member');
  return row.id;
};

const namesIn = async (h: PlannedHousehold) =>
  (await h.inIt((tx) => tx.select({ name: members.name }).from(members)))
    .map(({ name }) => name)
    .sort();

const work = (h: PlannedHousehold) => ({ db, clock: h.clock, logger: recordingLogger() });

describe('deleteFormerNames (ADR-0012 §5, clarification)', () => {
  it('deletes the names nobody can show any more, in every household, and keeps the others', async () => {
    const [ash, birch] = [await plannedHousehold(db), await plannedHousehold(db)];
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Pat', email: 'pat@example.org', culture: 'en-BE' })
      .returning({ id: accounts.id });
    await former(ash, 'Sam');
    await former(ash, 'Kim', { showsName: true });
    // Their account can still change the choice.
    await former(ash, 'Pat', { formerAccountId: account?.id });
    // A head can still delete the profile.
    await former(ash, 'Lou', { hadAccount: false });
    // Unlinked from their account, but still a member.
    await former(ash, 'Max', { leftAt: null });
    await former(birch, 'Noa');
    // Closed, but its heads can still restore it.
    await birch.inIt((tx) => closeHousehold(tx, birch.clock.now(), null));

    expect(await deleteFormerNames(work(ash))).toBe(2);
    expect(await namesIn(ash)).toEqual(['', 'Alex', 'Kim', 'Lou', 'Max', 'Pat', 'Robin']);
    expect(await namesIn(birch)).toEqual(['', 'Alex', 'Robin']);
    expect(await deleteFormerNames(work(ash))).toBe(0);
  });

  it('leaves a child’s name and birth date in their consent record only, whose year starts, and ends its guardianship', async () => {
    const h = await plannedHousehold(db);
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Bo', email: 'bo@example.org', culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!account) throw new Error('No account');
    const memberId = await former(h, 'Sam', { role: 'child', birthDate: '2016-03-01' });
    const { householdId } = h;
    // Guarded by the head who removed them.
    await h.inIt(async (tx) => {
      await tx.update(members).set({ accountId: account.id }).where(eq(members.id, h.robin));
      await tx.insert(activityLog).values({
        ...{ householdId, at: leftAt, actorId: h.robin, action: 'member.removed' },
        subjectId: memberId,
      });
    });
    await h.inIt((tx) =>
      tx.insert(profileGuardians).values({ householdId, memberId, accountId: account.id }),
    );
    await h.inIt((tx) =>
      tx.insert(parentalConsents).values({
        ...{ householdId, memberId, givenBy: account.id },
        ...{ givenAt: leftAt, text: 'I consent.', language: 'en' },
      }),
    );
    expect(await deleteFormerNames(work(h))).toBe(1);
    const consent = {
      memberId: null,
      childName: 'Sam',
      childBirthDate: '2016-03-01',
      profileDeletedAt: new Date(h.clock.now().epochMilliseconds),
    };
    const consents = () => h.inIt((tx) => tx.select().from(parentalConsents));
    expect(await consents()).toMatchObject([consent]);
    expect(await h.inIt((tx) => tx.select().from(profileGuardians))).toEqual([]);
    expect(
      await h.inIt((tx) => tx.select().from(members).where(eq(members.id, memberId))),
    ).toMatchObject([{ name: '', role: 'adult', birthDate: null, leftAt }]);
    // Nor does it keep the household from being deleted.
    await h.inIt((tx) => closeHousehold(tx, h.clock.now(), null));
    h.clock.advance({ hours: 14 * 24, seconds: 1 });
    await deleteClosedHouseholds(work(h));
    expect(await h.inIt((tx) => tx.select().from(members).where(eq(members.id, memberId)))).toEqual(
      [],
    );
    expect(await consents()).toMatchObject([consent]);
  });

  it('leaves it known that they were a head, which a closed household goes by (ADR-0012 §6)', async () => {
    const h = await plannedHousehold(db);
    const id = await former(h, 'Sam', { role: 'head' });
    expect(await deleteFormerNames(work(h))).toBe(1);
    expect(await h.inIt((tx) => tx.select().from(members).where(eq(members.id, id)))).toMatchObject(
      [{ name: '', role: 'head', leftAt }],
    );
  });

  it('settles the week a child was in with the share of their age (ADR-0002 §1)', async () => {
    const week = '2026-10-05';
    const h = await plannedHousehold(db, { started: week, startedNow: true });
    const kim = await former(h, 'Kim', {
      ...{ role: 'child', birthDate: '2016-03-01', leftAt: null },
      joinedAt: new Date('2026-09-01T00:00:00Z'),
    });
    h.clock.advance({ hours: -3 * 24 });
    await h.task('Dishes', 100, 'daily', week);
    await draftPlan(h.head, { week });
    await publishPlan(h.head, { week, version: (await h.plan(week))?.version });
    h.clock.advance({ hours: 3 * 24 });
    expect(await removeMember({ ...h.head, recentSignIn: true }, { member: kim })).toEqual({
      ok: true,
    });
    expect(await deleteFormerNames(work(h))).toBe(1);
    await h.doEverything(week);
    h.clock.advance({ hours: 5 * 24 });
    await settlePlanWeek(h.scheduler, { week });
    const entries = await h.inIt((tx) => tx.select().from(ledgerEntries));
    // A child of ten has 49%, for the 82 of the week's 168 hours Kim was there.
    const hours = 82 * 0.49;
    expect(entries.find(({ memberId }) => memberId === kim)?.change).toBeCloseTo(
      (-700 * hours) / (168 + 168 + hours),
      6,
    );
    // Which tells their age no longer than that.
    expect(await h.inIt((tx) => tx.select().from(shareChanges))).toEqual([]);
  });
});
