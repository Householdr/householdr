import { signInWithPassword } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { afterSignIn, onTheWayBack } from '#lib/after-sign-in.js';
import { accessibilityStatement } from '#lib/server/accessibility-statement.js';
import { authContext } from '#lib/server/auth.js';
import { childrenOnDevice } from '#lib/server/children-on-device.js';
import { clientOf, startSession } from '#lib/server/client.js';
import type { Actions, PageServerLoad } from './$types';

/** The page exists only while its release flag is on (CODE-20). */
function needsFlag(locals: App.Locals) {
  if (!locals.flags['sign-in']) error(404);
}

export const load: PageServerLoad = async ({ cookies, locals, url }) => {
  needsFlag(locals);
  // After a new password was saved through a reset link (ADR-0010 §8).
  return {
    passwordChanged: url.searchParams.get('password') === 'changed',
    // Or after a new passkey was registered through one.
    passkeyAdded: url.searchParams.get('passkey') === 'added',
    // Or after someone deleted their account (ADR-0010 §10).
    accountDeleted: url.searchParams.get('account') === 'deleted',
    // The children on this device, whom a tap signs in while nobody else is (ADR-0010 §7).
    children: locals.session ? [] : (await childrenOnDevice({ cookies, locals })).resting,
    // Right after a tap on one who is signed out here meanwhile.
    childGone: url.searchParams.get('child') === 'gone',
    // For whoever can't get any further too (ADR-0011 §9).
    accessibility: accessibilityStatement(),
  };
};

export const actions = {
  // Signs in with an e-mail address and a password (ADR-0010 §2), asked one after the other (ADR-0048).
  default: async ({ locals, request, cookies, getClientAddress, url }) => {
    needsFlag(locals);
    const form = await request.formData();
    const email = form.get('email');
    const typed = typeof email === 'string' ? email : '';
    // Without the password this is only a step, the same for every address: nothing looks it up.
    if (form.has('change') || !typed.trim()) return { step: 'email' as const, email: typed };
    if (!form.has('password')) return { step: 'password' as const, email: typed };
    const context = await authContext();
    const client = clientOf({ request, cookies, getClientAddress });
    const result = await signInWithPassword(
      context,
      { email, password: form.get('password') },
      client,
    );
    if (result.ok) {
      await startSession({ cookies, locals }, context, result.cookies, client);
      redirect(303, afterSignIn(url));
    }
    // The password was right, and two-factor is on: a code comes next (ADR-0010 §2).
    if (result.error === 'needs-code') {
      for (const cookie of result.cookies) cookies.set(cookie.name, cookie.value, cookie.options);
      redirect(303, onTheWayBack('/sign-in/two-factor', url));
    }
    if (result.error === 'suspended') redirect(303, '/suspended');
    // The e-mail address stays in the form; the password never comes back (UI-10).
    const step = 'password' as const;
    if (result.error === 'wait') {
      const seconds = result.until.since(context.clock.now()).total('seconds');
      return fail(429, { step, email: typed, error: result.error, seconds: Math.ceil(seconds) });
    }
    return fail(400, { step, email: typed, error: result.error });
  },
} satisfies Actions;
