import { skipFirstRound } from '@householdr/application';
import { error, redirect } from '@sveltejs/kit';
import {
  answerFirstRoundPage,
  firstRoundContext,
  firstRoundPage,
} from '#lib/server/first-round.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The member's own first round of the comparison game (ADR-0007 §4). With nothing to ask, the
 * household's page is where to go on.
 */
export const load = (async ({ locals, params, url }) => {
  const round = await firstRoundPage(locals, params, url);
  if (!round) redirect(303, `/households/${params.household}`);
  return round;
}) satisfies PageServerLoad;

export const actions = {
  answer: ({ locals, params, request }) => answerFirstRoundPage(locals, params, request),
  // Skips the round, or the rest of it, from here or from the household's page.
  skip: async ({ locals, params }) => {
    const result = await skipFirstRound(await firstRoundContext(locals));
    if (!result.ok) error(403);
    redirect(303, `/households/${params.household}`);
  },
} satisfies Actions;
