import { error } from '@sveltejs/kit';
import { exchange } from '#lib/server/kept-tasks.js';
import { requireSameOrigin } from '#lib/server/same-origin.js';
import type { RequestHandler } from './$types';

/**
 * Takes what someone ticked on this device without a connection, and gives a new copy of their own
 * tasks (ADR-0050 §3, §5). Whose they are comes from the session alone: the account sent along can only
 * have it refused, when someone else signed in meanwhile.
 */
export const POST: RequestHandler = async ({ cookies, locals, request, url }) => {
  if (!locals.flags['offline-tasks']) error(404);
  const { session } = locals;
  if (!session) error(401);
  requireSameOrigin(request, url);
  const body = (await request.json().catch(() => null)) as {
    account?: unknown;
    ticked?: unknown;
  } | null;
  if (body?.account !== session.accountId) error(403);
  const answer = await exchange({ cookies, locals }, session, body.ticked);
  if (!answer) error(400);
  return Response.json(answer);
};
