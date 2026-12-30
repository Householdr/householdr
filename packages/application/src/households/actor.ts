import { members, type Transaction } from '@householdr/db';
import type { Member } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import { planningOf, type PlanContext, type Planning } from '../plans/planning';
import { isCurrentMember } from './former-members';

/**
 * The member acting, as they are in `tx` and not as the guard found them when the request came in:
 * their role now, and without an account once they left, so `can` allows them nothing (ADR-0017 §2).
 * Its caller holds what their role changes under, the household (`holdHousehold`).
 */
async function actorNow(tx: Transaction, member: Member): Promise<Member> {
  const [now] = await tx
    .select({ role: members.role, accountId: members.accountId })
    .from(members)
    .where(and(eq(members.id, member.id), isCurrentMember));
  return { ...member, role: now?.role ?? member.role, hasAccount: !!now?.accountId };
}

/**
 * The first step of a use case that changes something in a household: holds the household until the
 * transaction ends, before any member's row, and then reads who acts. Nobody's role changes, and
 * nobody leaves, without holding it too, so what `can` says of `actor` is still so when the change is
 * written. The scheduler, which drafts and publishes plans too, stays who it is.
 */
export async function holdHousehold(
  tx: Transaction,
  context: { member: Member },
): Promise<{ planning: Planning; actor: Member }>;
export async function holdHousehold(
  tx: Transaction,
  context: Pick<PlanContext, 'member'>,
): Promise<{ planning: Planning; actor: PlanContext['member'] }>;
export async function holdHousehold(tx: Transaction, { member }: Pick<PlanContext, 'member'>) {
  const planning = await planningOf(tx, { lock: true });
  return { planning, actor: member === 'scheduler' ? member : await actorNow(tx, member) };
}
