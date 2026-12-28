import { logExtra, viewExtra, type ChangeType } from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { getLocale } from '#lib/paraglide/runtime.js';
import { authContext } from '#lib/server/auth.js';
import { nameOf } from '#lib/template-names.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member logging extra work; the guard has checked that they are one
 * of its members (ADR-0017 §2). The page exists only while its release flag is on (CODE-20).
 */
async function extraContext(locals: App.Locals) {
  if (!locals.flags['extra-work'] || !locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** The tasks extra work can be on (ADR-0002 §4, clarification). */
export const load = (async ({ locals }) => {
  const context = await extraContext(locals);
  const result = await viewExtra(context);
  if (!result.ok) error(403);
  return {
    // For the work about to be logged, so that the same form sent twice logs it once.
    id: crypto.randomUUID(),
    planned: result.planned,
    tasks: result.tasks
      .map((task) => ({ id: task.id, name: nameOf(task) }))
      .toSorted((a, b) => a.name.localeCompare(b.name, getLocale()) || a.id.localeCompare(b.id)),
    members: result.members,
    you: context.member.id,
    live: ['completion', 'plan', 'draft', 'household'] satisfies ChangeType[],
  };
}) satisfies PageServerLoad;

export const actions = {
  // Logs the task chosen as done once more, by whoever is ticked.
  default: async ({ locals, request }) => {
    const context = await extraContext(locals);
    const form = await request.formData();
    const choice = form.get('choice');
    const doers = form.getAll('doer').filter((doer) => typeof doer === 'string');
    if (typeof choice !== 'string') error(400);
    // Nobody ticked is what needs changing; what they chose stays.
    if (doers.length === 0) return fail(400, { problem: 'no-doers' as const, chosen: choice });
    const result = await logExtra(context, { id: form.get('id'), task: choice, doers });
    if (result.ok) return { done: true };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') error(400);
    if (result.error === 'not-found') error(404);
    if (result.error === 'already-done') {
      return fail(409, { problem: result.error, doers: result.doers });
    }
    if (result.error === 'not-for-them') {
      const { members } = result;
      return fail(409, { problem: result.error, members, chosen: choice, ticked: doers });
    }
    // The task is gone, or this week has no published plan: the page then shows what there is.
    return fail(409, { problem: result.error });
  },
} satisfies Actions;
