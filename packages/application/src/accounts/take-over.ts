import {
  accountGuardians,
  accountHouseholds,
  accounts,
  guardianRequests,
  households,
  inHousehold,
  members,
  takeOvers,
  type Database,
  type Transaction,
} from '@householdr/db';
import { consentAgeIn, hasConsentAgeOn, householdDate } from '@householdr/domain';
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { hasConsentAge } from '../households/consent-age';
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
  const asked = await agesAsked({ db, clock }, account, born);
  if (asked.length === 0) {
    return hasConsentAgeOn(born, householdDate(clock.now(), 'UTC'), '') ? 'child' : null;
  }
  return asked.every(({ reached }) => reached) ? 'child' : null;
}

/** The consent age that the country of a child's household asks, and whether they have it there. */
export interface AgeAsked {
  household: string;
  age: number;
  reached: boolean;
}

/** What each household of `account` asks of a child born on `born` now, each on its own date. */
async function agesAsked(
  { db, clock }: { db: Database | Transaction; clock: Clock },
  account: string,
  born: Temporal.PlainDate,
): Promise<AgeAsked[]> {
  const asked: AgeAsked[] = [];
  for (const id of (await accountHouseholds(db, account)).toSorted()) {
    const [household] = await inHousehold(db, id, (tx) =>
      tx.select({ country: households.country, timeZone: households.timeZone }).from(households),
    );
    if (!household) throw new Error('The household of a member is gone.');
    const today = householdDate(clock.now(), household.timeZone);
    asked.push({
      ...{ household: id, age: consentAgeIn(household.country) },
      reached: hasConsentAgeOn(born, today, household.country),
    });
  }
  return asked;
}

/**
 * What each household of the child of `account` asks, for the operator who checks with them, or none
 * while no household asks a higher age than they have (ADR-0043 §5), as for someone who turned 18.
 */
export async function agesTooHigh(
  context: { db: Database | Transaction; clock: Clock },
  account: string,
): Promise<AgeAsked[]> {
  const [child] = await context.db
    .select({ birthDate: accounts.birthDate })
    .from(accounts)
    .where(eq(accounts.id, account));
  if (!child?.birthDate) return [];
  const asked = await agesAsked(context, account, Temporal.PlainDate.from(child.birthDate));
  return asked.every(({ reached }) => reached) ? [] : asked;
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

/** A child who takes their account over, as they and their guardians see it (ADR-0043 §2, §3). */
export interface OpenTakeOver {
  /** The day the 7 days are over, as `YYYY-MM-DD`: it doesn't happen before. */
  day: string;
  /**
   * Whether it was reported, so that the operator checks it with the child first, or they did and it
   * goes ahead.
   */
  state: 'open' | 'checking' | 'approved';
}

/**
 * The open taking over of `account`, or null while its child doesn't (ADR-0043). It never says the
 * new address, nor who reported it.
 */
export async function openTakeOver(db: Database, account: string): Promise<OpenTakeOver | null> {
  const [open] = await db
    .select({
      startedAt: takeOvers.startedAt,
      reported: isNotNull(takeOvers.reportedAt).mapWith(Boolean),
      approved: isNotNull(takeOvers.approvedAt).mapWith(Boolean),
    })
    .from(takeOvers)
    .where(eq(takeOvers.accountId, account));
  if (!open) return null;
  const started = Temporal.Instant.fromEpochMilliseconds(open.startedAt.getTime());
  const checking = open.reported ? 'checking' : 'open';
  return { day: takeOverDay(started), state: open.approved ? 'approved' : checking };
}

/**
 * Has the operator check each child who takes their account over and wouldn't have the consent age in
 * the household of `tx`, as when its country changed or the child, `account`, joined it: that counts as
 * a report (ADR-0043 §5), unless it was reported before. The worker tells everyone. Its caller holds
 * the household.
 */
export async function reportTooYoung(tx: Transaction, clock: Clock, account?: string) {
  const open = await tx
    .select({
      account: takeOvers.accountId,
      birthDate: accounts.birthDate,
      country: households.country,
      timeZone: households.timeZone,
    })
    .from(takeOvers)
    .innerJoin(accounts, eq(accounts.id, takeOvers.accountId))
    .innerJoin(members, and(eq(members.accountId, accounts.id), isNull(members.leftAt)))
    .innerJoin(households, eq(households.id, members.householdId))
    .where(
      and(
        isNull(takeOvers.reportedAt),
        // Someone who turned 18 meanwhile needs no consent age.
        isNotNull(accounts.birthDate),
        account === undefined ? undefined : eq(accounts.id, account),
      ),
    );
  const young = open.filter((child) => !hasConsentAge(clock, child)).map((child) => child.account);
  if (young.length === 0) return;
  await tx
    .update(takeOvers)
    .set({ reportedAt: new Date(clock.now().epochMilliseconds) })
    .where(and(inArray(takeOvers.accountId, young), isNull(takeOvers.reportedAt)));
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
