import { signInWithPasskey } from '@householdr/auth';
import { authContext } from '#lib/server/auth.js';
import { requireSameOrigin } from '#lib/server/same-origin.js';
import type { RequestHandler } from './$types';

/** Signs in with the passkey that signed the challenge, and sets the new session's cookie. */
export const POST: RequestHandler = async ({ request, url, cookies, getClientAddress }) => {
  requireSameOrigin(request, url);
  const body: unknown = await request.json().catch(() => null);
  const result = await signInWithPasskey(await authContext(), request.headers, body, {
    address: getClientAddress(),
    userAgent: request.headers.get('user-agent'),
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
  for (const cookie of result.cookies) cookies.set(cookie.name, cookie.value, cookie.options);
  return Response.json({ ok: true });
};
