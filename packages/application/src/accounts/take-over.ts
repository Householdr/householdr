import {
  accountGuardians,
  accountHouseholds,
  accounts,
  households,
  inHousehold,
  type Database,
  type Transaction,
} from '@householdr/db';
import { hasConsentAgeOn, householdDate } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import { keepPreferences } from '../notifications/preferences';
import { planningOf } from '../plans/planning';
import type { Clock } from '../ports';
import { canForOwnAccount } from './account';

// A child taking over their managed account (ADR-0010 §7): what it changes besides how the account
// signs in, which is the authentication package's.

/**
 * Whether `account` is a managed one that its child may take over now: from the consent age, the
 * highest of those of the countries their households are in, each on its own date (ADR-0010 §7, §9).
 * In no household, no country is known, so it is the highest there is.
 */
export async function mayTakeOver(
  { db, clock }: { db: Database | Transaction; clock: Clock },
  account: string,
): Promise<boolean> {
  if (!(await canForOwnAccount(db, account, 'account.takeOver'))) return false;
  const [child] = await db
    .select({ birthDate: accounts.birthDate })
    .from(accounts)
    .where(eq(accounts.id, account));
  if (!child?.birthDate) return false;
  const born = Temporal.PlainDate.from(child.birthDate);
  const ids = await accountHouseholds(db, account);
  if (ids.length === 0) return hasConsentAgeOn(born, householdDate(clock.now(), 'UTC'), '');
  for (const id of ids) {
    const [household] = await inHousehold(db, id, (tx) =>
      tx.select({ country: households.country, timeZone: households.timeZone }).from(households),
    );
    if (!household) throw new Error('The household of a member is gone.');
    const today = householdDate(clock.now(), household.timeZone);
    if (!hasConsentAgeOn(born, today, household.country)) return false;
  }
  return true;
}

/**
 * Locks the households `account` is in until `tx` ends, by id, before the account itself, as
 * everything that needs both does.
 */
export async function lockHouseholdsOf(tx: Transaction, account: string) {
  for (const id of (await accountHouseholds(tx, account)).toSorted()) {
    await inHousehold(tx, id, (own) => planningOf(own, { lock: true }));
  }
}

/** The guardians of the child's account `account`, by id (ADR-0010 §9). */
export async function guardiansOf(tx: Transaction, account: string): Promise<string[]> {
  const rows = await tx
    .select({ id: accountGuardians.guardianId })
    .from(accountGuardians)
    .where(eq(accountGuardians.childId, account));
  return rows.map(({ id }) => id);
}

/**
 * Ends the guardianship of managed account `account` inside `tx`, and gives the guardians it had
 * (ADR-0010 §7, clarification). They stay the guardians of the child's profiles (§10). What the
 * account gets notifications of stays as it was, now for the child to choose (ADR-0014 §3); the
 * consent records and the birth date stay too. Its caller holds the account, and then makes it the
 * child's own.
 */
export async function endGuardianship(tx: Transaction, account: string): Promise<string[]> {
  await keepPreferences(tx, account);
  const ended = await tx
    .delete(accountGuardians)
    .where(eq(accountGuardians.childId, account))
    .returning({ id: accountGuardians.guardianId });
  return ended.map(({ id }) => id);
}
