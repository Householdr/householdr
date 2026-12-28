import { redirect } from '@sveltejs/kit';
import { stopTakeOverCookie } from '#lib/server/stop-take-over-link.js';
import type { RequestHandler } from './$types';

/**
 * The link from an e-mail to stop taking an account over (ADR-0043 §2). Its token moves into a cookie
 * and out of the address bar at once (ADR-0017 §4); opening it changes nothing else.
 */
export const GET: RequestHandler = ({ params, cookies }) => {
  cookies.set(stopTakeOverCookie.name, params.token, stopTakeOverCookie.options);
  redirect(303, '/stop-take-over');
};
