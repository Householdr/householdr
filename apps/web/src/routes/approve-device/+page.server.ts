import {
  accountLabel,
  approveDevice,
  findAskingDevice,
  mayApproveDevices,
  signedInRecently,
} from '@householdr/auth';
import { error, fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { deviceCodeCookie } from '#lib/server/device-code.js';
import { needsDeviceSignIn } from '#lib/server/device-sign-in.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import type { Actions, PageServerLoad } from './$types';

/** What approving needs, for whoever is signed in and may approve (ADR-0010 §4, §7). */
async function approver(locals: App.Locals) {
  needsDeviceSignIn(locals);
  if (!locals.session) redirect(303, '/sign-in');
  const context = await authContext();
  if (!(await mayApproveDevices(context, locals.session))) error(403);
  return { context, session: locals.session };
}

/** The device that waits with the code in the cookie, from the link or typed on the page, if any. */
async function asking({ locals, cookies }: Pick<RequestEvent, 'locals' | 'cookies'>) {
  const { context, session } = await approver(locals);
  const code = cookies.get(deviceCodeCookie.name);
  if (code === undefined) return { device: null, problem: null };
  const found = await findAskingDevice(context, session, code);
  if (!found.ok) {
    // A code that no longer works is forgotten.
    if (found.error === 'not-found') {
      cookies.delete(deviceCodeCookie.name, deviceCodeCookie.options);
    }
    return { device: null, problem: found.error };
  }
  const { askedAt, ...device } = found.device;
  // Whole minutes, so the page needs no time zone.
  const minutesAgo = Math.floor(context.clock.now().since(askedAt).total('minutes'));
  return { device: { ...device, minutesAgo }, problem: null };
}

/**
 * The device that asks, and the account it would be signed in to (ADR-0010 §4). Without one, the
 * page asks for the code.
 */
export const load = (async (event) => {
  const { context, session } = await approver(event.locals);
  return {
    ...(await asking(event)),
    account: await accountLabel(context, session),
    // An older sign-in confirms it's you first (ADR-0010 §6).
    confirm: !(await signedInRecently(context, session)),
    waitDays: await recoveryWaitDays(event.locals),
    approved: event.url.searchParams.has('approved'),
  };
}) satisfies PageServerLoad;

export const actions = {
  // Looks a typed code up, and keeps it for the page, also while it's confirmed that it's them.
  find: async ({ locals, cookies, request }) => {
    const { context, session } = await approver(locals);
    const code = (await request.formData()).get('code');
    const typed = typeof code === 'string' ? code : '';
    const found = await findAskingDevice(context, session, typed);
    if (!found.ok) {
      return fail(found.error === 'limit' ? 429 : 404, { typed, error: found.error });
    }
    cookies.set(deviceCodeCookie.name, found.device.code, deviceCodeCookie.options);
    redirect(303, '/approve-device');
  },
  // Signs the device in to the approver's own account.
  approve: async ({ locals, cookies, request, getClientAddress }) => {
    const { context, session } = await approver(locals);
    const device = (await request.formData()).get('device');
    const client = { address: getClientAddress() };
    const result = await approveDevice(context, session, { device }, client);
    // The page says to confirm it's them.
    if (!result.ok && result.error === 'confirm') redirect(303, '/approve-device');
    // After a recovery with a code, it says from when it works (ADR-0030 §2).
    if (!result.ok && result.error === 'recovery-wait') redirect(303, '/approve-device');
    if (!result.ok && result.error === 'not-allowed') error(403);
    cookies.delete(deviceCodeCookie.name, deviceCodeCookie.options);
    if (!result.ok) return fail(410, { typed: '', error: result.error });
    redirect(303, '/approve-device?approved');
  },
} satisfies Actions;
