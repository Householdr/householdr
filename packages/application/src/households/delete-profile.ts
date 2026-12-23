import {
  households,
  inHousehold,
  members,
  notifications,
  parentalConsents,
  profileGuardians,
  type Transaction,
} from '@householdr/db';
import { can, type Member } from '@householdr/domain';
import { and, eq, or, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { notifyMembershipEnded } from '../notifications/notify';
import { planningOf } from '../plans/planning';
import { basisOf, seen, shareColumns, type ShareRow } from '../shares/member-share';
import { dropDeletedShares, keepDefaultShare } from '../shares/share-changes';
import { changeLog } from './change-log';
import { endMembership } from './end-membership';
import { isCurrentMember, isDeletableFormer } from './former-members';
import { anotherGuardianHasASay } from './guardians';
import { detachConsents } from './parental-consent';
import { whom, type RemovingContext } from './remove-member';

/**
 * Whether `actor` may delete the profile in `row`: a head, one that never had an account. Once it
 * had one, it can be removed, not deleted, also for a current member (ADR-0012 §6, clarification).
 */
export const mayDelete = (actor: Member, row: ShareRow & { hadAccount: boolean }) =>
  !row.hadAccount && can(actor, { action: 'profile.delete', member: seen(row) });

/**
 * Member `id` of the household now, or a former member who never had an account (ADR-0012 §6,
 * clarification), locked until the transaction ends.
 */
async function lockedDeletable(tx: Transaction, id: string) {
  const [row] = await tx
    .select({
      ...shareColumns,
      hadAccount: members.hadAccount,
      former: sql<boolean>`${members.leftAt} is not null`,
    })
    .from(members)
    .where(and(eq(members.id, id), or(isCurrentMember, isDeletableFormer)))
    .for('update');
  return row;
}

/** Why a profile isn't deleted, or shown to be. */
type NotDeletable =
  /** No such member in the household now, nor a former one whose profile they may delete. */
  | { ok: false; error: 'not-found' }
  /** Only a head with two factors deletes, and only one that never had an account (ADR-0012 §6). */
  | { ok: false; error: 'not-allowed' };

/**
 * What whoever may not delete `row` gets: for a former member's, the same as for one that isn't
 * there, whichever it is.
 */
const notAllowed = ({ former }: { former: boolean }): NotDeletable => ({
  ok: false,
  error: former ? 'not-found' : 'not-allowed',
});

type ProfileToDeleteResult =
  | {
      ok: true;
      household: string;
      /** Null for a former member, whom the household sees as "Former member" (ADR-0018 §2). */
      name: string | null;
      /** Whether a parental consent record is kept for a year after (ADR-0012 §5). */
      consent: boolean;
      /** Whether that record keeps a birth date too: an adult's profile has none any more. */
      birthDate: boolean;
      /** Whether another guardian has a say, so this head can't delete it (ADR-0029). */
      guarded: boolean;
      /** Whether the head has to confirm it is them first (ADR-0010 §6). */
      confirm: boolean;
      /** Whether the activity log shows it: once the household has started (ADR-0018 §5). */
      logged: boolean;
    }
  | NotDeletable;

/** The profile a head is asked to confirm deleting (ADR-0012 §6). */
export async function profileToDelete(
  context: RemovingContext,
  input: unknown,
): Promise<ProfileToDeleteResult> {
  const parsed = v.safeParse(whom, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  return inHousehold(
    context.db,
    context.householdId,
    async (tx): Promise<ProfileToDeleteResult> => {
      const row = await lockedDeletable(tx, parsed.output.member);
      if (!row) return { ok: false, error: 'not-found' };
      if (!mayDelete(context.member, row)) {
        return notAllowed(row);
      }
      const [household] = await tx
        .select({ name: households.name, firstPlanWeek: households.firstPlanWeek })
        .from(households);
      if (!household) throw new Error('The household of a member is gone.');
      const consents = await tx
        .select({ id: parentalConsents.id })
        .from(parentalConsents)
        .where(eq(parentalConsents.memberId, row.id))
        .limit(1);
      return {
        ok: true,
        household: household.name,
        name: row.former ? null : row.name,
        consent: consents.length > 0,
        birthDate: row.birthDate !== null,
        guarded: await anotherGuardianHasASay(tx, { child: row.id, actor: context.member.id }),
        confirm: !context.recentSignIn,
        logged: household.firstPlanWeek !== null,
      };
    },
  );
}

type DeleteProfileResult =
  /** `former` if it was a former member's. */
  | { ok: true; former?: true }
  | NotDeletable
  /** Another guardian of the child has a say (ADR-0029). */
  | { ok: false; error: 'guarded' }
  /** The head's sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' };

/**
 * A head deletes a profile that never had an account (ADR-0012 §6), unless another guardian of the
 * child has a say (ADR-0029). The membership ends as when they remove the member, which needs a
 * recent sign-in (ADR-0010 §6) and is in the activity log once the household has started (ADR-0018
 * §5). What the profile says about the person goes: with nothing in the household's history, all of
 * it, and otherwise all but the record the others' balances depend on (ADR-0002 §7): without a
 * name, birth date, guardians or notifications, as an adult's whatever their role was, and with
 * their shares only until the weeks they were in are settled. A child's consent records are
 * detached from the profile, to be kept for their year (ADR-0012 §2, §5, clarifications).
 *
 * The profile of a former member who never had an account goes the same way, without a membership
 * to end: the log says that a former member's was deleted, not whose (§6, clarification).
 */
export async function deleteProfile(
  context: RemovingContext,
  input: unknown,
): Promise<DeleteProfileResult> {
  const parsed = v.safeParse(whom, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<DeleteProfileResult> => {
    // Before the member's row, the order Start locks them in; it holds the planning lock too.
    const log = await changeLog(tx, context);
    const planning = await planningOf(tx, { lock: true });
    const row = await lockedDeletable(tx, parsed.output.member);
    if (!row) return { ok: false, error: 'not-found' };
    if (!mayDelete(context.member, row)) {
      return notAllowed(row);
    }
    if (await anotherGuardianHasASay(tx, { child: row.id, actor: context.member.id })) {
      return { ok: false, error: 'guarded' };
    }
    if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
    const now = context.clock.now();
    // Logged first, while the profile is there to be named.
    if (row.former) await log('profile.deleted', null);
    else await log('member.removed', row.id);
    await detachConsents(tx, now, { householdId, memberId: row.id });
    // The default share goes with their role and birth date, and the settlement needs it still.
    await keepDefaultShare(tx, planning, now, {
      householdId,
      memberId: row.id,
      basis: basisOf(row),
      set: row.sharePercent,
      ended: true,
    });
    if (!row.former) {
      await endMembership(tx, { householdId, planning, now }, row.id, {
        showsName: false,
        removedBy: context.member.id,
      });
    }
    // Only a profile with history is still there. An adult's record says nothing about its age.
    await tx
      .update(members)
      .set({ name: '', role: 'adult', birthDate: null })
      .where(eq(members.id, row.id));
    await tx.delete(profileGuardians).where(eq(profileGuardians.memberId, row.id));
    await tx.delete(notifications).where(eq(notifications.memberId, row.id));
    await dropDeletedShares(tx, planning, now);
    if (!row.former) {
      await notifyMembershipEnded(tx, { householdId, at: now, actor: context.member.id }, row.id);
    }
    return row.former ? { ok: true, former: true } : { ok: true };
  });
}
