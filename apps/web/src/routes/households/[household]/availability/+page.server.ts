import {
  addAbsence,
  addAwayPeriod,
  endUnavailable,
  removeAbsence,
  removeAwayPeriod,
  reportUnavailable,
  viewAvailability,
  type PublishedAround,
} from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { nameOf } from '#lib/template-names.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member opening it; the guard has checked that they are one
 * (ADR-0017 §2).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** What the household's own form answers to, where a member's form has their id. */
const household = 'household';

/** A form field's text, or nothing. */
const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');

/**
 * Whether a published plan has the days just changed, and the tasks there that stay with whose days
 * they are (ADR-0005 §2).
 */
const published = (result: { published?: PublishedAround | undefined }) => ({
  planned: result.published !== undefined,
  stays: result.published?.stays.map((task) => nameOf(task)) ?? [],
});

/** Who is away when, with days as `YYYY-MM-DD`, and whose days the member opening it manages. */
export const load = (async ({ locals }) => {
  const context = await householdContext(locals);
  const result = await viewAvailability(context);
  if (!result.ok) error(403);
  const days = ({
    id,
    from,
    to,
  }: {
    id: string;
    from: Temporal.PlainDate;
    to: Temporal.PlainDate;
  }) => ({
    id,
    from: from.toString(),
    to: to.toString(),
  });
  return {
    household: {
      periods: result.household.periods.map(days),
      mayManage: result.household.mayManage,
    },
    members: result.members.map(({ absences, usuallyAway, unavailableUntil, ...member }) => ({
      ...member,
      absences: absences.map(days),
      usuallyAway: usuallyAway.map(({ from, to }) => ({
        from: from.toString(),
        to: to.toString(),
      })),
      unavailableUntil: unavailableUntil?.toString() ?? null,
    })),
    plannable: { from: result.plannable.from.toString(), to: result.plannable.to.toString() },
    unavailableDays: result.unavailableDays.map((day) => day.toString()),
    // The week of each, `YYYY-MM-DD`.
    draftsBefore: result.draftsBefore.map(({ from, to }) => ({
      from: from.toString(),
      to: to.toString(),
    })),
    you: context.member.id,
  };
}) satisfies PageServerLoad;

// Each change says whose days it was about, so the page shows its outcome next to them.
export const actions = {
  // Plans days away (ADR-0005 §2).
  add: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const input = {
      member: text(form.get('member')),
      firstDay: text(form.get('firstDay')),
      lastDay: text(form.get('lastDay')),
    };
    const result = await addAbsence(context, input);
    if (result.ok) {
      return { done: 'added' as const, member: input.member, ...published(result) };
    }
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'not-found') error(404);
    // The days stay in the form (UI-10).
    return fail(400, { ...input, invalid: result.fields });
  },
  remove: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const result = await removeAbsence(context, { absence: form.get('absence') });
    const member = text(form.get('member'));
    if (result.ok) {
      return { done: 'removed' as const, member, ...published(result) };
    }
    if (result.error === 'not-allowed') error(403);
    // Removed a moment ago by someone else: the page then shows what is left.
    return { done: 'already-removed' as const, member };
  },
  // "I can't today" (ADR-0005 §3).
  unavailable: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const input = { member: text(form.get('member')), lastDay: text(form.get('lastDay')) };
    const result = await reportUnavailable(context, input);
    if (result.ok) return { done: 'unavailable' as const, member: input.member };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'not-found') error(404);
    // Only a day the page didn't offer, such as one that has passed since it was loaded.
    return fail(400, { member: input.member, unavailableDay: true });
  },
  // "I can after all" (ADR-0005 §3, clarification).
  available: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const member = text((await request.formData()).get('member'));
    const result = await endUnavailable(context, { member });
    if (result.ok) {
      return {
        done: 'available' as const,
        member,
        today: result.today.map((task) => nameOf(task)),
      };
    }
    if (result.error === 'not-allowed') error(403);
    // Ended a moment ago, or over by now: the page then shows that they can.
    return { done: 'already-available' as const, member };
  },
  // Marks the whole household away (ADR-0005 §5); `member` is the household's own form.
  addAway: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const input = { firstDay: text(form.get('firstDay')), lastDay: text(form.get('lastDay')) };
    const result = await addAwayPeriod(context, input);
    if (result.ok) {
      return { done: 'added' as const, member: household, ...published(result) };
    }
    if (result.error === 'not-allowed') error(403);
    // The days stay in the form (UI-10).
    return fail(400, { ...input, member: household, invalid: result.fields });
  },
  removeAway: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const result = await removeAwayPeriod(context, {
      period: (await request.formData()).get('period'),
    });
    if (result.ok) {
      return { done: 'removed' as const, member: household, ...published(result) };
    }
    if (result.error === 'not-allowed') error(403);
    return { done: 'already-removed' as const, member: household };
  },
} satisfies Actions;
