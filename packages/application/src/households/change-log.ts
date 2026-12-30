import { activityLog, type ActivityAction, type Transaction } from '@householdr/db';
import type { Member } from '@householdr/domain';
import type { Planning } from '../plans/planning';
import type { HouseholdContext } from './context';

/** What a head sets for a member, which the activity log shows (ADR-0018 §5). */
type SetForMember = Extract<
  ActivityAction,
  | 'share.changed'
  | 'temporary-share.added'
  | 'temporary-share.removed'
  | 'absence.added'
  | 'absence.removed'
  | 'unavailable.reported'
  | 'unavailable.ended'
  | 'pattern.changed'
  | 'member.removed'
  | 'profile.deleted'
  | 'account.unlinked'
  | 'profile.corrected'
  | 'balance.corrected'
  | 'approval.changed'
  | 'limits.changed'
  | 'swap.proposed'
  | 'swap.answered'
  | 'swap.withdrawn'
>;

/**
 * How a change a head makes for a member is logged (ADR-0018 §5): once the household has started,
 * as an entry of its own that names the member, unless none is given, and never a value; before, not at all, since the
 * start entry lists what was set then (ADR-0007 §2, ADR-0018 §5, clarifications). It takes what
 * `holdHousehold` gives, which Start waits for too, so a change is either listed at Start or logged on
 * its own, never neither.
 */
export function changeLog(
  tx: Transaction,
  context: Pick<HouseholdContext, 'householdId' | 'clock'>,
  { planning, actor }: { planning: Planning; actor: Pick<Member, 'id'> },
) {
  return async (action: SetForMember, subjectId: string | null) => {
    if (!planning.firstWeek) return;
    await tx.insert(activityLog).values({
      householdId: context.householdId,
      at: new Date(context.clock.now().epochMilliseconds),
      actorId: actor.id,
      action,
      subjectId,
    });
  };
}
