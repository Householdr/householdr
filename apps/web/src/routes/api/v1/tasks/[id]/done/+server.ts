import { markOwnTask, unmarkOwnTask } from '@householdr/application';
import type { RequestEvent } from '@sveltejs/kit';
import { refusal, withAccessKey } from '#lib/server/access-key.js';
import { authContext } from '#lib/server/auth.js';
import { flagsOf } from '#lib/server/flags-of.js';
import type { RequestHandler } from './$types';

const statuses = {
  'read-only': 403,
  'not-found': 404,
  'not-this-week': 409,
  'not-alone': 409,
  'week-over': 409,
};

/** Does `change` to the task the request names, for the holder of its key. */
const changing = (
  event: RequestEvent<{ id: string }>,
  change: typeof markOwnTask | typeof unmarkOwnTask,
) =>
  withAccessKey(event, async (holder) => {
    const { db, clock } = await authContext();
    const context = { db, clock, flags: flagsOf(event.locals) };
    const result = await change(context, holder, event.params.id);
    if (!result.ok) return refusal(statuses[result.error], result.error);
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  });

// Marking one of someone's own tasks done, and undoing that, with their access key (ADR-0025 §1).
export const PUT: RequestHandler = (event) => changing(event, markOwnTask);
export const DELETE: RequestHandler = (event) => changing(event, unmarkOwnTask);
