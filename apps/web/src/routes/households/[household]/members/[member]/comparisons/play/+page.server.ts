import { answerFirstRoundPage, firstRoundPage } from '#lib/server/first-round.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The first round of a child without an account, on the device a head handed over (ADR-0007 §4). The
 * page shows the child only the question, and nobody what was answered. Stopping records nothing, so
 * a head can start it again, where the child left it.
 */
export const load = (async ({ locals, params, url }) => {
  const { player, skipped, next } = await firstRoundPage(locals, params, url);
  return { player, skipped, next: url.searchParams.has('stopped') ? null : next };
}) satisfies PageServerLoad;

export const actions = {
  answer: ({ locals, params, request }) => answerFirstRoundPage(locals, params, request),
} satisfies Actions;
