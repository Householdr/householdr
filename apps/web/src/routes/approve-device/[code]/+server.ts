import { redirect } from '@sveltejs/kit';
import { deviceCodeCookie } from '#lib/server/device-code.js';
import { needsDeviceSignIn } from '#lib/server/device-sign-in.js';
import type { RequestHandler } from './$types';

/**
 * The link in the QR code of a device that asks to be signed in (ADR-0010 §4). It approves nothing:
 * its code moves into a cookie and out of the address bar at once (ADR-0017 §4), and the page it
 * leads to asks, once whoever opened it is signed in.
 */
export const GET: RequestHandler = ({ locals, params, cookies }) => {
  needsDeviceSignIn(locals);
  cookies.set(deviceCodeCookie.name, params.code, deviceCodeCookie.options);
  redirect(303, locals.session ? '/approve-device' : '/sign-in?next=approve-device');
};
