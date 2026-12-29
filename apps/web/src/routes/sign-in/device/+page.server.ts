import { askedToSignIn, askToSignIn, deviceCookie } from '@householdr/auth';
import { fail, redirect } from '@sveltejs/kit';
import { accessibilityStatement } from '#lib/server/accessibility-statement.js';
import { onTheWayBack } from '#lib/after-sign-in.js';
import { authContext } from '#lib/server/auth.js';
import { everyChildHere } from '#lib/server/children-on-device.js';
import { collect, needsDeviceSignIn } from '#lib/server/device-sign-in.js';
import { qrCode } from '#lib/server/qr-code.js';
import type { Actions, PageServerLoad } from './$types';

/** Whether it is a child's device, whose page asks for a parent (ADR-0010 §4, §7). */
const isChilds = (locals: App.Locals, url: URL) =>
  url.searchParams.has('child') && locals.flags['children-accounts'];

/** The code this browser waits with, and the link to approve it as a QR code (ADR-0010 §4). */
export const load = (async ({ locals, cookies, url }) => {
  needsDeviceSignIn(locals);
  const asked = await askedToSignIn(await authContext(), cookies.get(deviceCookie));
  const child = isChilds(locals, url);
  const accessibility = accessibilityStatement();
  // The address alone says which: a code for a child isn't one for an adult, nor the other way.
  if (asked?.forChild !== child) return { child, accessibility, asked: null };
  const link = new URL(`/approve-device/${asked.code}`, url).href;
  return { child, accessibility, asked: { code: asked.code, qr: qrCode(link) } };
}) satisfies PageServerLoad;

export const actions = {
  // Asks for a code, or for a new one in place of the last.
  ask: async ({ locals, cookies, request, getClientAddress, url }) => {
    needsDeviceSignIn(locals);
    const client = {
      address: getClientAddress(),
      userAgent: request.headers.get('user-agent'),
    };
    const forChild = isChilds(locals, url);
    const secret = cookies.get(deviceCookie);
    const children = (await everyChildHere({ cookies, locals })).map(({ id }) => id);
    const asking = { forChild, children };
    const result = await askToSignIn(await authContext(), secret, client, asking);
    if (!result.ok) return fail(429, { error: result.error });
    cookies.set(result.cookie.name, result.cookie.value, result.cookie.options);
    // Loads anew, so that sending the page again asks for no other code.
    redirect(303, onTheWayBack(forChild ? '/sign-in/device?child' : '/sign-in/device', url));
  },
  // Goes on once the other device approved it; the page does so by itself where scripts run.
  collect: async (event) => {
    needsDeviceSignIn(event.locals);
    const result = await collect(event);
    if (result === 'signed-in') redirect(303, onTheWayBack('/signed-in', event.url));
    return fail(result === 'waiting' ? 409 : 410, { error: result });
  },
} satisfies Actions;
