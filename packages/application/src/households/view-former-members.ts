import { inHousehold, members, type Transaction } from '@householdr/db';
import { can, type Member } from '@householdr/domain';
import { asc, desc, isNotNull, sql } from 'drizzle-orm';
import type { HouseholdContext } from './context';
import { isDeletableFormer, named, shownName, type Named } from './former-members';

/** A former member as the household sees them: by name if they chose it, or none (ADR-0018 §2). */
export type FormerMember = Named & {
  /**
   * The profile the viewer may delete: for a head, that of someone who never had an account; null
   * for everyone else, as a member without a name has no id here (ADR-0012 §6, clarification).
   */
  deletes: string | null;
};

/** The former members as `viewer` sees them, by their id, the latest to leave first. */
export async function formerMembersOf(
  tx: Transaction,
  viewer: Member,
): Promise<[id: string, FormerMember][]> {
  const former = await tx
    .select({
      id: members.id,
      name: shownName(),
      role: members.role,
      neverHadAccount: sql<boolean>`${isDeletableFormer}`,
    })
    .from(members)
    .where(isNotNull(members.leftAt))
    .orderBy(desc(members.leftAt), asc(members.id));
  return former.map(({ neverHadAccount, role, ...member }) => {
    const profile = { id: member.id, role, hasAccount: false, twoFactor: false };
    const mayDelete = can(viewer, { action: 'profile.delete', member: profile });
    return [
      member.id,
      { ...named(member), deletes: neverHadAccount && mayDelete ? member.id : null },
    ];
  });
}

/**
 * The former members, without their balances, for the page of a household of one, which has no
 * balances page that lists them (ADR-0036 §2, ADR-0012 §6).
 */
export async function viewFormerMembers(context: HouseholdContext): Promise<FormerMember[]> {
  if (!can(context.member, { action: 'household.view' })) return [];
  const former = await inHousehold(context.db, context.householdId, (tx) =>
    formerMembersOf(tx, context.member),
  );
  return former.map(([, member]) => member);
}
