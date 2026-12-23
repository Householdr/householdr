import { error, redirect } from '@sveltejs/kit';
import { emailChangeCookie } from '#lib/server/email-change-link.js';
import type { RequestHandler } from './$types';

/**
 * The link from the e-mail to a new address (ADR-0010 §1, §2). Its token moves into a cookie and out
 * of the address bar at once, so it can't stay in the history or leak in a referrer (ADR-0017 §4).
 */
export const GET: RequestHandler = ({ locals, params, cookies }) => {
  if (!locals.flags['email-change']) error(404);
  cookies.set(emailChangeCookie.name, params.token, emailChangeCookie.options);
  redirect(303, '/change-email');
};
