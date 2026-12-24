import {
  accounts,
  accountSuspended,
  households,
  inHousehold,
  members,
  type Database,
  type Jobs,
} from '@householdr/db';
import { householdDate } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import type { Clock } from '../ports';
import { closingOf, deletedAt, standsStillSince } from './closing';
import { isCurrentMember } from './former-members';

/** The e-mail that tells a member their household closed, for the worker to write (ADR-0035). */
export interface HouseholdClosedEmail {
  /** The address the account signs in with. */
  to: string;
  /** The account's culture, such as `nl-BE`, for how the day is written. */
  culture: string;
  household: string;
  /** The day it is deleted, in its own time zone. */
  deletionDay: string;
  /** Whether a head who agreed to delete it can still restore it (ADR-0012 §6). */
  restorable: boolean;
}

/**
 * What the e-mail of `job` says, if the member gets one now, a day after their household closed
 * (ADR-0035): it is still closed since that moment, and they are still in it, with an account that
 * isn't suspended and an address that was confirmed. It says neither who closed it nor why.
 */
export async function householdClosedEmail(
  { db, clock }: { db: Database; clock: Clock },
  { household, member, closedAt }: Jobs['household-closed-email'],
): Promise<HouseholdClosedEmail | null> {
  return inHousehold(db, household, async (tx) => {
    const closing = await closingOf(tx);
    if (closing?.closedAt.getTime() !== Date.parse(closedAt)) return null;
    const [told] = await tx
      .select({
        to: accounts.email,
        culture: accounts.culture,
        suspended: accountSuspended(accounts.id),
        household: households.name,
        timeZone: households.timeZone,
      })
      .from(members)
      .innerJoin(accounts, eq(accounts.id, members.accountId))
      .innerJoin(households, eq(households.id, members.householdId))
      .where(and(eq(members.id, member), isCurrentMember, eq(accounts.emailVerified, true)));
    if (!told || told.suspended) return null;
    const [agreed] = await tx
      .select({ id: members.id })
      .from(members)
      .where(and(eq(members.agreedToDelete, true), isCurrentMember))
      .limit(1);
    return {
      to: told.to,
      culture: told.culture,
      household: told.household,
      deletionDay: householdDate(deletedAt(closing, clock.now()), told.timeZone).toString(),
      // While its 14 days stand still, no such head can act.
      restorable: agreed !== undefined && !(await standsStillSince(tx, clock, closing)),
    };
  });
}
