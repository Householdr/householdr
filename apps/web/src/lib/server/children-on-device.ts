import { childUsing, restingOnDevice } from '@householdr/auth';
import type { RequestEvent } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { browserOf } from '#lib/server/client.js';

/** What a page names a child on the device by: the session a tap opens. */
export interface ChildHere {
  id: string;
  name: string;
}

/** The children on this device, the one using it first, if any (ADR-0010 §7, clarification). */
export async function everyChildHere({
  cookies,
  locals,
}: Pick<RequestEvent, 'cookies' | 'locals'>) {
  const context = await authContext();
  const using = await childUsing(context, locals.session);
  const resting = await restingOnDevice(context, browserOf({ cookies, locals }));
  return [...(using ? [using] : []), ...resting];
}

/** Whether a child is using this device and others are on it too, while that is released. */
export async function sharesDevice(event: Pick<RequestEvent, 'cookies' | 'locals'>) {
  const { using, resting } = await childrenOnDevice(event);
  return using !== null && resting.length > 0;
}

/**
 * The children on this device while children's accounts are released (CODE-20): who is using it, null
 * for nobody or someone who isn't on it, and those who rest (ADR-0010 §7, clarification).
 */
export async function childrenOnDevice({
  cookies,
  locals,
}: Pick<RequestEvent, 'cookies' | 'locals'>) {
  if (!locals.flags['children-accounts']) return { using: null, resting: [] };
  const context = await authContext();
  const using = await childUsing(context, locals.session);
  const resting = await restingOnDevice(context, browserOf({ cookies, locals }));
  return {
    using: using && { name: using.name },
    resting: resting.map(({ id, name }): ChildHere => ({ id, name })),
  };
}

/** Whether a child on this device is using it, who can let another use it. The session says so. */
export const mayChangeChild = ({ flags, session }: App.Locals): boolean =>
  flags['children-accounts'] && session !== null && session.managed && session.approved;

/**
 * Whether an adult signed in on a device that children use, and who go on resting there (ADR-0010
 * §7, clarification). By the cookie alone, which signing in brought up to date.
 */
export const childrenStay = ({ cookies, locals }: Pick<RequestEvent, 'cookies' | 'locals'>) =>
  locals.flags['children-accounts'] &&
  locals.session !== null &&
  !mayChangeChild(locals) &&
  Boolean(browserOf({ cookies, locals }).resting);
