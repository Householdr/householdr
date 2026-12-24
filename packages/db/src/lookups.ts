import { eq, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { accounts } from './auth-schema';
import type { Database, Transaction } from './connection';

/**
 * The ids of the households `accountId` is a member of, found before one is set, through the
 * database function the migrations made for it (ADR-0008 §9, clarifications). Read each one with
 * `inHousehold`, as usual.
 */
export async function accountHouseholds(
  db: Database | Transaction,
  accountId: string,
): Promise<string[]> {
  const { rows } = await db.execute<{ id: string }>(
    sql`select account_households(${accountId}::uuid) as id`,
  );
  return rows.map((row) => row.id);
}

/**
 * The ids of the households that hold something of `accountId`'s for its export: those it is a
 * member of or has left, closed ones included until they are deleted, and those with a child's
 * profile it guards or consented for (ADR-0012 §6, ADR-0008 §9, clarifications). Read each one with
 * `inHousehold`, as usual.
 */
export async function accountDataHouseholds(
  db: Database | Transaction,
  accountId: string,
): Promise<string[]> {
  const { rows } = await db.execute<{ id: string }>(
    sql`select account_data_households(${accountId}::uuid) as id`,
  );
  return rows.map((row) => row.id);
}

/**
 * The id of the household whose invitation's token hashes to `tokenHash`, if any, found before one
 * is set (ADR-0008 §9, clarifications; ADR-0010 §5). Read the invitation itself with `inHousehold`.
 */
export async function invitationHousehold(
  db: Database | Transaction,
  tokenHash: string,
): Promise<string | null> {
  const { rows } = await db.execute<{ id: string }>(
    sql`select invitation_household(${tokenHash}) as id`,
  );
  return rows[0]?.id ?? null;
}

/**
 * The ids of the closed households, found before one is set, for the job that deletes them after 14
 * days (ADR-0018 §2, ADR-0012 §6, ADR-0008 §9, clarifications). Read each one with `inHousehold`, as
 * usual.
 */
export async function closedHouseholds(db: Database): Promise<string[]> {
  const { rows } = await db.execute<{ id: string }>(sql`select closed_households() as id`);
  return rows.map((row) => row.id);
}

/**
 * The ids of the households, neither closed nor paused, that were last opened on `day` or before,
 * found before one is set, for the job that warns of deleting them and does (ADR-0012 §5, ADR-0018
 * §8, ADR-0008 §9, clarifications). Read each one with `inHousehold`, as usual.
 */
export async function unopenedHouseholds(db: Database, day: string): Promise<string[]> {
  const { rows } = await db.execute<{ id: string }>(
    sql`select unopened_households(${day}::date) as id`,
  );
  return rows.map((row) => row.id);
}

/**
 * The ids of the households with a consent record of a deleted profile, found before one is set, for
 * the job that deletes those records after their year (ADR-0012 §5, ADR-0008 §9, clarifications).
 * Read each one with `inHousehold`, as usual.
 */
export async function deletedProfileHouseholds(db: Database): Promise<string[]> {
  const { rows } = await db.execute<{ id: string }>(sql`select deleted_profile_households() as id`);
  return rows.map((row) => row.id);
}

/**
 * The ids of the households with a consent record for the child's account `accountId`, found before
 * one is set, as that account is deleted (ADR-0012 §5, ADR-0008 §9, clarifications). Read each one
 * with `inHousehold`, as usual; the household itself may be gone.
 */
export async function childConsentHouseholds(
  tx: Transaction,
  accountId: string,
): Promise<string[]> {
  const { rows } = await tx.execute<{ id: string }>(
    sql`select child_consent_households(${accountId}::uuid) as id`,
  );
  return rows.map((row) => row.id);
}

/**
 * The ids of the households past setup, which have a first plan week (ADR-0007 §2), and not paused
 * (ADR-0018 §8, clarifications), found before one is set, for the scheduler (ADR-0008 §10). Read
 * each one with `inHousehold`, as usual.
 */
export async function startedHouseholds(db: Database | Transaction): Promise<string[]> {
  const { rows } = await db.execute<{ id: string }>(sql`select started_households() as id`);
  return rows.map((row) => row.id);
}

/**
 * The ids of the households not closed, in setup or past it, found before one is set, for the
 * worker's jobs that serve households in setup too (ADR-0008 §9, §10, clarifications). Read each
 * one with `inHousehold`, as usual.
 */
export async function openHouseholds(db: Database | Transaction): Promise<string[]> {
  const { rows } = await db.execute<{ id: string }>(sql`select open_households() as id`);
  return rows.map((row) => row.id);
}

/** Whether the operator suspended the account in `column`, in a query (ADR-0018 §8, clarifications). */
export const accountSuspended = (column: PgColumn): SQL<boolean> =>
  sql<boolean>`account_suspended(${column})`;

/** Whether account `accountId` is suspended; not one that is gone (ADR-0018 §8, clarifications). */
export async function isSuspended(db: Database | Transaction, accountId: string): Promise<boolean> {
  const [account] = await db
    .select({ suspended: accountSuspended(accounts.id) })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  return account?.suspended ?? false;
}

/**
 * The account's own e-mail address, in a query of `accounts`; null for a managed account, whose
 * generated one is never shown or mailed (ADR-0010 §7, clarification). Whatever shows an address or
 * sends to one reads it with this.
 */
export const ownAddress: SQL<string | null> = sql<
  string | null
>`case when ${accounts.managed} then null else ${accounts.email} end`;

/**
 * Whether household `id` is paused (ADR-0018 §8, clarifications): it has no adult left with an
 * account that isn't suspended, nor still managed (ADR-0010 §7). Nothing stores it; this is the one
 * place that says so, for pages and jobs. Read with `inHousehold`.
 */
export async function householdPaused(tx: Transaction, id: string): Promise<boolean> {
  const { rows } = await tx.execute<{ paused: boolean }>(
    sql`select household_paused(${id}::uuid) as paused`,
  );
  return rows[0]?.paused ?? false;
}
