import { error } from '@sveltejs/kit';
import { currentFlags } from '#lib/server/current-flags.js';
import { openStream } from '#lib/server/live-updates.js';
import type { RequestHandler } from './$types';

/**
 * The household's stream of changes, for an open page (ADR-0019 §1): what kind of thing changed,
 * never the data. The guard has checked the session and the membership (ADR-0017 §2). While the flag
 * is off, 204 tells the browser not to connect again.
 */
export const GET: RequestHandler = async ({ locals, cookies }) => {
  const { session, membership, flags } = locals;
  if (!session || !membership) error(404);
  if (!flags['live-updates']) return new Response(null, { status: 204 });
  const opened = await openStream({
    session,
    household: membership.householdId,
    member: membership.member,
    isOn: () => currentFlags(cookies, membership.householdId)['live-updates'],
  });
  if (!opened.ok) error(opened.error === 'too-many' ? 429 : 503);
  return new Response(opened.body, {
    headers: {
      'content-type': 'text/event-stream',
      // For a proxy that would otherwise hold back the answer until it is complete (§3).
      'x-accel-buffering': 'no',
    },
  });
};
