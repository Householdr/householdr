import { inactivityOn, type Clock } from '@householdr/application';
import {
  accountGuardians,
  accounts,
  accountSuspended,
  type Database,
  type Transaction,
} from '@householdr/db';
import { and, eq, exists, gt, isNotNull, lte, not, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

// The e-mail that warns an inactive account's holder that it is deleted (ADR-0012 §5, clarifications),
// or for a child's managed one its guardians (ADR-0033),
// apart from the job that queues it, as sending any account e-mail needs this (CODE-27).

export interface InactiveContext {
  db: Database;
  clock: Clock;
}

/**
 * That the account was last used on `since` or before, and isn't suspended (ADR-0018 §8). Never that
 * of a guardian of a managed account used after it, nor a managed one without a guardian, as there is
 * nobody to warn (ADR-0033).
 */
export function isInactive(db: Database | Transaction, since: string) {
  const child = alias(accounts, 'child');
  const guardsOneInUse = db
    .select({ id: child.id })
    .from(accountGuardians)
    .innerJoin(child, eq(child.id, accountGuardians.childId))
    .where(
      and(eq(accountGuardians.guardianId, accounts.id), child.managed, gt(child.lastUsedOn, since)),
    );
  const guardians = db
    .select({ id: accountGuardians.guardianId })
    .from(accountGuardians)
    .where(eq(accountGuardians.childId, accounts.id));
  return and(
    lte(accounts.lastUsedOn, since),
    not(accountSuspended(accounts.id)),
    not(exists(guardsOneInUse)),
    or(not(accounts.managed), exists(guardians)),
  );
}

/** The day account `id` is deleted, if it is warned now; null if it isn't inactive any more. */
export async function accountWarning({ db, clock }: InactiveContext, id: string) {
  const { inactiveSince, deletionDay } = inactivityOn(clock);
  const [account] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.id, id), isInactive(db, inactiveSince)));
  return account ? deletionDay : null;
}

/**
 * Keeps that the holder of account `id`, or a guardian, was told it is deleted on `day`, as the
 * e-mail was sent, unless it was used meanwhile. Only from then on can it be deleted. Of guardians
 * told on different days, the last counts.
 */
export async function accountWarned({ db }: Pick<InactiveContext, 'db'>, id: string, day: string) {
  await db
    .update(accounts)
    .set({ deletionDay: day })
    .where(and(eq(accounts.id, id), isNotNull(accounts.warningQueuedOn)));
}
