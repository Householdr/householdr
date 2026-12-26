import { error, redirect } from '@sveltejs/kit';
import { guardianInvitationCookie } from '#lib/server/guardian-invitation-link.js';
import type { RequestHandler } from './$types';

/**
 * A link that invites a co-guardian (ADR-0010 §9). Its token moves into a cookie and out of the
 * address bar at once, as with an invitation to a household (ADR-0017 §4).
 */
export const GET: RequestHandler = ({ locals, params, cookies }) => {
  if (!locals.flags['sign-in'] || !locals.flags['children-accounts']) error(404);
  cookies.set(guardianInvitationCookie.name, params.token, guardianInvitationCookie.options);
  redirect(303, '/guardian-invitation');
};
