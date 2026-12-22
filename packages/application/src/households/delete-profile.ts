import {
  households,
  inHousehold,
  members,
  parentalConsents,
  profileGuardians,
  taskConstraints,
  type Transaction,
} from '@householdr/db';
import { can } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import { planningOf } from '../plans/planning';
import { basisOf, shareColumns } from '../shares/member-share';
import { keepDefaultShare } from '../shares/share-changes';
import { asMember } from '../availability/whose';
import { changeLog } from './change-log';
import { endMembership } from './end-membership';
import { lockedMember, whom, type RemovingContext } from './remove-member';

/** Why a profile isn't deleted, or shown to be. */
type NotDeletable =
  /** No such member in the household now. */
  | { ok: false; error: 'not-found' }
  /** Only a head with two factors deletes, and only a profile without an account (ADR-0012 §6). */
  | { ok: false; error: 'not-allowed' };

type ProfileToDeleteResult =
  | {
      ok: true;
      household: string;
      name: string;
      /** Whether a parental consent record is kept for a year after (ADR-0012 §5). */
      consent: boolean;
      /** Whether the head has to confirm it is them first (ADR-0010 §6). */
      confirm: boolean;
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
      const row = await lockedMember(tx, parsed.output.member);
      if (!row) return { ok: false, error: 'not-found' };
      if (!can(context.member, { action: 'profile.delete', member: asMember(row) })) {
        return { ok: false, error: 'not-allowed' };
      }
      const [household] = await tx.select({ name: households.name }).from(households);
      if (!household) throw new Error('The household of a member is gone.');
      const consents = await tx
        .select({ id: parentalConsents.id })
        .from(parentalConsents)
        .where(eq(parentalConsents.memberId, row.id))
        .limit(1);
      return {
        ok: true,
        household: household.name,
        name: row.name,
        consent: consents.length > 0,
        confirm: !context.recentSignIn,
      };
    },
  );
}

type DeleteProfileResult =
  | { ok: true }
  | NotDeletable
  /** The head's sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' };

/**
 * A head deletes a profile without an account (ADR-0012 §6). The membership ends as when they
 * remove the member, which needs a recent sign-in (ADR-0010 §6) and is in the activity log once the
 * household has started (ADR-0018 §5). What the profile says about the person goes: with nothing in
 * the household's history, all of it, and otherwise all but the record the others' balances depend
 * on (ADR-0002 §7), without a name, role, birth date or guardians. A child's consent records are
 * detached from the profile, to be kept for their year (ADR-0012 §2, §5, clarifications).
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
    const row = await lockedMember(tx, parsed.output.member);
    if (!row) return { ok: false, error: 'not-found' };
    if (!can(context.member, { action: 'profile.delete', member: asMember(row) })) {
      return { ok: false, error: 'not-allowed' };
    }
    if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
    const now = context.clock.now();
    // Logged first, while the profile is there to be named.
    await log('member.removed', row.id);
    await detachConsents(tx, row.id, now);
    await keepShare(tx, { householdId, planning, now }, row.id);
    await endMembership(tx, { householdId, planning, now }, row.id, { showsName: false });
    // Only a profile with history is still there. An adult's record says nothing about its age.
    await tx
      .update(members)
      .set({ name: '', role: 'adult', birthDate: null })
      .where(eq(members.id, row.id));
    await tx.delete(profileGuardians).where(eq(profileGuardians.memberId, row.id));
    await tx.delete(taskConstraints).where(eq(taskConstraints.memberId, row.id));
    return { ok: true };
  });
}

/**
 * Detaches the consent records of profile `memberId`, which is deleted at `now`: they keep the
 * child's name and birth date instead, and their year starts (ADR-0012 §2, §5, clarifications).
 */
async function detachConsents(tx: Transaction, memberId: string, now: Temporal.Instant) {
  const [child] = await tx
    .select({ name: members.name, birthDate: members.birthDate })
    .from(members)
    .where(eq(members.id, memberId));
  if (!child) throw new Error('No such member.');
  await tx
    .update(parentalConsents)
    .set({
      memberId: null,
      childName: child.name,
      childBirthDate: child.birthDate,
      profileDeletedAt: new Date(now.epochMilliseconds),
    })
    .where(eq(parentalConsents.memberId, memberId));
}

/**
 * Keeps the share the member had in the published weeks not settled yet, as it no longer follows
 * from a role and birth date: their settlement still counts them (ADR-0005 §4, clarification).
 */
async function keepShare(
  tx: Transaction,
  { householdId, planning, now }: Parameters<typeof endMembership>[1],
  memberId: string,
) {
  const [row] = await tx.select(shareColumns).from(members).where(eq(members.id, memberId));
  if (!row) throw new Error('No such member.');
  await keepDefaultShare(tx, planning, now, {
    householdId,
    memberId,
    basis: basisOf(row),
    set: row.sharePercent,
  });
}
