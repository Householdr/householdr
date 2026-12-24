import {
  members,
  nextVersion,
  notifications,
  profileGuardians,
  type Transaction,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import type { Planning } from '../plans/planning';
import { basisOf, type ShareRow } from '../shares/member-share';
import { dropDeletedShares, keepDefaultShare } from '../shares/share-changes';
import { detachConsents } from './parental-consent';

/**
 * Deletes what the profile in `row` says about the person, and leaves the record the others'
 * balances depend on (ADR-0002 §7): without a name, birth date, guardians or notifications, as an
 * adult's whatever their role was, and with their shares only until the weeks they were in are
 * settled. A child's consent records are detached from it, to be kept for their year (ADR-0012 §2,
 * §5, clarifications). `end` ends the membership of someone who is still a member, once what needs
 * the whole profile is kept; it may delete the record too. Its caller holds the household's planning
 * lock and the member.
 */
export async function emptyProfile(
  tx: Transaction,
  {
    householdId,
    planning,
    now,
  }: { householdId: string; planning: Planning; now: Temporal.Instant },
  row: ShareRow,
  end?: () => Promise<void>,
) {
  await detachConsents(tx, now, { householdId, memberId: row.id });
  // The default share goes with their role and birth date, and the settlement needs it still.
  await keepDefaultShare(tx, planning, now, {
    householdId,
    memberId: row.id,
    basis: basisOf(row),
    set: row.sharePercent,
    ended: true,
  });
  await end?.();
  // An adult's record says nothing about its age.
  await tx
    .update(members)
    .set({ name: '', role: 'adult', birthDate: null, version: nextVersion(members) })
    .where(eq(members.id, row.id));
  await tx.delete(profileGuardians).where(eq(profileGuardians.memberId, row.id));
  await tx.delete(notifications).where(eq(notifications.memberId, row.id));
  await dropDeletedShares(tx, planning, now);
}
