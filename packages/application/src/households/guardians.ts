import {
  accountGuardians,
  activityLog,
  members,
  profileGuardians,
  type Transaction,
} from '@householdr/db';
import { and, eq, gte, or, sql } from 'drizzle-orm';
import { alias, union } from 'drizzle-orm/pg-core';

/**
 * The members of the household whose guardian member `guardian`'s account is, by id: of a child's
 * profile, or of the account a child has (ADR-0010 §9, clarification).
 */
export async function childrenGuardedBy(tx: Transaction, guardian: string): Promise<Set<string>> {
  const child = alias(members, 'child');
  const rows = await union(
    tx
      .select({ id: profileGuardians.memberId })
      .from(profileGuardians)
      .innerJoin(members, eq(members.accountId, profileGuardians.accountId))
      .where(eq(members.id, guardian)),
    tx
      .select({ id: child.id })
      .from(child)
      .innerJoin(accountGuardians, eq(accountGuardians.childId, child.accountId))
      .innerJoin(members, eq(members.accountId, accountGuardians.guardianId))
      .where(eq(members.id, guardian)),
  );
  return new Set(rows.map(({ id }) => id));
}

/**
 * Makes the guardians of the account that child profile `child` is linked to guard the profile too,
 * where they are members of its household, as guarding the account no longer covers it (ADR-0010 §10,
 * clarifications). One in no household with the child doesn't get it back. Its caller holds the
 * household's lock, so nobody joins or leaves meanwhile, and does this while the link is still there.
 */
export async function returnGuardians(
  tx: Transaction,
  { householdId, child }: { householdId: string; child: string },
) {
  const guardian = alias(members, 'guardian');
  const here = await tx
    .select({ accountId: accountGuardians.guardianId })
    .from(members)
    .innerJoin(accountGuardians, eq(accountGuardians.childId, members.accountId))
    .innerJoin(guardian, eq(guardian.accountId, accountGuardians.guardianId))
    .where(and(eq(members.id, child), eq(members.role, 'child')));
  if (here.length === 0) return;
  await tx
    .insert(profileGuardians)
    .values(here.map(({ accountId }) => ({ householdId, memberId: child, accountId })))
    .onConflictDoNothing();
}

/**
 * Whether another guardian of child profile `child` than member `actor` has a say in changes to it
 * (ADR-0029): every guardian has, except one who left the household themself. Their last membership
 * tells: they left if it ended and the activity log doesn't show that a head removed them (ADR-0018
 * §5), or unlinked an account since, which the log doesn't say whose it was. One without a membership
 * here, now or before, keeps their say, as does one whose account a head unlinked.
 */
export async function anotherGuardianHasASay(
  tx: Transaction,
  { child, actor }: { child: string; actor: string },
): Promise<boolean> {
  const memberships = await tx
    .select({
      account: profileGuardians.accountId,
      member: members.id,
      leftAt: members.leftAt,
      removal: activityLog.id,
    })
    .from(profileGuardians)
    .leftJoin(
      members,
      or(
        eq(members.accountId, profileGuardians.accountId),
        eq(members.formerAccountId, profileGuardians.accountId),
      ),
    )
    .leftJoin(
      activityLog,
      or(
        and(eq(activityLog.subjectId, members.id), eq(activityLog.action, 'member.removed')),
        and(eq(activityLog.action, 'account.unlinked'), gte(activityLog.at, members.leftAt)),
      ),
    )
    .where(eq(profileGuardians.memberId, child))
    .orderBy(sql`${members.leftAt} asc nulls last`);
  // The one they have now comes last, or else the one that ended last.
  const last = new Map(memberships.map((membership) => [membership.account, membership]));
  return [...last.values()].some(
    ({ member, leftAt, removal }) => member !== actor && (leftAt === null || removal !== null),
  );
}
