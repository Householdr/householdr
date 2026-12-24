import {
  accountEmails,
  queueJob,
  type AccountEmailKind,
  type JobQueue,
  type Transaction,
} from '@householdr/db';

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
    | 'account-unlinked'
    | 'child-removed'
    | 'child-took-over'
    | 'guardians-asked'
    | 'guardian-joined'
    | 'guardian-left'
  >,
) {
  const [email] = await tx
    .insert(accountEmails)
    .values({ kind, accountId })
    .returning({ id: accountEmails.id });
  if (!email) throw new Error('No account e-mail was written.');
  await queueJob(queue, tx, 'account-email', { id: email.id });
}
