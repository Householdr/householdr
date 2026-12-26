import { activityLog, members, profileGuardians, type Transaction } from '@householdr/db';
import { and, eq, gte, or, sql } from 'drizzle-orm';

/**
 * The guardians of child profile `child` who have a say in changes to it (ADR-0029), by account, with
 * the member each is or was here last: every guardian has, except one who left the household
 * themself. Their last membership tells: they left if it ended and the activity log doesn't show that
 * a head removed them (ADR-0018 §5), or unlinked an account since, which the log doesn't say whose it
 * was. One without a membership here, now or before, keeps their say, as does one whose account a
 * head unlinked.
 */
export async function guardiansWithASay(
  tx: Transaction,
  child: string,
): Promise<{ account: string; member: string | null }[]> {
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
  return [...last.values()].filter(({ leftAt, removal }) => leftAt === null || removal !== null);
}

/** Whether another guardian of child profile `child` than member `actor` has a say in changes to it. */
export const anotherGuardianHasASay = async (
  tx: Transaction,
  { child, actor }: { child: string; actor: string },
): Promise<boolean> => (await guardiansWithASay(tx, child)).some(({ member }) => member !== actor);
