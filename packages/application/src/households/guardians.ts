import { activityLog, members, profileGuardians, type Transaction } from '@householdr/db';
import { and, eq, or, sql } from 'drizzle-orm';

/**
 * Whether another guardian of child profile `child` than member `actor` has a say in changes to it
 * (ADR-0029): every guardian has, except one who left the household themself. Their last membership
 * tells: they left if it ended and the activity log doesn't show that a head removed them (ADR-0018
 * §5). One without a membership here, now or before, keeps their say.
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
      and(eq(activityLog.subjectId, members.id), eq(activityLog.action, 'member.removed')),
    )
    .where(eq(profileGuardians.memberId, child))
    .orderBy(sql`${members.leftAt} asc nulls last`);
  // The one they have now comes last, or else the one that ended last.
  const last = new Map(memberships.map((membership) => [membership.account, membership]));
  return [...last.values()].some(
    ({ member, leftAt, removal }) => member !== actor && (leftAt === null || removal !== null),
  );
}
