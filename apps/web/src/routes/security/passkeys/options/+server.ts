import { passkeyOptions } from '@householdr/auth';
import { addingPasskeyCookie } from '#lib/server/adding-passkey.js';
import { authContext } from '#lib/server/auth.js';
import { requireSession } from '#lib/server/require-session.js';
import { requireSameOrigin } from '#lib/server/same-origin.js';
import type { RequestHandler } from './$types';

/**
 * Starts adding a passkey: what the browser needs to make one, in WebAuthn's JSON form. A WebAuthn
 * step needs JavaScript anyway, so it is an endpoint rather than a form action (ADR-0023 §2,
 * clarification).
 */
export const POST: RequestHandler = async ({ locals, request, url, cookies }) => {
  const session = requireSession(locals);
  requireSameOrigin(request, url);
  const token = cookies.get(addingPasskeyCookie.name);
  const result = await passkeyOptions(await authContext(), session, token, request.headers);
  // Adding wasn't confirmed with a factor in this browser and session, or it was over five minutes
  // ago: the page asks for one (ADR-0028 §3).
  if (!result.ok) return Response.json({ error: result.error }, { status: 403 });
  for (const cookie of result.cookies) cookies.set(cookie.name, cookie.value, cookie.options);
  return Response.json(result.options);
};
