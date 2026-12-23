import { households, inHousehold, type Transaction } from '@householdr/db';
import {
  can,
  finishableSteps,
  resumeAt,
  stepAfter,
  type SetupStep,
  type SetupTasks,
} from '@householdr/domain';
import { eq, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { calendarTaskIds } from '../tasks/calendar-tasks';
import type { HouseholdContext } from './context';

/** Setting up is for heads with two factors, like starting, which ends it (ADR-0007 §2). */
const maySetUp = (context: HouseholdContext) =>
  can(context.member, { action: 'household.settings' });

type SetupRefusal =
  /** Only heads set the household up, once signed in with two factors. */
  | { ok: false; error: 'not-allowed' }
  /** It is no longer in setup. */
  | { ok: false; error: 'already-started' };

/** What decides which steps the household has. */
const setupTasks = async (tx: Transaction): Promise<SetupTasks> => ({
  calendar: (await calendarTaskIds(tx)).length > 0,
});

/**
 * Where setting up the household resumes: the first step none of its heads finished or skipped
 * (ADR-0007 §2, clarification), and what decides which steps it has.
 */
export async function setupProgress(
  context: HouseholdContext,
): Promise<{ ok: true; next: SetupStep; tasks: SetupTasks } | SetupRefusal> {
  if (!maySetUp(context)) return { ok: false, error: 'not-allowed' };
  return inHousehold(context.db, context.householdId, async (tx) => {
    const [household] = await tx
      .select({ reached: households.setupStep, firstPlanWeek: households.firstPlanWeek })
      .from(households);
    if (!household) throw new Error('The household of a member is gone.');
    if (household.firstPlanWeek !== null) return { ok: false, error: 'already-started' };
    const tasks = await setupTasks(tx);
    return { ok: true, next: resumeAt(household.reached, tasks), tasks };
  });
}

/** What finishing a step sends (CODE-12). */
const finished = v.object({ step: v.picklist(finishableSteps) });

/**
 * Keeps that a head finished or skipped a step, for every head of the household, and gives the one
 * after it (ADR-0007 §2, clarification). Going back to an earlier step undoes nothing.
 */
export async function finishSetupStep(
  context: HouseholdContext,
  input: unknown,
): Promise<{ ok: true; next: SetupStep } | SetupRefusal | { ok: false; error: 'invalid' }> {
  if (!maySetUp(context)) return { ok: false, error: 'not-allowed' };
  const parsed = v.safeParse(finished, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { step } = parsed.output;
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx) => {
    // Locked, so that it isn't started meanwhile.
    const [household] = await tx
      .select({ firstPlanWeek: households.firstPlanWeek })
      .from(households)
      .for('no key update');
    if (!household) throw new Error('The household of a member is gone.');
    if (household.firstPlanWeek !== null) return { ok: false, error: 'already-started' };
    const next = stepAfter(step, await setupTasks(tx));
    await reachSetupStep(tx, householdId, next);
    return { ok: true, next };
  });
}

/** Keeps that setting up has reached `step`, unless it was further already. */
export const reachSetupStep = (tx: Transaction, householdId: string, step: SetupStep) =>
  tx
    .update(households)
    .set({ setupStep: sql`greatest(${households.setupStep}, ${step}::smallint)` })
    .where(eq(households.id, householdId));
