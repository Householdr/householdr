import { collect, needsDeviceSignIn } from '#lib/server/device-sign-in.js';
import { requireSameOrigin } from '#lib/server/same-origin.js';
import type { RequestHandler } from './$types';

/**
 * What the waiting page asks every few seconds: whether this browser is signed in now, which it is
 * once another device approved it (ADR-0010 §4).
 */
export const POST: RequestHandler = async (event) => {
  needsDeviceSignIn(event.locals);
  requireSameOrigin(event.request, event.url);
  return Response.json({ state: await collect(event) });
};
