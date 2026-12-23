import { codeAwaited, currentSession, signInWithCode } from '@householdr/auth';
import { error, fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { clientOf, keepBrowser } from '#lib/server/client.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The step after a right password, for an account with two-factor on (ADR-0010 §2). It belongs to
 * signing in, so it exists while sign-in's flag is on: only an account that turned two-factor on,
 * which its own flag allows, ever gets here, and it keeps being asked for a code (CODE-20).
 */
function needsFlag(locals: App.Locals) {
  if (!locals.flags['sign-in']) error(404);
}

export const load: PageServerLoad = async ({ locals, request }) => {
  needsFlag(locals);
  // The action just signed in with the last recovery code, and shows ten new ones.
  if (request.method === 'POST' && locals.session) return;
  // Without a step that waits for a code, signing in starts with the password.
  if (!(await codeAwaited(await authContext(), request.headers))) redirect(303, '/sign-in');
};

/** What the code forms send, by name: a code from the app, or a recovery code. */
type Field = 'code' | 'recoveryCode';

/**
 * Signs in with the code in `field`, and goes where a password sign-in goes. Codes never come back
 * into the page (ADR-0011 §6, clarification).
 */
async function signInWith(
  field: Field,
  { locals, request, cookies, getClientAddress }: RequestEvent,
) {
  needsFlag(locals);
  const form = await request.formData();
  const context = await authContext();
  const client = clientOf({ request, cookies, getClientAddress });
  const result = await signInWithCode(
    context,
    request.headers,
    { [field]: form.get(field) },
    client,
  );
  if (result.ok) {
    for (const cookie of result.cookies) cookies.set(cookie.name, cookie.value, cookie.options);
    keepBrowser(cookies, client);
    if (result.recoveryCodes) {
      // The last one was used, so ten new ones come first (ADR-0030 §1), on a page of this session.
      const cookie = result.cookies
        .map(({ name, value }) => `${name}=${encodeURIComponent(value)}`)
        .join('; ');
      locals.session = (await currentSession(context.auth, new Headers({ cookie }))).session;
      return { recoveryCodes: result.recoveryCodes };
    }
    // The account's household, or the list of them (ADR-0005 §1).
    redirect(303, '/');
  }
  if (result.error === 'suspended') redirect(303, '/suspended');
  if (result.error === 'wait') {
    const seconds = result.until.since(context.clock.now()).total('seconds');
    return fail(429, { field, error: result.error, seconds: Math.ceil(seconds) });
  }
  return fail(400, { field, error: result.error });
}

export const actions = {
  code: (event) => signInWith('code', event),
  recoveryCode: (event) => signInWith('recoveryCode', event),
} satisfies Actions;
