import { invitations, members, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { recordingLogger } from '../testing';
import { closeHousehold } from './closing';
import { deleteExpiredInvitations } from './expired-invitations';

// Invitations go 7 days after they expire (ADR-0012 §5), on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const week = { hours: 7 * 24 };

/** Invites a new profile called `name` to `h`, with a link that works until `expiresAt`. */
const invited = (h: PlannedHousehold, name: string, expiresAt: Temporal.Instant) =>
  h.inIt(async (tx) => {
    const { householdId } = h;
    const [member] = await tx
      .insert(members)
      .values({ householdId, name, role: 'adult' })
      .returning({ id: members.id });
    if (!member) throw new Error('No member');
    await tx.insert(invitations).values({
      ...{ householdId, memberId: member.id, tokenHash: crypto.randomUUID() },
      expiresAt: new Date(expiresAt.epochMilliseconds),
    });
    return member.id;
  });

const left = async (h: PlannedHousehold) =>
  (await h.inIt((tx) => tx.select({ member: invitations.memberId }).from(invitations))).map(
    ({ member }) => member,
  );

describe('deleteExpiredInvitations (ADR-0012 §5)', () => {
  it('deletes those that expired 7 days ago, in every household, and keeps the rest', async () => {
    const [ash, birch] = [await plannedHousehold(db), await plannedHousehold(db)];
    const now = ash.clock.now();
    const before = now.subtract(week);
    await invited(ash, 'Sam', before);
    const later = await invited(ash, 'Kim', before.add({ seconds: 1 }));
    const works = await invited(ash, 'Lou', now.add(week));
    await invited(birch, 'Noa', before);
    await birch.inIt((tx) => closeHousehold(tx, now, null));

    const work = { db, clock: ash.clock, logger: recordingLogger() };
    expect(await deleteExpiredInvitations(work)).toBe(2);
    expect((await left(ash)).sort()).toEqual([later, works].sort());
    expect(await left(birch)).toEqual([]);
    expect(await deleteExpiredInvitations(work)).toBe(0);
  });
});
