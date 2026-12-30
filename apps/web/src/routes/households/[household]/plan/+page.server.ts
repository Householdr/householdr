import {
  answerSwap,
  byWhen,
  completeOccurrence,
  datesRunOut,
  draftPlan,
  feedbackAsked,
  giveFeedback,
  moveAssignment,
  proposeSwap,
  publishPlan,
  undoCompletion,
  viewPlan,
  withdrawSwap,
  type ChangeType,
  type HouseholdContext,
  type PlanCompletion,
  type WeekPlan,
} from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { byName, nameOf } from '#lib/template-names.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member opening its plan; the guard has checked that they are one
 * of its members (ADR-0017 §2).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/**
 * A completion as page data: its day as `YYYY-MM-DD`, its moment as epoch milliseconds. Whether it
 * waits for approval shows only once that is released (CODE-20).
 */
const completionData = (
  { id, day, when, at, doers, loggedBy, waits, mayUndo }: PlanCompletion,
  approval: boolean,
) => ({
  id,
  day: day.toString(),
  when,
  at: at?.epochMilliseconds ?? null,
  doers,
  loggedBy,
  waits: approval && waits,
  mayUndo,
});

/** Where a task stands today, as page data: a last day as `YYYY-MM-DD`. */
const placeData = (place: WeekPlan['unassigned'][number]['place'], today: Temporal.PlainDate) =>
  place.in === 'can wait'
    ? { in: place.in, by: place.by.toString(), isToday: place.by.equals(today) }
    : { in: place.in };

/**
 * A week's tasks in the order the plan shows them: by when, as `viewPlan` has them, then by name in
 * the reader's language (ADR-0016 §6).
 */
const inOrder = <T extends Omit<WeekPlan['unassigned'][number], 'cause'>>(
  items: readonly T[],
): T[] => {
  const locale = getLocale();
  return items.toSorted(
    (a, b) =>
      byWhen(a, b) ||
      nameOf(a.task).localeCompare(nameOf(b.task), locale) ||
      a.id.localeCompare(b.id),
  );
};

/**
 * A week's plan as page data for its member `you` on the day `today`: days as `YYYY-MM-DD`, a moment
 * as epoch milliseconds.
 */
const weekData = (
  plan: WeekPlan | null,
  { you, today, approval }: { you: string; today: Temporal.PlainDate; approval: boolean },
) => {
  if (!plan) return null;
  const item = (i: Omit<WeekPlan['unassigned'][number], 'cause'>) => ({
    id: i.id,
    occurrence: i.occurrence,
    task: nameOf(i.task),
    date: i.date.toString(),
    anyDay: i.anyDay,
    isDueLater: i.dueOn !== null,
    forToday: i.place.in === 'today',
    over: i.over,
    // A task at set times shows its window, as epoch milliseconds (ADR-0004 §4, ADR-0018 §3).
    window:
      i.fixed && !i.anyDay
        ? { start: i.window.start.epochMilliseconds, end: i.window.end.epochMilliseconds }
        : null,
    completable: i.completable,
    completion: i.completion ? completionData(i.completion, approval) : null,
    // What moving it sends, for a head who may (ADR-0006 §2–§3, ADR-0019 §5).
    move: i.movable ? { version: i.version } : null,
    // Whether the reader may offer it in a swap (ADR-0002 §5).
    swappable: i.swappable,
  });
  return {
    start: plan.start.toString(),
    last: plan.end.subtract({ days: 1 }).toString(),
    status: plan.status,
    version: plan.version,
    publishAt: plan.publishAt?.epochMilliseconds ?? null,
    members: plan.members.map(({ id, name, actsFor, assignments }) => ({
      id,
      name,
      // Whose tasks a head marks done for them (ADR-0006 §4).
      actsFor,
      assignments: inOrder(assignments).map((a) => ({
        ...item(a),
        // Only of their own: of another's it would tell that they missed one (ADR-0006 §5).
        place: id === you ? placeData(a.place, today) : null,
        cost: a.cost,
        reason: a.reason,
      })),
    })),
    unassigned: inOrder(plan.unassigned).map((u) => ({ ...item(u), cause: u.cause })),
    joinedSince: plan.joinedSince,
    awayChanged: plan.awayChanged,
    youJoinedSince: plan.youJoinedSince,
    alsoDone: plan.alsoDone.map(({ occurrence, task, date, completion }) => ({
      occurrence,
      task: nameOf(task),
      date: date?.toString() ?? null,
      completion: completionData(completion, approval),
    })),
  };
};

/** This week's and next week's plans, as the member opening them may see them (ADR-0006 §2). */
export const load = (async ({ locals }) => {
  const context = await householdContext(locals);
  const result = await viewPlan(context);
  if (!result.ok) error(403);
  const approval = locals.flags['child-approval'];
  const reader = {
    you: context.member.id,
    today: result.nextDay.toPlainDate().subtract({ days: 1 }),
    approval,
  };
  const runOut = await datesRunOut(context);
  return {
    household: result.household,
    timeZone: result.timeZone,
    // How long, as the device's own clock may be wrong.
    nextDayIn: result.nextDay.epochMilliseconds - context.clock.now().epochMilliseconds,
    thisWeek: weekData(result.thisWeek, reader),
    nextWeek: weekData(result.nextWeek, reader),
    mayPublish: result.mayPublish,
    swaps: result.swaps,
    // For a head to give new dates to (ADR-0042 §3).
    runOut: runOut.flatMap(({ tasks, last }) => {
      const named = byName(tasks.map((task) => ({ id: task.id, name: nameOf(task) })));
      // The one it names first is the one it leads to.
      const [task] = named;
      return task ? [{ task, names: named.map(({ name }) => name), last: last.toString() }] : [];
    }),
    // From the plan, as from the tasks page.
    mayAddOneOffs: result.mayAddOneOffs,
    you: context.member.id,
    live: ['completion', 'plan', 'draft', 'household'] satisfies ChangeType[],
  };
}) satisfies PageServerLoad;

/** A field of `form` as text, or empty. */
const field = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
};

/**
 * Whether a completion kept while there was no connection isn't `member`'s, as someone else signed in
 * before it was sent: `by` is who made it (ADR-0019 §7, clarification).
 */
const someoneElses = (form: FormData, member: string) =>
  form.has('by') && field(form, 'by') !== member;

/**
 * What completing occurrence `occurrence` came to, for the page to show next to it. Whether to ask
 * the member how it was, which only this answer to their own form says (ADR-0003 §3b). Who did it
 * already, if someone did; whom its task's rules keep it from; why else it can't be done: closed,
 * gone, or not in this week's plan.
 */
async function completed(
  context: HouseholdContext,
  occurrence: string,
  result: Awaited<ReturnType<typeof completeOccurrence>>,
) {
  if (result.ok) {
    const { completionId } = result;
    const ask = await feedbackAsked(context, completionId);
    return { occurrence, completed: true, ...(ask && { ask: completionId }) };
  }
  if (result.error === 'not-allowed') error(403);
  if (result.error === 'invalid') error(400);
  if (result.error === 'already-done') {
    return fail(409, { occurrence, problem: result.error, doers: result.doers });
  }
  if (result.error === 'not-for-them') {
    return fail(409, { occurrence, problem: result.error, members: result.members });
  }
  if (result.error === 'week-over') return fail(409, { occurrence, problem: result.error });
  return fail(409, { occurrence, problem: 'not-completable' as const });
}

export const actions = {
  // A head publishes the draft they see early (ADR-0006 §2).
  publish: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const week = field(form, 'week');
    const result = await publishPlan(context, { week, version: Number(form.get('version')) });
    // Each outcome says which week it was about, so the page shows it there.
    if (result.ok) return { week, published: true };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') error(400);
    // Drafted again since the head saw it, or gone: the page then shows what there is.
    return fail(409, { week, problem: result.error });
  },

  // A head drafts a week again, as when someone joined after its draft was made (ADR-0002 §1,
  // clarification): the new draft replaces it.
  redraft: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const week = field(await request.formData(), 'week');
    const result = await draftPlan(context, { week });
    if (result.ok) return { week, redrafted: true };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') error(400);
    // Published or no longer drafted in the meantime: the page then shows what there is.
    return fail(409, { week, problem: 'redraft-gone' as const });
  },

  // A head gives a task to someone else: in a draft, or after publishing (ADR-0006 §2–§3). In a
  // draft, also to nobody.
  move: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const occurrence = field(form, 'occurrence');
    // Which week's: a task carried over is in this week's plan and in next week's draft.
    const assignment = field(form, 'assignment');
    const member = field(form, 'member');
    const nobody = member === 'nobody';
    const result = await moveAssignment(context, {
      assignment,
      version: Number(form.get('version')),
      member: nobody ? null : member,
      despiteRule: form.get('despiteRule') === 'true',
    });
    if (result.ok) {
      return nobody
        ? { occurrence, assignment, unassigned: true }
        : { occurrence, assignment, moved: true };
    }
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') error(400);
    // Not theirs by the task's rules: the head is warned, and can go ahead (ADR-0001 §7).
    if (result.error === 'against-rule') {
      return fail(409, {
        occurrence,
        assignment,
        problem: result.error,
        rule: result.rule,
        member,
      });
    }
    if (result.error === 'already-theirs') {
      return fail(409, { occurrence, assignment, problem: result.error });
    }
    // Changed or gone in the meantime: the page then shows what there is.
    return fail(409, {
      occurrence,
      assignment,
      problem: result.error === 'conflict' ? ('move-conflict' as const) : ('not-movable' as const),
    });
  },

  // Offers a task to another member, for one of theirs or nothing (ADR-0002 §5). The choice is
  // `member:assignment`, the assignment empty for a hand-off.
  propose: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const occurrence = field(form, 'occurrence');
    const [to = '', take = ''] = field(form, 'choice').split(':');
    const result = await proposeSwap(context, {
      from: field(form, 'from'),
      give: field(form, 'give'),
      to,
      ...(take ? { take } : {}),
    });
    if (result.ok) return { occurrence, proposed: true };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') error(400);
    // The task asked for isn't for whoever would get it, by its rules (ADR-0002 §5).
    if (result.error === 'not-for-them') {
      return fail(409, { occurrence, problem: 'swap-not-for-them' as const, take });
    }
    // Done, moved or offered already in the meantime: the page then shows what there is.
    return fail(409, {
      occurrence,
      problem:
        result.error === 'already-proposed'
          ? ('swap-already' as const)
          : ('swap-not-swappable' as const),
    });
  },

  // Accepts or declines a swap proposed to the member, or to a profile a head or guardian answers for.
  answer: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const accept = field(form, 'answer') === 'accept';
    const swap = field(form, 'swap');
    const result = await answerSwap(context, { swap, accept });
    if (result.ok) return { answered: accept ? ('accepted' as const) : ('declined' as const) };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') error(400);
    // Answered already, it can't go through any more, or its task isn't for them by its rules.
    return fail(409, { swapProblem: result.error, swap });
  },

  // Withdraws a swap nobody answered yet, for whoever proposed it (ADR-0002 §5, clarification).
  withdraw: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const swap = field(await request.formData(), 'swap');
    const result = await withdrawSwap(context, { swap });
    if (result.ok) return { answered: 'withdrawn' as const };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') error(400);
    // Answered in the meantime: the page then shows what there is.
    return fail(409, { swapProblem: result.error, swap });
  },

  // How a task was for the member who just did it (ADR-0003 §3b).
  feedback: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const occurrence = field(form, 'occurrence');
    const result = await giveFeedback(context, {
      completion: field(form, 'completion'),
      answer: field(form, 'answer'),
    });
    if (result.ok) return { occurrence, answeredFeedback: true };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') error(400);
    // Undone in the meantime, or its task removed: the page shows what there is.
    return fail(409, { occurrence, problem: 'feedback-gone' as const });
  },

  // One tap: the member marks a task done that they did themselves (ADR-0006 §4).
  complete: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    if (someoneElses(form, context.member.id)) {
      return fail(403, { problem: 'someone-elses' as const });
    }
    const occurrence = field(form, 'occurrence');
    return completed(context, occurrence, await completeOccurrence(context, { occurrence }));
  },

  // Done by the members chosen: on someone's behalf, picked up, or together (ADR-0006 §4).
  completeBy: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    if (someoneElses(form, context.member.id)) {
      return fail(403, { problem: 'someone-elses' as const });
    }
    const occurrence = field(form, 'occurrence');
    const doers = form.getAll('doer').filter((doer) => typeof doer === 'string');
    const result = await completeOccurrence(context, { occurrence, doers });
    // With nobody chosen, the choice is what needs changing.
    if (!result.ok && result.error === 'invalid' && doers.length === 0) {
      return fail(400, { occurrence, problem: 'no-doers' as const });
    }
    return completed(context, occurrence, result);
  },

  // Undone within its week by whoever logged it, a member it credits, or a head (ADR-0006 §4).
  undo: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const occurrence = field(form, 'occurrence');
    const result = await undoCompletion(context, { completion: field(form, 'completion') });
    if (result.ok) return { occurrence, undone: true };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') error(400);
    // Undone already by someone else, or its week is over: the page shows what there is.
    return fail(409, { occurrence, problem: result.error });
  },
} satisfies Actions;
