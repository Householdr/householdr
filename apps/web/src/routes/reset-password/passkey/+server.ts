import { recoverWithPasskey } from '@householdr/auth';
import { authContext } from '#lib/server/auth.js';
import { clientOf, keepBrowser } from '#lib/server/client.js';
import { resetCookie } from '#lib/server/reset-link.js';
import { requireSameOrigin } from '#lib/server/same-origin.js';
import type { RequestHandler } from './$types';

/**
 * Registers the passkey the browser made with the reset link, which it uses up, and signs every
 * device out (ADR-0010 §8). The person then signs in with it.
 */
export const POST: RequestHandler = async ({ request, url, cookies, getClientAddress }) => {
  requireSameOrigin(request, url);
  const body: unknown = await request.json().catch(() => null);
  const client = clientOf({ request, cookies, getClientAddress });
  const result = await recoverWithPasskey(
    await authContext(),
    cookies.get(resetCookie.name),
    request.headers,
    body,
    client,
  );
  if (result.ok || result.error === 'expired') {
    cookies.delete(resetCookie.name, resetCookie.options);
  }
  if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
  keepBrowser(cookies, client);
  // With ten new recovery codes, if the last one came in the link's place (ADR-0030 §1).
  return Response.json({ recoveryCodes: result.recoveryCodes });
};
