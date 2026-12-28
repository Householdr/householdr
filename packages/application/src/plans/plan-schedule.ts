import {
  inHousehold,
  ledgerEntries,
  plans,
  queueJob,
  startedHouseholds,
  type Database,
  type JobQueue,
} from '@householdr/db';
import { duePlanStep, householdDate, nextPlanWeek, planWeek } from '@householdr/domain';
import { and, eq, lte, notExists } from 'drizzle-orm';
import { eachHousehold } from '../households/each-household';
import { onlyMemberOf } from '../households/household-of-one';
import type { Clock, Flags, Logger } from '../ports';
import { dueToClose } from './closing';
import { awayIn, planningOf } from './planning';

/**
 * What the scheduler needs: the database, the time, the queue it puts the steps on, and where
 * errors are logged.
 */
export interface ScheduleContext {
  db: Database;
  clock: Clock;
  queue: JobQueue;
  logger: Logger;
  flags?: Flags;
}

/**
 * Queues the plan steps that are due now (ADR-0006 §2, ADR-0008 §10): for each household past
 * setup, drafting its next plan week once the draft time has come, and publishing that draft once
 * the publish time has come; once a plan week has begun, closing as missed what its plan doesn't
 * carry over (ADR-0002 §2, clarifications); and once a plan week is over, settling it into the
 * ledger while it has a published plan not settled yet (ADR-0002 §1, §7): every such week, also
 * those missed while the scheduler was down (§1, clarification). Settling doesn't wait for closing:
 * both come as the next week begins. It catches up on the week that has begun too (ADR-0006 §2,
 * clarification): if the scheduler missed its times, as when it was down, that week is drafted, and
 * its draft published, as soon as it runs again. All in the household's own time zone and week.
 * Each step is queued by its household and week, so a tick that runs twice queues it once. Returns
 * how many it queued. One household's error doesn't keep the others' steps from being queued
 * (`eachHousehold`).
 */
export async function queueDuePlanSteps(context: ScheduleContext): Promise<number> {
  const now = context.clock.now();
  let queued = 0;
  // Households in setup get no plan (ADR-0007 §2); each is read in its own transaction.
  const failure = { logger: context.logger, event: 'plan-steps.failed' };
  await eachHousehold(await startedHouseholds(context.db), failure, (householdId) =>
    inHousehold(context.db, householdId, async (tx) => {
      const planning = await planningOf(tx);
      const { calendar } = planning;
      const only = await onlyMemberOf(tx, context.flags);
      const thisWeek = planWeek(householdDate(now, calendar.timeZone), calendar);
      for (const week of [thisWeek, nextPlanWeek(now, calendar)]) {
        const [plan] = await tx
          .select({ status: plans.status })
          .from(plans)
          .where(eq(plans.weekStart, week.start.toString()));
        const step = duePlanStep(now, week, plan?.status, {
          ...planning,
          // Nobody checks the draft of a household of one, its first one either (ADR-0036 §3).
          startedNow: planning.startedNow && only === undefined,
          away: await awayIn(tx, week, only),
        });
        if (!step) continue;
        const job = { household: householdId, week: week.start.toString() };
        await queueJob(context.queue, tx, step === 'draft' ? 'plan-draft' : 'plan-publish', job);
        queued++;
      }
      if ((await dueToClose(tx, now, calendar.timeZone)).length > 0) {
        const job = { household: householdId, week: thisWeek.start.toString() };
        await queueJob(context.queue, tx, 'plan-close', job);
        queued++;
      }
      // Every week over, up to the one that ended as this one began, with a published plan that
      // isn't settled yet.
      const over = await tx
        .select({ week: plans.weekStart })
        .from(plans)
        .where(
          and(
            lte(plans.weekEnd, thisWeek.start.toString()),
            eq(plans.status, 'published'),
            notExists(
              tx
                .select({ id: ledgerEntries.id })
                .from(ledgerEntries)
                .where(
                  and(
                    eq(ledgerEntries.kind, 'settlement'),
                    eq(ledgerEntries.week, plans.weekStart),
                  ),
                ),
            ),
          ),
        );
      for (const { week } of over) {
        await queueJob(context.queue, tx, 'plan-settle', { household: householdId, week });
        queued++;
      }
    }),
  );
  return queued;
}
