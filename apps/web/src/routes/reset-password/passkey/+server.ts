import { recoverWithPasskey } from '@householdr/auth';
import { authContext } from '#lib/server/auth.js';
import { resetCookie } from '#lib/server/reset-link.js';
import { requireSameOrigin } from '#lib/server/same-origin.js';
import type { RequestHandler } from './$types';

/**
 * Registers the passkey the browser made with the reset link, which it uses up, and signs every
 * device out (ADR-0010 §8). The person then signs in with it.
 */
export const POST: RequestHandler = async ({ request, url, cookies }) => {
  requireSameOrigin(request, url);
  const body: unknown = await request.json().catch(() => null);
  const result = await recoverWithPasskey(
    await authContext(),
    cookies.get(resetCookie.name),
    request.headers,
    body,
    { userAgent: request.headers.get('user-agent') },
  );
  if (result.ok || result.error === 'expired') {
    cookies.delete(resetCookie.name, resetCookie.options);
  }
  if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
  return new Response(null, { status: 204 });
};
