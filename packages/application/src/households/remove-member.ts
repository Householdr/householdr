import {
  accounts,
  households,
  inHousehold,
  members,
  profileGuardians,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { can, type Role } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { queueAccountEmail, tellGuardian } from '../accounts/account-email';
import { asMember, profile } from '../availability/whose';
import { notifyMembershipEnded } from '../notifications/notify';
import type { Clock } from '../ports';
import { holdHousehold } from './actor';
import { changeLog } from './change-log';
import type { HouseholdContext } from './context';
import { endMembership } from './end-membership';
import { isCurrentMember } from './former-members';

/** Whom a head removes, or whose profile they delete (CODE-12). */
export const whom = v.object({ member: v.pipe(v.string(), v.uuid()) });

/**
 * A head removing a member, or deleting a profile: besides the household and who acts, whether
 * their sign-in is recent, which removing a member needs (ADR-0010 §6).
 */
export interface RemovingContext extends HouseholdContext {
  recentSignIn: boolean;
}

/** Member `memberId` of the household now, with their name, locked until the transaction ends. */
async function removable(tx: Transaction, memberId: string) {
  const [row] = await tx
    .select({ ...profile, name: members.name })
    .from(members)
    .where(and(eq(members.id, memberId), isCurrentMember))
    .for('update');
  return row;
}

type MemberToRemoveResult =
  | {
      ok: true;
      household: string;
      name: string;
      role: Role;
      /** Whether they have an account, which stays theirs. */
      hasAccount: boolean;
      /** Whether the head has to confirm it is them first (ADR-0010 §6). */
      confirm: boolean;
      /** Whether the activity log shows it: once the household has started (ADR-0018 §5). */
      logged: boolean;
    }
  /** No such member in the household now. */
  | { ok: false; error: 'not-found' }
  /** Only a head with two factors removes, and never a head or themselves (ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' };

/** The member a head is asked to confirm removing (ADR-0005 §4, clarification). */
export async function memberToRemove(
  context: RemovingContext,
  input: unknown,
): Promise<MemberToRemoveResult> {
  const parsed = v.safeParse(whom, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  return inHousehold(context.db, context.householdId, async (tx): Promise<MemberToRemoveResult> => {
    const row = await removable(tx, parsed.output.member);
    if (!row) return { ok: false, error: 'not-found' };
    if (!can(context.member, { action: 'member.remove', member: asMember(row) })) {
      return { ok: false, error: 'not-allowed' };
    }
    const [household] = await tx
      .select({ name: households.name, firstPlanWeek: households.firstPlanWeek })
      .from(households);
    if (!household) throw new Error('The household of a member is gone.');
    return {
      ok: true,
      household: household.name,
      name: row.name,
      role: row.role,
      hasAccount: row.accountId !== null,
      confirm: !context.recentSignIn,
      logged: household.firstPlanWeek !== null,
    };
  });
}

type RemoveMemberResult =
  | { ok: true }
  /** No such member in the household now: someone removed them, or they left, a moment ago. */
  | { ok: false; error: 'not-found' }
  /** Only a head with two factors removes, and never a head or themselves (ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' }
  /** The head's sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' };

/**
 * A head removes a member who isn't a head (ADR-0005 §4, ADR-0018 §4, with their clarifications):
 * the membership ends as it does when someone leaves, and they show as "Former member" until they
 * choose otherwise (ADR-0018 §2, clarification). It needs a recent sign-in (ADR-0010 §6), and is
 * shown in the activity log once the household has started (ADR-0018 §5). The other heads see in
 * their lists that the member is no longer in the household (ADR-0014 §2, clarification). A
 * child's account, its guardians and its other households stay as they are (ADR-0010 §10), and the
 * guardians of a child with an account are e-mailed, also those outside the household (ADR-0014 §2).
 */
export async function removeMember(
  context: RemovingContext & { queue: JobQueue },
  input: unknown,
): Promise<RemoveMemberResult> {
  const parsed = v.safeParse(whom, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<RemoveMemberResult> => {
    // Before the member's row, the order Start locks them in.
    const held = await holdHousehold(tx, context);
    const { planning, actor } = held;
    const log = changeLog(tx, context, held);
    const row = await removable(tx, parsed.output.member);
    if (!row) return { ok: false, error: 'not-found' };
    if (!can(actor, { action: 'member.remove', member: asMember(row) })) {
      return { ok: false, error: 'not-allowed' };
    }
    if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
    // Logged first, while the profile is there to be named.
    await log('member.removed', row.id);
    await tellGuardians(tx, context, row.id);
    const now = context.clock.now();
    await endMembership(tx, { householdId, planning, now }, row.id, {
      showsName: false,
      removedBy: context.member.id,
    });
    await notifyMembershipEnded(tx, { householdId, at: now, actor: context.member.id }, row.id);
    return { ok: true };
  });
}

/**
 * Tells the guardians of member `memberId`, a child with an account, that the child is removed: the
 * account's own while it is managed, and the profile's once it is the child's own (ADR-0010 §7, §10).
 */
async function tellGuardians(
  tx: Transaction,
  context: { queue: JobQueue; clock: Clock },
  memberId: string,
) {
  const [child] = await tx
    .select({ id: accounts.id, managed: accounts.managed })
    .from(members)
    .innerJoin(accounts, eq(accounts.id, members.accountId))
    .where(eq(members.id, memberId));
  if (!child) return;
  // The worker passes it on to the account's guardians.
  if (child.managed) return queueAccountEmail(tx, context.queue, child.id, 'child-removed');
  const guardians = await tx
    .select({ id: profileGuardians.accountId })
    .from(profileGuardians)
    .where(eq(profileGuardians.memberId, memberId))
    .orderBy(profileGuardians.accountId);
  for (const { id } of guardians) await tellGuardian(tx, context, id, 'child-removed');
}
