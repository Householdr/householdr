import { redirect } from '@sveltejs/kit';
import { firstRoundPage } from '#lib/server/first-round.js';
import type { PageServerLoad } from './$types';

/**
 * Where a head hands the device to a child without an account for their first round (ADR-0007 §4,
 * ADR-0010 §7), until it is done: from then on, the household's page only says so.
 */
export const load = (async ({ locals, params, url }) => {
  const { household, player, next } = await firstRoundPage(locals, params, url);
  if (!next) redirect(303, `/households/${params.household}`);
  return { household, player };
}) satisfies PageServerLoad;
