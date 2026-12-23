import {
  isPaused,
  membership,
  type Clock,
  type HouseholdsContext,
  type Member,
} from '@householdr/application';

/**
 * What the guard finds for the signed-in account in household `id` (ADR-0017 §2): the member it is
 * there; `paused`, for a member of a household nobody can run, whose pages only say so; or null,
 * whether or not the household exists.
 */
export async function householdAccess(
  context: HouseholdsContext & { clock: Clock },
  accountId: string,
  id: string,
): Promise<Member | 'paused' | null> {
  const member = await membership(context, accountId, id);
  // Its adults with an account are suspended, so only a child gets here (ADR-0018 §8).
  if (member?.role === 'child' && (await isPaused(context, id))) return 'paused';
  return member;
}
