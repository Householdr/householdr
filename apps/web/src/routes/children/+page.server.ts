import {
  guardianRequestsFor,
  guardiansFor,
  isLastGuardian,
  managedChildrenOf,
  openTakeOver,
  withdrawRequest,
} from '@householdr/application';
import {
  answerRequest,
  guardedChildren,
  offersTwoFactor,
  removeChildsPasskey,
  reportTakeOver,
  signOutChildsDevice,
  type GuardedChangeResult,
} from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { daysSince } from '#lib/server/days-since.js';
import { flagsOf } from '#lib/server/flags-of.js';
import { guardian, reporter } from '#lib/server/guardian.js';
import { daysUntil, recoveryWaitDays } from '#lib/server/recovery-wait.js';
import type { Actions, PageServerLoad } from './$types';

/** What the pages about one child say here once it is done. */
const changes = [
  'account-deleted',
  'birth-date-changed',
  'request-asked',
  'guardian-joined',
  'guardian-left',
] as const;

/**
 * The children whose account the guardian runs, with their devices and passkeys (ADR-0010 §7,
 * ADR-0018 §6). Only of the account: of the households they share, it has just the name.
 */
export const load = (async ({ locals, url }) => {
  const { context, account } = await reporter(locals);
  const guarded = await managedChildrenOf(context, account);
  // Who of them takes the account over, and when they run it, which every guardian sees who is signed
  // in, whatever else they can't do for now (ADR-0043 §3).
  const takingOver = [];
  for (const { id, name } of guarded) {
    const open = await openTakeOver(context.db, id);
    if (open) takingOver.push({ id, name, ...open });
  }
  const released = locals.flags['children-accounts'];
  // Then that is all there is here (CODE-20).
  if (!released && takingOver.length === 0) error(404);
  const now = context.clock.now();
  const children = released ? await guardedChildren(context, account) : [];
  // Everyone who guards each child sees the others (ADR-0018 §6, clarification).
  const guardians = await Promise.all(children.map(({ id }) => guardiansFor(context, account, id)));
  const waitDays = await recoveryWaitDays(locals);
  // Without two factors they can't act for a child, but still step down (ADR-0010 §9, clarification).
  const canStop = [];
  if (children.length === 0 && !waitDays) {
    for (const child of guarded)
      if (!(await isLastGuardian(context, child.id))) canStop.push(child);
  }
  const { requests, held } = released
    ? await guardianRequestsFor(context, account)
    : { requests: [], held: false };
  return {
    children: children.map(({ id, name, households, devices, passkeys }, index) => ({
      ...{ id, name, households, guardians: guardians[index]?.guardians ?? [] },
      devices: devices.map(({ since, ...device }) => ({ ...device, days: daysSince(now, since) })),
      passkeys: passkeys.map(({ since, ...key }) => ({ ...key, days: daysSince(now, since) })),
    })),
    takingOver,
    // What they decide together with others, also about a child without an account (ADR-0029,
    // ADR-0033).
    requests: requests.map(({ until, ...request }) => ({
      ...request,
      daysLeft: daysUntil(now, until),
    })),
    // What was done on a page about one of them that led here.
    changed: changes.find((change) => change === url.searchParams.get('changed')) ?? null,
    // Children they guard, or requests, but can't act for now: without two factors, or after a
    // recovery (ADR-0010 §3, ADR-0030 §2).
    guards: held || guarded.length > 0,
    canStop,
    waitDays,
    twoFactorOffered: locals.flags['two-factor'] && (await offersTwoFactor(context)),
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

/** What the page says an answer came to. */
const answers = {
  'account.delete': 'account-deleted',
  'account.birth-date': 'birth-date-changed',
  'profile.delete': 'profile-deleted',
  'profile.correct': 'profile-corrected',
  waiting: 'request-waiting',
  refused: 'request-refused',
} as const;

export const actions = {
  answerRequest: async ({ locals, request }) => {
    const { context, session } = await guardian(locals);
    const form = await request.formData();
    const input = { request: form.get('request'), answer: form.get('answer') };
    const result = await answerRequest({ ...context, flags: flagsOf(locals) }, session, input);
    if (result.ok) return { done: answers[result.done] };
    if (result.error === 'not-recent') redirect(303, '/security?confirm=child-request');
    if (result.error === 'taking-over') return fail(409, { done: 'request-taking-over' as const });
    if (result.error === 'lapsed') return fail(409, { done: 'request-lapsed' as const });
    return fail(404, { done: 'request-gone' as const });
  },
  withdrawRequest: async ({ locals, request }) => {
    const { context, account } = await guardian(locals);
    const form = await request.formData();
    const withdrawn = await withdrawRequest(context, account, { request: form.get('request') });
    if (withdrawn) return { done: 'request-withdrawn' as const };
    return fail(404, { done: 'request-gone' as const });
  },
  // Has the operator check with the child that they asked for it (ADR-0043 §3).
  reportTakeOver: async ({ locals, request }) => {
    const { context, account } = await reporter(locals);
    const form = await request.formData();
    const result = await reportTakeOver(context, account, { child: form.get('child') });
    if (result.ok) return { done: 'take-over-reported' as const };
    if (result.error === 'not-allowed') error(403);
    return fail(409, { done: `take-over-${result.error}` as const });
  },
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
