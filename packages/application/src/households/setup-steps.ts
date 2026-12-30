import { households, inHousehold, type Transaction } from '@householdr/db';
import {
  can,
  finishableSteps,
  reachedAfter,
  resumeAt,
  type Member,
  type SetupStep,
  type SetupTasks,
} from '@householdr/domain';
import { eq, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from './actor';
import { calendarTaskIds } from '../tasks/calendar-tasks';
import type { HouseholdContext } from './context';
import { onlyMemberOf } from './household-of-one';

/** Setting up is for heads with two factors, like starting, which ends it (ADR-0007 §2). */
const maySetUp = (actor: Member) => can(actor, { action: 'household.settings' });

type SetupRefusal =
  /** Only heads set the household up, once signed in with two factors. */
  | { ok: false; error: 'not-allowed' }
  /** It is no longer in setup. */
  | { ok: false; error: 'already-started' };

/** What decides which steps the household has. */
const setupTasks = async (tx: Transaction): Promise<SetupTasks> => ({
  calendar: (await calendarTaskIds(tx)).length > 0,
  alone: (await onlyMemberOf(tx)) !== undefined,
});

/**
 * Where setting up the household resumes: the first step none of its heads finished or skipped
 * (ADR-0007 §2, clarification), and what decides which steps it has. Whoever may not set it up
 * only learns whether it is over.
 */
export async function setupProgress(
  context: HouseholdContext,
): Promise<{ ok: true; next: SetupStep; tasks: SetupTasks } | SetupRefusal> {
  return inHousehold(context.db, context.householdId, async (tx) => {
    const [household] = await tx
      .select({ reached: households.setupStep, firstPlanWeek: households.firstPlanWeek })
      .from(households);
    if (!household) throw new Error('The household of a member is gone.');
    if (household.firstPlanWeek !== null) return { ok: false, error: 'already-started' };
    if (!maySetUp(context.member)) return { ok: false, error: 'not-allowed' };
    const tasks = await setupTasks(tx);
    return { ok: true, next: resumeAt(household.reached, tasks), tasks };
  });
}

/** What finishing a step sends (CODE-12). */
const finished = v.object({ step: v.picklist(finishableSteps) });

/**
 * Keeps that a head finished or skipped the step setting up is at, for every head of the household,
 * and gives the step it is at then (ADR-0007 §2, clarification). Going on from an earlier or later
 * one changes nothing.
 */
export async function finishSetupStep(
  context: HouseholdContext,
  input: unknown,
): Promise<{ ok: true; next: SetupStep } | SetupRefusal | { ok: false; error: 'invalid' }> {
  const parsed = v.safeParse(finished, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { step } = parsed.output;
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx) => {
    // Locked, so that it isn't started meanwhile.
    const { actor } = await holdHousehold(tx, context);
    if (!maySetUp(actor)) return { ok: false, error: 'not-allowed' };
    const [household] = await tx
      .select({ reached: households.setupStep, firstPlanWeek: households.firstPlanWeek })
      .from(households);
    if (!household) throw new Error('The household of a member is gone.');
    if (household.firstPlanWeek !== null) return { ok: false, error: 'already-started' };
    const tasks = await setupTasks(tx);
    const reached = reachedAfter(step, household.reached, tasks);
    await reachSetupStep(tx, householdId, reached);
    return { ok: true, next: resumeAt(reached, tasks) };
  });
}

/** Keeps that setting up has reached `step`, unless it was further already. */
export const reachSetupStep = (tx: Transaction, householdId: string, step: SetupStep) =>
  tx
    .update(households)
    .set({ setupStep: sql`greatest(${households.setupStep}, ${step}::smallint)` })
    .where(eq(households.id, householdId));
