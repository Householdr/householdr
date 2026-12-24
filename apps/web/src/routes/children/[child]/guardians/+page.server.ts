import { guardiansFor, inviteGuardian, revokeGuardianInvitation } from '@householdr/application';
import { signedInRecently } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { daysUntil } from '#lib/server/recovery-wait.js';
import { guardedChild, guardian } from '#lib/server/guardian.js';
import { qrCode } from '#lib/server/qr-code.js';
import type { Actions, PageServerLoad } from './$types';

/** Who guards the child, and the link with which someone else does too (ADR-0010 §9). */
export const load = (async ({ locals, params }) => {
  const { context, session, account } = await guardian(locals);
  const child = await guardedChild(context, account, params.child);
  // Whoever doesn't guard them finds no such page.
  if (!child) error(404);
  const found = await guardiansFor(context, account, child.id);
  // Without two factors, or after a recovery: the page of their children says so.
  if (!found) redirect(303, '/children');
  const { guardians, invitedUntil } = found;
  return {
    ...{ name: child.name, guardians },
    daysLeft: invitedUntil && daysUntil(context.clock.now(), invitedUntil),
    confirm: !(await signedInRecently(context, session)),
  };
}) satisfies PageServerLoad;

export const actions = {
  // Makes the link, shown this once.
  invite: async ({ locals, params, url }) => {
    const { context, session, account } = await guardian(locals);
    const recentSignIn = await signedInRecently(context, session);
    const result = await inviteGuardian({ ...context, account, recentSignIn }, params);
    if (result.ok) {
      const link = new URL(`/guardian-invitations/${result.token}`, url).href;
      return { link, qr: qrCode(link) };
    }
    if (result.error === 'later') return fail(429, { problem: 'later' as const });
    if (result.error === 'suspended') return fail(409, { problem: 'by-operator' as const });
    // The page, loaded again, asks to confirm it is them first.
    const gone = result.error === 'not-allowed';
    redirect(303, gone ? '/children' : `/children/${params.child}/guardians`);
  },
  // Revokes the link, whoever made it.
  revoke: async ({ locals, params }) => {
    const { context, account } = await guardian(locals);
    if (!(await revokeGuardianInvitation(context, account, params))) redirect(303, '/children');
    return { revoked: true };
  },
} satisfies Actions;
