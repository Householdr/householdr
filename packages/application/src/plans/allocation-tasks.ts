import type { AllocationTask } from '@householdr/domain';
import type { householdBurdens } from '../burdens/household-burdens';
import type { rulesByTask } from '../tasks/task-rules';

/**
 * Tasks as the allocator sees them for `members`, for drafting a week and for re-allocating in a
 * published plan: each member's own burden, from their answers in the comparison game, around the
 * prior of 1.0 for a custom task (ADR-0003 §1–§4); and who each is for, being old enough, and as
 * heads bound, excluded or allowed, with its link (ADR-0001 §3, §7).
 */
export function allocationTasks(
  tasks: readonly { id: string; duration: number }[],
  members: readonly { id: string }[],
  rules: Awaited<ReturnType<typeof rulesByTask>>,
  burdenOf: Awaited<ReturnType<typeof householdBurdens>>,
): AllocationTask[] {
  return tasks.map(({ id, duration }) => ({
    id,
    duration,
    burden: new Map(members.map((member) => [member.id, burdenOf(id, member.id)])),
    ...(rules.get(id) ?? { constraints: new Map() }),
  }));
}
