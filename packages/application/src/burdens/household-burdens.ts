import {
  comparisons,
  completions,
  feedback,
  occurrences,
  schedules,
  tasks,
  type Transaction,
} from '@householdr/db';
import {
  estimateBurdens,
  intervalTimesPerYear,
  timesPerYear,
  type BurdenEstimate,
  type Evidence,
} from '@householdr/domain';
import { and, eq, isNull } from 'drizzle-orm';
import { scheduleOf } from '../tasks/stored-schedule';
import { taskNameOf } from '../tasks/task-name';

/**
 * The household's tasks as burden estimates see them (ADR-0003 §1–§2): every recurring task still
 * in it, by name, starting at its stored prior (its template's seed burden when it was added if it
 * is a template's copy, or 1.0 if it is the household's own, until a head changes it; §2,
 * clarification, §3c; ADR-0007 §4, §6),
 * weighted by how often it occurs in the next 12 months from `today` (ADR-0004 §7). One-off tasks
 * come and go and aren't compared, so their burden stays 1.0 (ADR-0003 §3a, clarification).
 */
export async function burdenTasks(tx: Transaction, today: Temporal.PlainDate) {
  const rows = await tx
    .select({
      id: tasks.id,
      name: tasks.name,
      template: tasks.template,
      prior: tasks.prior,
      everyCount: tasks.everyCount,
      everyUnit: tasks.everyUnit,
      rules: schedules.rules,
      extraDates: schedules.extraDates,
      exceptionDates: schedules.exceptionDates,
    })
    .from(tasks)
    .leftJoin(schedules, eq(schedules.id, tasks.scheduleId))
    .where(and(isNull(tasks.once), eq(tasks.removed, false)));
  // How often a task comes round in a year: by its schedule, or 365 / N for a "since last done"
  // task (ADR-0004 §7–§8).
  const weightOf = ({ id, everyCount, everyUnit, ...schedule }: (typeof rows)[number]) => {
    const { rules, extraDates, exceptionDates } = schedule;
    if (rules && extraDates && exceptionDates) {
      return timesPerYear(scheduleOf({ rules, extraDates, exceptionDates }), today);
    }
    if (everyCount === null || everyUnit === null) {
      throw new Error(`Task ${id} has neither a schedule nor an interval.`);
    }
    return intervalTimesPerYear({ count: everyCount, unit: everyUnit });
  };
  return rows.map((row) => ({
    id: row.id,
    ...taskNameOf(row),
    prior: row.prior,
    weight: weightOf(row),
  }));
}

/**
 * The evidence members gave about their own burdens (ADR-0003 §3), one member's or everyone's: their
 * answers in the comparison game, and how tasks were right after they did them.
 */
async function evidenceOf(tx: Transaction, memberId?: string) {
  const compared = await tx
    .select({
      member: comparisons.memberId,
      harder: comparisons.harderTaskId,
      easier: comparisons.easierTaskId,
    })
    .from(comparisons)
    .where(memberId === undefined ? undefined : eq(comparisons.memberId, memberId));
  const said = await tx
    .select({
      member: feedback.memberId,
      task: occurrences.taskId,
      answer: feedback.answer,
      estimate: feedback.estimate,
    })
    .from(feedback)
    .innerJoin(completions, eq(completions.id, feedback.completionId))
    .innerJoin(occurrences, eq(occurrences.id, completions.occurrenceId))
    .where(memberId === undefined ? undefined : eq(feedback.memberId, memberId));
  return [
    ...compared.map(({ member, ...pair }) => ({
      member,
      evidence: { kind: 'comparison', ...pair } satisfies Evidence,
    })),
    ...said.map(({ member, ...answer }) => ({
      member,
      evidence: { kind: 'feedback', ...answer } satisfies Evidence,
    })),
  ];
}

/**
 * Member `memberId`'s burden estimates over `list`, from their own evidence only (ADR-0003 §5), and
 * their answers in the comparison game.
 */
export async function memberBurdens(
  tx: Transaction,
  memberId: string,
  list: Awaited<ReturnType<typeof burdenTasks>>,
): Promise<{
  estimates: Map<string, BurdenEstimate>;
  answers: { harder: string; easier: string }[];
}> {
  const evidence = (await evidenceOf(tx, memberId)).map((own) => own.evidence);
  return {
    estimates: estimateBurdens(list, evidence),
    answers: evidence.filter((one) => one.kind === 'comparison'),
  };
}

/**
 * Every member's burden factor on every task, as of `today` (ADR-0003 §1, §4): a fit of each
 * member's own evidence, which plans and credits charge points by (ADR-0001 §5). A member without
 * answers is at the priors, rescaled as any fit is, so a template's seed counts for them too
 * (ADR-0003 §2); a task without an estimate, such as a one-off, is at 1.0. It only ever leaves the
 * server as the member's own points (ADR-0003 §5).
 */
export async function householdBurdens(
  tx: Transaction,
  today: Temporal.PlainDate,
): Promise<(task: string, member: string) => number> {
  const list = await burdenTasks(tx, today);
  const byMember = Map.groupBy(await evidenceOf(tx), ({ member }) => member);
  const fits = new Map(
    Array.from(byMember, ([member, own]) => [
      member,
      estimateBurdens(
        list,
        own.map(({ evidence }) => evidence),
      ),
    ]),
  );
  const priors = estimateBurdens(list, []);
  return (task, member) => (fits.get(member) ?? priors).get(task)?.burden ?? 1;
}
