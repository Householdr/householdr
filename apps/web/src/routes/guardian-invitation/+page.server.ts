import {
  acceptGuardianInvitation,
  guardianInvitationWorks,
  openGuardianInvitation,
} from '@householdr/application';
import { offersTwoFactor, signedInRecently } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { authContext } from '#lib/server/auth.js';
import { guardianInvitationCookie } from '#lib/server/guardian-invitation-link.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import type { Actions, PageServerLoad } from './$types';

/** The page exists only while children's accounts are released (CODE-20). */
function needsFlag(locals: App.Locals) {
  if (!locals.flags['sign-in'] || !locals.flags['children-accounts']) error(404);
}

/**
 * What the link in the cookie invites to, if it still works (ADR-0010 §9). Whose guardian it makes
 * someone shows only once they are signed in.
 */
export const load = (async ({ locals, cookies }) => {
  needsFlag(locals);
  const context = await authContext();
  const token = cookies.get(guardianInvitationCookie.name);
  const { session } = locals;
  const invitation = session && (await openGuardianInvitation(context, session.accountId, token));
  if (session ? !invitation : !(await guardianInvitationWorks(context, token))) {
    // A link that no longer works is forgotten.
    cookies.delete(guardianInvitationCookie.name, guardianInvitationCookie.options);
    return {
      ...{ works: false, invitation: null, waitDays: null },
      ...{ twoFactorOffered: false, confirm: false },
    };
  }
  return {
    works: true,
    invitation,
    waitDays: await recoveryWaitDays(locals),
    twoFactorOffered: locals.flags['two-factor'] && (await offersTwoFactor(context)),
    // An older sign-in confirms it's you first (ADR-0010 §6).
    confirm: session !== null && !(await signedInRecently(context, session)),
  };
}) satisfies PageServerLoad;

export const actions = {
  // Then to the page of their children, which has this child by now.
  default: async ({ locals, cookies, request }) => {
    needsFlag(locals);
    const { session } = locals;
    if (!session) redirect(303, '/sign-in?next=guardian-invitation');
    const context = await authContext();
    // The sentence the page showed beside the box, never words the browser sends (ADR-0010 §9).
    const consentText = { text: m['approve-device.consent'](), language: getLocale() };
    const recentSignIn = await signedInRecently(context, session);
    const form = await request.formData();
    const result = await acceptGuardianInvitation(
      { ...context, account: session.accountId, recentSignIn, consentText },
      {
        token: cookies.get(guardianInvitationCookie.name),
        consent: form.get('consent') === 'on',
      },
    );
    if (result.ok) {
      cookies.delete(guardianInvitationCookie.name, guardianInvitationCookie.options);
      redirect(303, '/children?changed=guardian-joined');
    }
    if (result.error === 'consent') return fail(400, { consent: true });
    // The page, loaded again, says what is in the way.
    redirect(303, '/guardian-invitation');
  },
} satisfies Actions;
