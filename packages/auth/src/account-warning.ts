import { inactivityOn, type Clock } from '@householdr/application';
import { accounts, accountSuspended, type Database } from '@householdr/db';
import { and, eq, isNotNull, isNull, lte, not } from 'drizzle-orm';

// The e-mail that warns an inactive account's holder that it is deleted (ADR-0012 §5, clarifications),
// apart from the job that queues it, as sending any account e-mail needs this (CODE-27).

export interface InactiveContext {
  db: Database;
  clock: Clock;
}

/**
 * That the account was last used on `since` or before, and isn't suspended (ADR-0018 §8). Never a
 * child's, nor one still managed at 18, which has no address to warn (ADR-0012 §5, clarification).
 */
export const isInactive = (since: string) =>
  and(
    lte(accounts.lastUsedOn, since),
    not(accountSuspended(accounts.id)),
    isNull(accounts.birthDate),
    not(accounts.managed),
  );

/** The day account `id` is deleted, if it is warned now; null if it was used since, or suspended. */
export async function accountWarning({ db, clock }: InactiveContext, id: string) {
  const { inactiveSince, deletionDay } = inactivityOn(clock);
  const [account] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.id, id), isInactive(inactiveSince)));
  return account ? deletionDay : null;
}

/**
 * Keeps that the holder of account `id` was told it is deleted on `day`, as the e-mail was sent,
 * unless it was used meanwhile. Only from then on can it be deleted.
 */
export async function accountWarned({ db }: Pick<InactiveContext, 'db'>, id: string, day: string) {
  await db
    .update(accounts)
    .set({ deletionDay: day })
    .where(and(eq(accounts.id, id), isNotNull(accounts.warningQueuedOn)));
}
