import { answerFirstRound, skipFirstRound, viewFirstRound } from '@householdr/application';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { nameOf } from '#lib/template-names.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member playing their first round; the guard has checked that they
 * are one of its members (ADR-0017 §2). It exists only while its release flag is on (CODE-20).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.flags['first-comparisons'] || !locals.membership) error(404);
  const { db, clock, random } = await authContext();
  return { db, clock, random, ...locals.membership };
}

/**
 * What the member's first round of the comparison game asks next, after the pairs skipped, or that it
 * is over (ADR-0007 §4). With nothing to ask, their household's page is where to go on.
 */
export const load = (async ({ locals, params, url }) => {
  const context = await householdContext(locals);
  const result = await viewFirstRound(context, {
    skipped: Number(url.searchParams.get('skipped') ?? 0),
  });
  if (!result.ok) {
    if (result.error === 'nothing-to-ask') redirect(303, `/households/${params.household}`);
    error(result.error === 'invalid' ? 400 : 403);
  }
  const { household, skipped, next } = result;
  return {
    household,
    skipped,
    // Names in the reader's language (ADR-0016 §6).
    next: next && { ...next, pair: next.pair.map((task) => ({ id: task.id, name: nameOf(task) })) },
  };
}) satisfies PageServerLoad;

export const actions = {
  // Which of the two tasks is harder. The page asks the next pair, and never says what was answered.
  answer: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const result = await answerFirstRound(context, {
      tasks: form.getAll('tasks'),
      harder: form.get('harder'),
    });
    if (result.ok) return { answered: true };
    if (result.error === 'not-allowed') error(403);
    // A task may have gone since the page was loaded; the page asks the next pair.
    return fail(400, { refused: true });
  },
  // Skips the round, or the rest of it, from here or from the household's page.
  skip: async ({ locals, params }) => {
    const result = await skipFirstRound(await householdContext(locals));
    if (!result.ok) error(403);
    redirect(303, `/households/${params.household}`);
  },
} satisfies Actions;
