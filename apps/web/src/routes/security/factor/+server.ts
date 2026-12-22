import { factorChallenge } from '@householdr/auth';
import { error } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { requireSameOrigin } from '#lib/server/same-origin.js';
import type { RequestHandler } from './$types';

/**
 * Starts confirming one change on the security page with a passkey (ADR-0028 §3): a challenge only
 * the account's own passkeys can answer, for that change of this session alone. The answer goes
 * with the change's form. A WebAuthn step needs JavaScript anyway, so this is an endpoint
 * (ADR-0023 §2, clarification); it is there while the security page is (CODE-20).
 */
export const POST: RequestHandler = async ({ locals, request, url, cookies }) => {
  if (!locals.flags['sign-in']) error(404);
  if (!locals.session) error(401);
  requireSameOrigin(request, url);
  const body: unknown = await request.json().catch(() => null);
  const result = await factorChallenge(await authContext(), locals.session, request.headers, body);
  if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
  for (const cookie of result.cookies) cookies.set(cookie.name, cookie.value, cookie.options);
  return Response.json(result.options);
};
