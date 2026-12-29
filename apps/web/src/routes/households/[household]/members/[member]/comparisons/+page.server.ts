import { redirect } from '@sveltejs/kit';
import { firstRoundPage } from '#lib/server/first-round.js';
import type { PageServerLoad } from './$types';

/**
 * Where a head hands the device to a child without an account for their first round (ADR-0007 §4,
 * ADR-0010 §7), until it is done or has nothing to ask: then the child's page is where to go on.
 */
export const load = (async ({ locals, params, url }) => {
  const round = await firstRoundPage(locals, params, url);
  if (!round?.next) {
    redirect(303, `/households/${params.household}/members/${params.member}`);
  }
  return { household: round.household, player: round.player };
}) satisfies PageServerLoad;
