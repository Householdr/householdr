import { managedChildrenOf } from '@householdr/application';
import {
  guardedChildren,
  mayApproveDevices,
  removeChildsPasskey,
  signOutChildsDevice,
  type GuardedChangeResult,
} from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { daysSince } from '#lib/server/days-since.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import type { Actions, PageServerLoad } from './$types';

/** The adult signed in, while children's accounts are released (CODE-20); a child guards nobody. */
async function guardian(locals: App.Locals) {
  if (!locals.flags['sign-in'] || !locals.flags['children-accounts']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  const context = await authContext();
  if (!(await mayApproveDevices(context, locals.session))) error(403);
  return { context, account: locals.session.accountId };
}

/**
 * The children whose account the guardian runs, with their devices and passkeys (ADR-0010 §7,
 * ADR-0018 §6). Only of the account: nothing of a household is on it.
 */
export const load = (async ({ locals }) => {
  const { context, account } = await guardian(locals);
  const now = context.clock.now();
  const children = await guardedChildren(context, account);
  return {
    children: children.map(({ id, name, devices, passkeys }) => ({
      ...{ id, name },
      devices: devices.map(({ since, ...device }) => ({ ...device, days: daysSince(now, since) })),
      passkeys: passkeys.map(({ since, ...key }) => ({ ...key, days: daysSince(now, since) })),
    })),
    // Children they guard but can't act for now: without two factors, or after a recovery (ADR-0010
    // §3, ADR-0030 §2).
    guards: (await managedChildrenOf(context, account)).length > 0,
    waitDays: await recoveryWaitDays(locals),
  };
}) satisfies PageServerLoad;

/** What the page says a change did, or the status it ends in. */
function answer<Done extends string, Gone extends string>(
  result: GuardedChangeResult,
  { done, gone }: { done: Done; gone: Gone },
) {
  if (result.ok) return { done };
  if (result.error === 'not-allowed') error(403);
  return fail(404, { done: gone });
}

export const actions = {
  signOutDevice: async ({ locals, request }) => {
    const { context, account } = await guardian(locals);
    const form = await request.formData();
    const input = { child: form.get('child'), session: form.get('session') };
    const result = await signOutChildsDevice(context, account, input);
    return answer(result, { done: 'signed-out', gone: 'not-found' });
  },
  removePasskey: async ({ locals, request }) => {
    const { context, account } = await guardian(locals);
    const form = await request.formData();
    const input = { child: form.get('child'), passkey: form.get('passkey') };
    const result = await removeChildsPasskey(context, account, input);
    return answer(result, { done: 'passkey-removed', gone: 'passkey-not-found' });
  },
} satisfies Actions;
