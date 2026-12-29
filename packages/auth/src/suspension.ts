import {
  accountNamed,
  againIfJoined,
  holdHomes,
  isAccountNamed,
  resumeInHouseholds,
  sameHomes,
  suspendInHouseholds,
  utcDay,
  type Clock,
  type Suspended,
} from '@householdr/application';
import {
  accountPushes,
  accounts,
  accountSuspended,
  dataExports,
  suspensionReasons,
  suspensions,
  takeOvers,
  verifications,
  type Database,
  type Transaction,
} from '@householdr/db';
import { and, eq, isNull, lt, lte } from 'drizzle-orm';
import * as v from 'valibot';
import {
  forgetEmailChanges,
  forgetHeldEmails,
  forgetStopLinks,
  forgetUnsentEmails,
} from './account-emails';
import { AccountGone, holdAccount } from './holds';
import { endSessions } from './sessions';

// Suspending an account, and lifting that, by the operator (ADR-0018 §8, clarifications; ADR-0030 §4).

/** How long a suspension stays in the operator's log after it ended (ADR-0012 §5, clarification). */
const kept = Temporal.Duration.from({ hours: 365 * 24 });

/** What an account that is used forgets: any warning that it would be deleted (ADR-0012 §5). */
export const unwarned = { warningQueuedOn: null, deletionDay: null };

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

/** The number the operator files a case under: never a name or an address (SEC-3). */
export const caseNumber = v.pipe(v.string(), v.regex(/^[A-Za-z0-9-]{1,40}$/));

/** What the operator's command to suspend an account takes (CODE-12). */
const suspending = v.object({
  reason: v.picklist(suspensionReasons),
  caseNumber,
});

interface SuspensionContext {
  db: Database;
  clock: Clock;
}

export type SuspendResult =
  | ({ ok: true; accountId: string } & Suspended)
  /** Not one account named, a reason from the list and a case number. */
  | { ok: false; error: 'invalid' }
  /** No account has that id or address. */
  | { ok: false; error: 'not-found' }
  | { ok: false; error: 'suspended-already' };

/** Undoes everything a preview did, and carries what it found. */
class OnlyPreview extends Error {
  constructor(readonly result: SuspendResult) {
    super('A preview.');
  }
}

/**
 * Suspends the account the operator named (ADR-0018 §8, clarifications): it can't sign in or be
 * used, and nothing is sent to it, until that is lifted. Its sessions end, and with them what it
 * approved; the links it asked for stop working; and its households go on without it. It changes
 * nothing with `preview`, and says what it would do.
 */
export async function suspendAccount(
  { db, clock }: SuspensionContext,
  input: unknown,
  { preview }: { preview: boolean },
): Promise<SuspendResult> {
  const named = v.safeParse(accountNamed, input);
  const parsed = v.safeParse(suspending, input);
  if (!named.success || !parsed.success) return { ok: false, error: 'invalid' };
  const { reason, caseNumber } = parsed.output;
  try {
    return await againIfJoined(db, async (tx): Promise<SuspendResult> => {
      const found = await theAccount(tx, named.output);
      if (!found) return { ok: false, error: 'not-found' };
      if (found.suspended) return { ok: false, error: 'suspended-already' };
      const accountId = found.id;
      // The households first, then what an account's changes hold, in their order (`holds.ts`). Held,
      // the account joins no other household before it is suspended.
      const homes = await holdHomes(tx, accountId);
      await forgetUnsentEmails(tx, accountId);
      await forgetEmailChanges(tx, accountId);
      await forgetStopLinks(tx, accountId);
      await holdAccount(tx, accountId);
      await sameHomes(tx, accountId, homes);
      await forgetHeldEmails(tx, accountId);
      const [suspended] = await tx
        .insert(suspensions)
        .values({ accountId, reason, caseNumber, suspendedAt: asDate(clock.now()) })
        // Another command suspended it just now.
        .onConflictDoNothing()
        .returning({ id: suspensions.id });
      if (!suspended) return { ok: false, error: 'suspended-already' };
      // A child's taking it over ends, and nobody is told (ADR-0043 §5).
      await tx.delete(takeOvers).where(eq(takeOvers.accountId, accountId));
      const done = await suspendInHouseholds(tx, clock, accountId);
      await tx.delete(accountPushes).where(eq(accountPushes.accountId, accountId));
      await tx
        .delete(verifications)
        .where(
          and(eq(verifications.purpose, 'password-reset'), eq(verifications.value, accountId)),
        );
      await endSessions(tx, accountId);
      await tx.delete(dataExports).where(eq(dataExports.accountId, accountId));
      const result = { ok: true, accountId, ...done } as const;
      if (preview) throw new OnlyPreview(result);
      return result;
    });
  } catch (error) {
    if (error instanceof OnlyPreview) return error.result;
    // Deleted at that very moment.
    if (error instanceof AccountGone) return { ok: false, error: 'not-found' };
    throw error;
  }
}

/**
 * Whether the account is suspended, and stays so until `tx` ends: lifting it waits for that. Its
 * caller holds the account.
 */
export async function holdSuspension(tx: Transaction, accountId: string) {
  const open = await tx
    .select({ id: suspensions.id })
    .from(suspensions)
    .where(and(eq(suspensions.accountId, accountId), isNull(suspensions.endedAt)))
    .for('update');
  return open.length > 0;
}

/** The account the operator named, whether it is suspended or managed, and a child's birth date. */
export async function theAccount(
  tx: Database | Transaction,
  named: Parameters<typeof isAccountNamed>[0],
) {
  const [account] = await tx
    .select({
      id: accounts.id,
      suspended: accountSuspended(accounts.id),
      managed: accounts.managed,
      birthDate: accounts.birthDate,
    })
    .from(accounts)
    .where(isAccountNamed(named));
  return account;
}

export type LiftResult =
  | { ok: true; accountId: string }
  | { ok: false; error: 'not-found' }
  | { ok: false; error: 'not-suspended' };

/**
 * Lifts the suspension of the account the operator named (ADR-0018 §8, clarifications). It signs in
 * again as before, and a household that was paused because of it resumes. A head role that passed
 * on stays where it is: the heads can propose the member again (ADR-0010 §3).
 */
export async function liftSuspension(
  { db, clock }: SuspensionContext,
  input: unknown,
): Promise<LiftResult> {
  const parsed = v.safeParse(accountNamed, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  return db.transaction(async (tx): Promise<LiftResult> => {
    const found = await theAccount(tx, parsed.output);
    if (!found) return { ok: false, error: 'not-found' };
    if (!found.suspended) return { ok: false, error: 'not-suspended' };
    await resumeInHouseholds(tx, clock, found.id, async () => {
      await tx
        .update(suspensions)
        .set({ endedAt: asDate(clock.now()) })
        .where(and(eq(suspensions.accountId, found.id), isNull(suspensions.endedAt)));
      // Its inactivity starts again (ADR-0012 §5, clarification).
      await tx
        .update(accounts)
        .set({ lastUsedOn: utcDay(clock), ...unwarned })
        .where(eq(accounts.id, found.id));
      // None is left but one that started just as it was suspended.
      await endSessions(tx, found.id);
    });
    return { ok: true, accountId: found.id };
  });
}

/**
 * Whether a session of the account can be used now, as every request with one asks: not while it is
 * suspended, so not even one that started just as it was (ADR-0018 §8, clarifications). If it can,
 * keeps that the account was used today, once a day (ADR-0012 §2, clarification).
 */
export async function useAccount({ db, clock }: SuspensionContext, accountId: string) {
  const [account] = await db
    .select({ suspended: accountSuspended(accounts.id), lastUsedOn: accounts.lastUsedOn })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  if (!account || account.suspended) return false;
  const today = utcDay(clock);
  if (account.lastUsedOn < today) {
    await db
      .update(accounts)
      .set({ lastUsedOn: today, ...unwarned })
      .where(and(eq(accounts.id, accountId), lt(accounts.lastUsedOn, today)));
  }
  return true;
}

/**
 * Deletes the suspensions that ended a year ago from the operator's log (ADR-0012 §5, clarification).
 * One whose account was deleted ended with it. Runs twice harmlessly.
 */
export async function deleteOldSuspensions({ db, clock }: SuspensionContext) {
  const now = clock.now();
  await db
    .update(suspensions)
    .set({ endedAt: asDate(now) })
    .where(and(isNull(suspensions.accountId), isNull(suspensions.endedAt)));
  await db.delete(suspensions).where(lte(suspensions.endedAt, asDate(now.subtract(kept))));
}
