import { assignments, occurrences, type Transaction, scheduleDate } from '@householdr/db';
import { householdDate, occurrenceId, weekOccurrences } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import { onlyMemberOf } from '../households/household-of-one';
import { notifyPlanChanged } from '../notifications/notify';
import { allocateInto } from './allocate-into';
import { removeUnplanned, tasksOf } from './draft-plan';
import { plansFrom, type Change } from './next-time';
import { awayIn, type Planning } from './planning';

/**
 * Puts occurrence `occurrence`, done ahead of its week at `doneAt` and taken back by `actor`, in the
 * plan made without it since, draft or published (ADR-0002 §4, clarification): allocated on its own,
 * as a one-off task added mid-week is (ADR-0006 §3). Whoever gets it in a published plan is
 * told their plan changed (ADR-0014 §2). Nothing happens to one that a plan has. One that belongs in
 * no plan made yet goes: drafting its week finds it again. Its caller holds the household's planning
 * lock, and has opened the occurrence and, for a task counted from when it was last done, planned
 * its next time.
 */
export async function backInPlans(
  tx: Transaction,
  { householdId, planning, now, actor }: Change & { planning: Planning },
  occurrence: string,
  doneAt: Date,
) {
  const [row] = await tx
    .select({ taskId: occurrences.taskId, date: scheduleDate, planned: assignments.id })
    .from(occurrences)
    .leftJoin(assignments, eq(assignments.occurrenceId, occurrences.id))
    .where(eq(occurrences.id, occurrence))
    .limit(1);
  if (!row || row.planned !== null) return;
  const { calendar } = planning;
  const task = (await tasksOf(tx, calendar.timeZone)).find((t) => t.task.id === row.taskId)?.task;
  if (task && task.recurrence.kind !== 'sinceLastDone') {
    const id = occurrenceId(row.taskId, Temporal.PlainDate.from(row.date));
    const only = await onlyMemberOf(tx, planning.flags);
    const today = householdDate(now, calendar.timeZone);
    for (const { plan, week } of await plansFrom(tx, today)) {
      const begun = Temporal.PlainDate.compare(week.start, today) <= 0;
      if (begun || plan.draftedAt < doneAt) continue;
      const back = weekOccurrences({
        week: week.start,
        calendar,
        tasks: [task],
        open: [],
        placedEarlier: new Set(),
        away: await awayIn(tx, week, only),
        now,
      }).occurrences.find((o) => o.id === id);
      if (!back) continue;
      const change = await allocateInto(
        tx,
        { householdId, planning, plan, now, actor },
        back,
        task,
      );
      if (plan.status === 'published' && change) {
        await notifyPlanChanged(tx, householdId, now, actor, {
          week: week.start,
          changes: [change],
        });
      }
      break;
    }
  }
  await removeUnplanned(tx);
}
