import { childrenToSignIn } from '@householdr/application';
import {
  accountLabel,
  approveDevice,
  findAskingDevice,
  mayApproveDevices,
  signedInRecently,
  type Session,
} from '@householdr/auth';
import { error, fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { listOf } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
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

/** Whose device was approved, for what the page says then. */
const approvedFor = ['own', 'child'] as const;

/**
 * The children the approver may choose, each with what the form sends for them, null for none; and
 * the names of those who have the consent age, so nobody makes an account for them (ADR-0010 §9).
 */
async function childrenOf(locals: App.Locals, { accountId }: Session) {
  if (!locals.flags['children-accounts']) return { children: null, ofAge: [] };
  const { accounts, profiles, ofAge } = await childrenToSignIn(await authContext(), accountId);
  const names = ofAge.map(({ name }) => name);
  if (accounts.length + profiles.length === 0) return { children: null, ofAge: names };
  const children = {
    accounts: accounts.map(({ id, name, households }) => ({
      ...{ value: `child:${id}`, name },
      // One a head unlinked is told from the child's profile, which may be offered too.
      household:
        households.length > 0
          ? listOf(households, getLocale())
          : m['approve-device.no-household'](),
    })),
    // These get their account with it, with the approver's consent (ADR-0010 §9).
    profiles: profiles.map(({ household, householdName, member, name }) => ({
      ...{ value: `profile:${household}:${member}`, name, household: householdName },
    })),
  };
  return { children, ofAge: names };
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
 * The device that asks, and the accounts it could be signed in to: the approver's own, or one of a
 * child they are the guardian of (ADR-0010 §4, §7). Without a device, the page asks for the code.
 */
export const load = (async (event) => {
  const { context, session } = await approver(event.locals);
  const { device: found, problem } = await asking(event);
  const { children, ofAge } = await childrenOf(event.locals, session);
  // Someone else guards a child on it, so nobody is offered for it (§7, clarification).
  const refused = found?.shared === 'not-allowed' && (found.forChild || children !== null);
  // That children use it is only for who could put one on it.
  const shared = found?.shared === 'guards-all' && children !== null;
  const device = found && { ...found, shared: undefined };
  return {
    ...{ device, problem, refused, shared },
    account: await accountLabel(context, session),
    ...(refused ? { children: null, ofAge: [] } : { children, ofAge }),
    // An older sign-in confirms it's you first (ADR-0010 §6).
    confirm: !(await signedInRecently(context, session)),
    waitDays: await recoveryWaitDays(event.locals),
    approved: approvedFor.find((who) => who === event.url.searchParams.get('approved')) ?? null,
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
  // Signs the device in to the account the approver chose: their own, or a child's.
  approve: async ({ locals, cookies, request, getClientAddress }) => {
    const { context, session } = await approver(locals);
    const form = await request.formData();
    const account = form.get('account');
    const own = account === 'own';
    // A child's while that is released (CODE-20).
    if (!own && account !== null && !locals.flags['children-accounts']) error(403);
    // The sentence the page showed beside the box, never words the browser sends (ADR-0010 §9).
    const consent =
      form.get('consent') === 'on'
        ? { text: m['approve-device.consent'](), language: getLocale() }
        : undefined;
    const client = { address: getClientAddress() };
    const input = { device: form.get('device'), account, consent };
    const result = await approveDevice(context, session, input, client);
    // The page says to confirm it's them.
    if (!result.ok && result.error === 'confirm') redirect(303, '/approve-device');
    // Or that the children on it sign out first (§7, clarification).
    if (!result.ok && result.error === 'others') redirect(303, '/approve-device');
    // After a recovery with a code, it says from when it works (ADR-0030 §2).
    if (!result.ok && result.error === 'recovery-wait') redirect(303, '/approve-device');
    if (!result.ok && result.error === 'not-allowed') error(403);
    // What was chosen stays in the form (UI-10).
    if (!result.ok && (result.error === 'account' || result.error === 'consent')) {
      const chosen = typeof account === 'string' ? account : '';
      return fail(400, { typed: '', error: result.error, chosen });
    }
    cookies.delete(deviceCodeCookie.name, deviceCodeCookie.options);
    if (!result.ok) return fail(410, { typed: '', error: result.error });
    redirect(303, `/approve-device?approved=${own ? 'own' : 'child'}`);
  },
} satisfies Actions;
