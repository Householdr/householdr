import { askedToSignIn, askToSignIn, deviceCookie } from '@householdr/auth';
import { fail, redirect } from '@sveltejs/kit';
import { onTheWayBack } from '#lib/after-sign-in.js';
import { authContext } from '#lib/server/auth.js';
import { collect, needsDeviceSignIn } from '#lib/server/device-sign-in.js';
import { qrCode } from '#lib/server/qr-code.js';
import type { Actions, PageServerLoad } from './$types';

/** The code this browser waits with, and the link to approve it as a QR code (ADR-0010 §4). */
export const load = (async ({ locals, cookies, url }) => {
  needsDeviceSignIn(locals);
  const asked = await askedToSignIn(await authContext(), cookies.get(deviceCookie));
  if (!asked) return { asked: null };
  const link = new URL(`/approve-device/${asked.code}`, url).href;
  return { asked: { code: asked.code, qr: qrCode(link) } };
}) satisfies PageServerLoad;

export const actions = {
  // Asks for a code, or for a new one in place of the last.
  ask: async ({ locals, cookies, request, getClientAddress, url }) => {
    needsDeviceSignIn(locals);
    const result = await askToSignIn(await authContext(), cookies.get(deviceCookie), {
      address: getClientAddress(),
      userAgent: request.headers.get('user-agent'),
    });
    if (!result.ok) return fail(429, { error: result.error });
    cookies.set(result.cookie.name, result.cookie.value, result.cookie.options);
    // Loads anew, so that sending the page again asks for no other code.
    redirect(303, onTheWayBack('/sign-in/device', url));
  },
  // Goes on once the other device approved it; the page does so by itself where scripts run.
  collect: async (event) => {
    needsDeviceSignIn(event.locals);
    const result = await collect(event);
    if (result === 'signed-in') redirect(303, onTheWayBack('/signed-in', event.url));
    return fail(result === 'waiting' ? 409 : 410, { error: result });
  },
} satisfies Actions;
