import {
  accountEmails,
  accountPushes,
  queueJob,
  type AccountEmailKind,
  type AccountPushKind,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import type { Clock } from '../ports';

/** Writes the e-mail's row inside `tx`, and queues the job that sends it. */
async function queueRow(
  tx: Transaction,
  queue: JobQueue,
  accountId: string,
  kind: AccountEmailKind,
) {
  const [email] = await tx
    .insert(accountEmails)
    .values({ kind, accountId })
    .returning({ id: accountEmails.id });
  if (!email) throw new Error('No account e-mail was written.');
  await queueJob(queue, tx, 'account-email', { id: email.id });
}

/**
 * Queues the e-mail of this kind to `accountId` inside `tx`, for the worker to send (ADR-0014 §7,
 * clarification). It passes one to a child's managed account on to the child's guardians (§2).
 */
export async function queueAccountEmail(
  tx: Transaction,
  queue: JobQueue,
  accountId: string,
  kind: Extract<
    AccountEmailKind,
    'account-unlinked' | 'child-removed' | 'guardians-asked' | 'guardian-joined' | 'guardian-left'
  >,
) {
  await queueRow(tx, queue, accountId, kind);
}

/**
 * Tells guardian `accountId` inside `tx` that a child was removed from a household, or runs an account
 * of their own now: by e-mail, and by push, whatever they chose (ADR-0014 §2). Neither says which
 * child or household.
 */
export async function tellGuardian(
  tx: Transaction,
  { queue, clock }: { queue: JobQueue; clock: Clock },
  accountId: string,
  kind: AccountPushKind,
) {
  await queueRow(tx, queue, accountId, kind);
  const at = new Date(clock.now().epochMilliseconds);
  await tx.insert(accountPushes).values({ kind, accountId, at, pushAfter: at });
}
