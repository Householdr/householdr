import { members, type Transaction } from '@householdr/db';
import { ruleAgainst, type RuleAgainst } from '@householdr/domain';
import { rulesByTask } from './task-rules';

/**
 * Which rule of a task, as heads have it set now, keeps it from a member in the plan week from
 * `weekStart`, if any, for giving a task to someone after its plan is made (ADR-0001 §7,
 * clarification). Only heads see constraints (§3), so anyone else may learn only of their own. In a
 * household of one, none counts for its `only` member (ADR-0036 §2).
 */
export async function rulesAgainst(
  tx: Transaction,
  only?: string,
): Promise<(task: string, member: string, weekStart: string) => RuleAgainst | null> {
  const rules = await rulesByTask(tx, only);
  const born = new Map(
    (await tx.select({ id: members.id, birthDate: members.birthDate }).from(members)).map((row) => [
      row.id,
      row.birthDate,
    ]),
  );
  return (task, member, weekStart) => {
    const birthDate = born.get(member);
    return ruleAgainst(
      { id: member, ...(birthDate && { birthDate: Temporal.PlainDate.from(birthDate) }) },
      rules.get(task) ?? { constraints: new Map() },
      Temporal.PlainDate.from(weekStart),
    );
  };
}
