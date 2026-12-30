import { addPasskey } from '@householdr/auth';
import { addingPasskeyCookie } from '#lib/server/adding-passkey.js';
import { authContext } from '#lib/server/auth.js';
import { requireSession } from '#lib/server/require-session.js';
import { requireSameOrigin } from '#lib/server/same-origin.js';
import type { RequestHandler } from './$types';

/**
 * Adds the passkey the browser made for the challenge it was given (ADR-0010 §2), with the session's
 * confirmation from a factor, which it uses up (ADR-0028 §3).
 */
export const POST: RequestHandler = async ({ locals, request, url, cookies, getClientAddress }) => {
  const session = requireSession(locals);
  requireSameOrigin(request, url);
  const body: unknown = await request.json().catch(() => null);
  const token = cookies.get(addingPasskeyCookie.name);
  const result = await addPasskey(await authContext(), session, token, request.headers, body, {
    address: getClientAddress(),
    userAgent: request.headers.get('user-agent'),
  });
  // The confirmation is used up, or never was this browser's.
  cookies.delete(addingPasskeyCookie.name, addingPasskeyCookie.options);
  if (result.ok) return Response.json({ ok: true });
  return Response.json({ error: result.error }, { status: result.error === 'factor' ? 403 : 400 });
};
