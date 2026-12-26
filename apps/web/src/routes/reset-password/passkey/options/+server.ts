import { recoveryPasskeyOptions } from '@householdr/auth';
import { error } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { requirePasskeys } from '#lib/server/passkeys.js';
import { resetCookie } from '#lib/server/reset-link.js';
import { requireSameOrigin } from '#lib/server/same-origin.js';
import type { RequestHandler } from './$types';

/**
 * Starts registering a new passkey with a reset link (ADR-0010 §8), with a code as a new
 * password (ADR-0037 §1): what the browser needs to make it, in WebAuthn's JSON form. A WebAuthn step needs JavaScript
 * anyway, so it is an endpoint rather than a form action (ADR-0023 §2, clarification).
 */
export const POST: RequestHandler = async ({ locals, request, url, cookies }) => {
  // There while the release flags of both reset links and passkeys are on (CODE-20).
  if (!locals.flags['password-reset']) error(404);
  requirePasskeys(locals);
  requireSameOrigin(request, url);
  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const context = await authContext();
  const result = await recoveryPasskeyOptions(context, cookies.get(resetCookie.name), {
    code: body?.code,
  });
  if (result.ok) {
    for (const cookie of result.cookies) cookies.set(cookie.name, cookie.value, cookie.options);
    // With ten new recovery codes, if the one that came was the last (ADR-0030 §1).
    const { options, recoveryCodes } = result;
    return Response.json({ options, recoveryCodes });
  }
  if (result.error === 'wait') {
    const seconds = Math.ceil(result.until.since(context.clock.now()).total('seconds'));
    return Response.json({ error: result.error, seconds }, { status: 429 });
  }
  return Response.json({ error: result.error }, { status: 400 });
};
