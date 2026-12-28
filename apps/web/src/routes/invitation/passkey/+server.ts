import { joinWithPasskey } from '@householdr/auth';
import { error } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { flagsOf } from '#lib/server/flags-of.js';
import { clientOf, startSession } from '#lib/server/client.js';
import { invitationCookie } from '#lib/server/invitation-link.js';
import { requireSameOrigin } from '#lib/server/same-origin.js';
import { signUpCookie } from '#lib/server/sign-up-link.js';
import type { RequestHandler } from './$types';

/**
 * Creates the account with the passkey the browser made for the challenge it was given, joins the
 * household as the invited profile, and signs in with the new session (ADR-0010 §1, §5).
 */
export const POST: RequestHandler = async ({ locals, request, url, cookies, getClientAddress }) => {
  // There while onboarding's release flag is on (CODE-20).
  if (!locals.flags.onboarding) error(404);
  requireSameOrigin(request, url);
  const body: unknown = await request.json().catch(() => null);
  const context = { ...(await authContext()), flags: flagsOf(locals) };
  const client = clientOf({ request, cookies, getClientAddress });
  const result = await joinWithPasskey(
    context,
    cookies.get(signUpCookie.name),
    cookies.get(invitationCookie.name),
    request.headers,
    body,
    client,
  );
  if (!result.ok) {
    const fields = result.error === 'invalid' ? { fields: result.fields } : {};
    return Response.json({ error: result.error, ...fields }, { status: 400 });
  }
  await startSession({ cookies, locals }, context, result.cookies, client);
  // Both links are used up (ADR-0010 §1, §5).
  cookies.delete(signUpCookie.name, signUpCookie.options);
  cookies.delete(invitationCookie.name, invitationCookie.options);
  const { householdId: household, recoveryCodes } = result;
  return Response.json({ household, recoveryCodes });
};
