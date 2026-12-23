import {
  accountToUnlink,
  inviteAgain,
  revokeInvitation,
  unlinkAccount,
} from '@householdr/application';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { qrCode } from '#lib/server/qr-code.js';
import { signInContext } from '#lib/server/sign-in-context.js';
import type { Actions, PageServerLoad } from './$types';

/** The account a head may unlink, or whose holder they may invite again (ADR-0010 §5, §8). */
export const load = (async ({ locals, params }) => {
  const context = await signInContext(locals, 'account-unlinking');
  const result = await accountToUnlink(context, { member: params.member });
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  const { household, name, account, invitable, invitationExpiresAt, confirm, logged } = result;
  const invited = invitationExpiresAt !== null;
  return { household, name, account, invitable, invited, confirm, logged };
}) satisfies PageServerLoad;

/**
 * Leaves the page for one refused: someone else changed the member meanwhile, or the sign-in is an
 * old one, and the page asks to confirm it is them first (ADR-0010 §6).
 */
function refused(
  problem: 'not-found' | 'not-allowed' | 'not-recent',
  { household, member }: { household: string; member: string },
): never {
  if (problem === 'not-found') error(404);
  if (problem === 'not-allowed') error(403);
  redirect(303, `/households/${household}/members/${member}/account`);
}

export const actions = {
  // Unlinks the account at once, then shows the household (ADR-0010 §5).
  unlink: async ({ locals, params }) => {
    const context = await signInContext(locals, 'account-unlinking');
    const { queue } = await authContext();
    const result = await unlinkAccount({ ...context, queue }, { member: params.member });
    if (!result.ok) refused(result.error, params);
    redirect(303, `/households/${params.household}?unlinked`);
  },
  // Makes a link to invite them again, shown this once (ADR-0010 §8, ADR-0030 §3).
  invite: async ({ locals, params, url }) => {
    const context = await signInContext(locals, 'account-unlinking');
    const result = await inviteAgain(context, { member: params.member });
    if (!result.ok) refused(result.error, params);
    const link = new URL(`/invitations/${result.token}`, url).href;
    return { link, qr: qrCode(link) };
  },
  // Revokes that link: their account stays (ADR-0010 §5).
  revoke: async ({ locals, params }) => {
    const context = await signInContext(locals, 'account-unlinking');
    const result = await revokeInvitation(context, { member: params.member });
    if (!result.ok) error(403);
    return { revoked: true };
  },
} satisfies Actions;
