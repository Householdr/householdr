import {
  accounts,
  members,
  parentalConsents,
  profileGuardians,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { recordingLogger } from '../testing';
import { deleteClosedHouseholds } from './closed-households';
import { closeHousehold } from './closing';
import { deleteFormerNames } from './former-names';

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
    await birch.inIt((tx) => closeHousehold(tx, birch.clock.now()));

    expect(await deleteFormerNames(work(ash))).toBe(2);
    expect(await namesIn(ash)).toEqual(['', 'Alex', 'Kim', 'Lou', 'Max', 'Pat', 'Robin']);
    expect(await namesIn(birch)).toEqual(['', 'Alex', 'Robin']);
    expect(await deleteFormerNames(work(ash))).toBe(0);
  });

  it('leaves a child’s name in their consent record, whose year starts, and ends its guardianship', async () => {
    const h = await plannedHousehold(db);
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Bo', email: 'bo@example.org', culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!account) throw new Error('No account');
    const memberId = await former(h, 'Sam', { role: 'child', birthDate: '2016-03-01' });
    const { householdId } = h;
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
    // Nor does it keep the household from being deleted.
    await h.inIt((tx) => closeHousehold(tx, h.clock.now()));
    h.clock.advance({ hours: 14 * 24, seconds: 1 });
    await deleteClosedHouseholds(work(h));
    expect(await h.inIt((tx) => tx.select().from(members).where(eq(members.id, memberId)))).toEqual(
      [],
    );
    expect(await consents()).toMatchObject([consent]);
  });
});
