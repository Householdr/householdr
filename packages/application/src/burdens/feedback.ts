import {
  completionCredits,
  completions,
  feedback,
  inHousehold,
  members,
  occurrences,
  plans,
  tasks,
  type Transaction,
} from '@householdr/db';
import { asksFeedback, can } from '@householdr/domain';
import { and, asc, eq, isNull } from 'drizzle-orm';
import * as v from 'valibot';
import { thisPlanWeek } from '../completions/completion-week';
import type { HouseholdContext } from '../households/context';
import { isCurrentMember } from '../households/former-members';
import { onlyMemberOf } from '../households/household-of-one';
import { burdenTasks, memberBurdens } from './household-burdens';

// How a task was, asked of whoever just did it (ADR-0003 §3b, clarification). Only they ever learn
// that it was asked: no event, notification or log entry tells of it, or of the answer (§5).

const completion = v.pipe(v.string(), v.uuid());

/**
 * What member `memberId` did and logged themselves of the recurring tasks still in the household,
 * oldest first: the credit's id, which nobody ever sees, the completion, its task and its plan week.
 */
const ownCompletions = (tx: Transaction, memberId: string) =>
  tx
    .select({
      credit: completionCredits.id,
      completion: completions.id,
      task: occurrences.taskId,
      week: plans.weekStart,
    })
    .from(completions)
    .innerJoin(
      completionCredits,
      and(
        eq(completionCredits.completionId, completions.id),
        eq(completionCredits.memberId, memberId),
      ),
    )
    .innerJoin(occurrences, eq(occurrences.id, completions.occurrenceId))
    .innerJoin(plans, eq(plans.id, completions.planId))
    .innerJoin(
      tasks,
      and(eq(tasks.id, occurrences.taskId), isNull(tasks.once), eq(tasks.removed, false)),
    )
    .where(eq(completions.loggedBy, memberId))
    .orderBy(asc(completions.at), asc(completionCredits.id));

/**
 * Whether to ask the member how the task of `completionId` was, which they just did: about some of
 * what they did and logged themselves, a few times a week at most, while the app is still unsure
 * how hard that task is for them. Never about one they answered for already.
 */
export async function feedbackAsked(
  context: HouseholdContext,
  completionId: string,
): Promise<boolean> {
  const self = context.member;
  if (!can(self, { action: 'comparison.play', member: self })) return false;
  if (!v.is(completion, completionId)) return false;
  return inHousehold(context.db, context.householdId, async (tx) => {
    // Alone, how hard it was divides nothing (ADR-0036 §2).
    if ((await onlyMemberOf(tx, context.flags)) !== undefined) return false;
    const { today, start } = await thisPlanWeek(tx, context.clock.now());
    const own = (await ownCompletions(tx, self.id)).filter(({ week }) => week === start.toString());
    const done = own.find((one) => one.completion === completionId);
    if (!done) return false;
    const answers = await tx
      .select({ completion: feedback.completionId })
      .from(feedback)
      .where(eq(feedback.memberId, self.id));
    const answered = new Set(answers.map((answer) => answer.completion));
    const { estimates } = await memberBurdens(tx, self.id, await burdenTasks(tx, today));
    return asksFeedback(
      own.map((one) => ({
        id: one.credit,
        uncertainty: estimates.get(one.task)?.uncertainty ?? 0,
        answered: answered.has(one.completion),
      })),
      done.credit,
    );
  });
}

/** What an answer sends (CODE-12): which completion it is about, and how the task was. */
const feedbackInput = v.object({
  completion,
  answer: v.picklist(['easier', 'about right', 'harder']),
});

type GiveFeedbackResult =
  | { ok: true }
  /** Only a member with an account answers, for themselves (ADR-0003 §5, ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' }
  | { ok: false; error: 'invalid' }
  /** Not one they did and logged themselves, or it was undone or its task removed since. */
  | { ok: false; error: 'not-found' };

/**
 * Records how a task was for the member who did it: easier than usual, about right or harder, as
 * evidence of their own, with the task's estimate at that moment, which the answer is relative to
 * (ADR-0003 §3b, §4). One answer for each completion: one sent again changes nothing.
 */
export async function giveFeedback(
  context: HouseholdContext,
  input: unknown,
): Promise<GiveFeedbackResult> {
  const self = context.member;
  if (!can(self, { action: 'comparison.play', member: self })) {
    return { ok: false, error: 'not-allowed' };
  }
  const parsed = v.safeParse(feedbackInput, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { completion: completionId, answer } = parsed.output;
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<GiveFeedbackResult> => {
    // Held, so that nothing is kept of someone who leaves meanwhile, whose answers go (ADR-0012 §5).
    const [member] = await tx
      .select({ id: members.id })
      .from(members)
      .where(and(eq(members.id, self.id), isCurrentMember))
      .for('no key update');
    // And so that an undo, which takes the answer with it, waits or has been.
    await tx
      .select({ id: completions.id })
      .from(completions)
      .where(eq(completions.id, completionId))
      .for('key share');
    const done = (await ownCompletions(tx, self.id)).find((one) => one.completion === completionId);
    if (!member || !done) return { ok: false, error: 'not-found' };
    const now = context.clock.now();
    const { today } = await thisPlanWeek(tx, now);
    const { estimates } = await memberBurdens(tx, self.id, await burdenTasks(tx, today));
    const estimate = estimates.get(done.task);
    if (!estimate) return { ok: false, error: 'not-found' };
    await tx
      .insert(feedback)
      .values({
        householdId,
        memberId: self.id,
        completionId,
        answer,
        estimate: estimate.theta,
        answeredAt: new Date(now.epochMilliseconds),
      })
      .onConflictDoNothing({ target: [feedback.completionId, feedback.memberId] });
    return { ok: true };
  });
}
