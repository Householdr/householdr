import {
  announceChange,
  assignments,
  inHousehold,
  nextVersion,
  plans,
  type Transaction,
} from '@householdr/db';
import { planWeek, type PlanWeek } from '@householdr/domain';
import { and, eq, isNotNull } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import { notify } from '../notifications/notify';
import { mayDraft, weekInput, type PlanContext } from './planning';

/** What publishing sends (CODE-12): the week, and for a head, the version of the draft they saw. */
const publishInput = v.object({
  ...weekInput.entries,
  version: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
});

type PublishPlanResult =
  | { ok: true }
  /** Only heads publish early, once signed in with two factors, besides the scheduler. */
  | { ok: false; error: 'not-allowed' }
  /** Not a day, or a head's without the version of the draft they saw. */
  | { ok: false; error: 'invalid' }
  /** The week has no draft: none was made, as for a week the household is away for. */
  | { ok: false; error: 'not-found' }
  /** The draft was drafted again since the head saw it, so nothing was published (ADR-0019 §5). */
  | { ok: false; error: 'conflict' };

/**
 * Publishes the draft of the plan week of `week`, any of its days (ADR-0006 §2): every member sees
 * it from now on, and it is frozen (§3). The scheduler does it at the household's publish time; a
 * head can do it earlier, for the draft they saw. Each member with an occurrence in it is notified,
 * but for the head who published it (ADR-0014 §2, clarification). A plan published already stays
 * as it was.
 */
export async function publishPlan(
  context: PlanContext,
  input: unknown,
): Promise<PublishPlanResult> {
  const parsed = v.safeParse(publishInput, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { version } = parsed.output;
  const byHead = context.member !== 'scheduler';
  if (byHead && version === undefined) return { ok: false, error: 'invalid' };
  return inHousehold(context.db, context.householdId, async (tx): Promise<PublishPlanResult> => {
    const { planning, actor } = await holdHousehold(tx, context);
    if (!mayDraft(actor)) return { ok: false, error: 'not-allowed' };
    const { calendar } = planning;
    const week = planWeek(parsed.output.week, calendar);
    const [plan] = await tx
      .select({ id: plans.id, status: plans.status, version: plans.version })
      .from(plans)
      .where(eq(plans.weekStart, week.start.toString()));
    if (!plan) return { ok: false, error: 'not-found' };
    // Publishing twice changes nothing (CODE-19).
    if (plan.status === 'published') return { ok: true };
    if (byHead && plan.version !== version) return { ok: false, error: 'conflict' };
    const now = context.clock.now();
    await publishDraft(tx, {
      householdId: context.householdId,
      plan: plan.id,
      week,
      now,
      actor: context.member === 'scheduler' ? undefined : context.member.id,
    });
    return { ok: true };
  });
}

/**
 * Publishes draft `plan` of `week`, as `actor`, or the scheduler without one, and notifies whoever
 * has something in it. Its caller holds the household's planning lock.
 */
export async function publishDraft(
  tx: Transaction,
  {
    householdId,
    plan,
    week,
    now,
    actor,
  }: {
    householdId: string;
    plan: string;
    week: PlanWeek;
    now: Temporal.Instant;
    actor: string | undefined;
  },
) {
  await tx
    .update(plans)
    .set({
      status: 'published',
      publishedAt: new Date(now.epochMilliseconds),
      version: nextVersion(plans),
    })
    .where(and(eq(plans.id, plan), eq(plans.status, 'draft')));
  // Each member with an occurrence in it hears of it (ADR-0006 §5, ADR-0014 §2).
  const given = await tx
    .select({ id: assignments.id, memberId: assignments.memberId })
    .from(assignments)
    .where(and(eq(assignments.planId, plan), isNotNull(assignments.memberId)));
  const assigned = new Set(given.flatMap(({ memberId }) => (memberId ? [memberId] : [])));
  await notify(tx, householdId, now, actor, {
    event: { kind: 'plan.published', assigned },
    week: week.start,
    given: given.map(({ id }) => id),
  });
  await announceChange(tx, 'plan', actor);
}
