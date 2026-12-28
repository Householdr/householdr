import {
  accountGuardians,
  accountHouseholds,
  accounts,
  guardianRequests,
  households,
  inHousehold,
  takeOvers,
  type Database,
  type Transaction,
} from '@householdr/db';
import { hasConsentAgeOn, householdDate } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import { keepPreferences } from '../notifications/preferences';
import { planningOf } from '../plans/planning';
import type { Clock } from '../ports';
import { canForOwnAccount } from './account';

// A child taking over their managed account (ADR-0010 §7): what it changes besides how the account
// signs in, which is the authentication package's.

/** Who takes a managed account over: a child from its guardians, or an adult whom nobody guards. */
export type TakingOver = 'child' | 'adult';

/**
 * Who `account` is a managed one of, if they may take it over now: a child from the consent age, the
 * highest of those of the countries their households are in, each on its own date (ADR-0010 §7, §9).
 * In no household, no country is known, so it is the highest there is. Someone who turned 18 always
 * may: the account has no birth date then.
 */
export async function mayTakeOver(
  { db, clock }: { db: Database | Transaction; clock: Clock },
  account: string,
): Promise<TakingOver | null> {
  if (!(await canForOwnAccount(db, account, 'account.takeOver'))) return null;
  const [child] = await db
    .select({ birthDate: accounts.birthDate })
    .from(accounts)
    .where(eq(accounts.id, account));
  if (!child) return null;
  if (child.birthDate === null) return 'adult';
  const born = Temporal.PlainDate.from(child.birthDate);
  const ids = await accountHouseholds(db, account);
  if (ids.length === 0) {
    return hasConsentAgeOn(born, householdDate(clock.now(), 'UTC'), '') ? 'child' : null;
  }
  for (const id of ids) {
    const [household] = await inHousehold(db, id, (tx) =>
      tx.select({ country: households.country, timeZone: households.timeZone }).from(households),
    );
    if (!household) throw new Error('The household of a member is gone.');
    const today = householdDate(clock.now(), household.timeZone);
    if (!hasConsentAgeOn(born, today, household.country)) return null;
  }
  return 'child';
}

/** How long taking a child's account over takes, from the moment they confirm their address (ADR-0043). */
export const takeOverTime = Temporal.Duration.from({ hours: 7 * 24 });

/** When a child who takes `account` over confirmed their address, or null while nobody does (ADR-0043). */
export async function takeOverStarted(
  db: Database | Transaction,
  account: string,
): Promise<Temporal.Instant | null> {
  const [open] = await db
    .select({ startedAt: takeOvers.startedAt })
    .from(takeOvers)
    .where(eq(takeOvers.accountId, account));
  return open ? Temporal.Instant.fromEpochMilliseconds(open.startedAt.getTime()) : null;
}

/** The day on which one that started at `started` takes effect, as `YYYY-MM-DD` in UTC. */
export const takeOverDay = (started: Temporal.Instant): string =>
  householdDate(started.add(takeOverTime), 'UTC').toString();

/**
 * The day on which `account` becomes the child's own, as `YYYY-MM-DD`, or null while they don't take
 * it over (ADR-0043 §1). Nobody is ever told the new address by this.
 */
export async function takesOverOn(db: Database, account: string): Promise<string | null> {
  const started = await takeOverStarted(db, account);
  return started && takeOverDay(started);
}

/** Whether the app still has to tell the child of `account` that it ended (ADR-0043 §4). */
export async function takeOverEnded(db: Database, account: string): Promise<boolean> {
  return (
    (await db.$count(accounts, and(eq(accounts.id, account), eq(accounts.takeOverEnded, true)))) > 0
  );
}

/** The child of `account`, which is their own, has seen that it ended. */
export async function sawTakeOverEnd({ db }: { db: Database }, account: string): Promise<void> {
  await db.update(accounts).set({ takeOverEnded: false }).where(eq(accounts.id, account));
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
export async function guardiansOf(db: Database | Transaction, account: string): Promise<string[]> {
  const rows = await db
    .select({ id: accountGuardians.guardianId })
    .from(accountGuardians)
    .where(eq(accountGuardians.childId, account));
  return rows.map(({ id }) => id);
}

/**
 * Ends the guardianship of managed account `account` inside `tx`, and gives the guardians it had
 * (ADR-0010 §7, clarification). They stay the guardians of the child's profiles (§10). What the
 * account gets notifications of stays as it was, now for the child to choose (ADR-0014 §3); the
 * consent records stay too. Its caller holds the account.
 */
export async function endGuardianship(tx: Transaction, account: string): Promise<string[]> {
  await keepPreferences(tx, account);
  // They decide nothing about it together any more (ADR-0033).
  await tx.delete(guardianRequests).where(eq(guardianRequests.childId, account));
  const ended = await tx
    .delete(accountGuardians)
    .where(eq(accountGuardians.childId, account))
    .returning({ id: accountGuardians.guardianId });
  return ended.map(({ id }) => id);
}
