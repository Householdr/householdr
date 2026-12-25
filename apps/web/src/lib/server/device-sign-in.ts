import { childUsing, collectSession, deviceCookie, restingOnDevice } from '@householdr/auth';
import { error, type RequestEvent } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { browserOf, clientOf, startSession } from '#lib/server/client.js';

/** Signing in from another device exists while signing in is released (CODE-20). */
export function needsDeviceSignIn(locals: App.Locals) {
  if (!locals.flags['sign-in']) error(404);
}

/** Signs this browser in if its request was approved (ADR-0010 §4), and sets its session's cookie. */
export async function collect({
  cookies,
  getClientAddress,
  locals,
  request,
}: Pick<RequestEvent, 'cookies' | 'getClientAddress' | 'locals' | 'request'>) {
  const context = await authContext();
  const client = clientOf({ request, cookies, getClientAddress });
  const browser = browserOf({ cookies, locals });
  const using = await childUsing(context, locals.session);
  const children = [...(using ? [using] : []), ...(await restingOnDevice(context, browser))];
  const others = children.map(({ accountId }) => accountId);
  const result = await collectSession(context, cookies.get(deviceCookie), client, { others });
  if (!result.ok) return result.error;
  await startSession({ cookies, locals }, context, result.cookies, client);
  return 'signed-in';
}
