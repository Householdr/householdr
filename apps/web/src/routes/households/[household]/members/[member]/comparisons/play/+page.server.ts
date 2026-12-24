import { answerFirstRoundPage, firstRoundPage } from '#lib/server/first-round.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The first round of a child without an account, on the device a head handed over (ADR-0007 §4). The
 * page shows the child only the question, and nobody what was answered. Stopping records nothing, so
 * a head can start it again, where the child left it. With nothing left to ask, the page asks for
 * the device back as at the end: the head's own pages aren't for the child to land on.
 */
export const load = (async ({ locals, params, url }) => {
  const round = await firstRoundPage(locals, params, url);
  if (!round?.next || url.searchParams.has('stopped')) return { round: null };
  const { player, skipped, next } = round;
  return { round: { player, skipped, next } };
}) satisfies PageServerLoad;

export const actions = {
  answer: ({ locals, params, request }) => answerFirstRoundPage(locals, params, request),
} satisfies Actions;
