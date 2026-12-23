import { collectSession, deviceCookie } from '@householdr/auth';
import { error, type RequestEvent } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { clientOf, keepBrowser } from '#lib/server/client.js';

/** Signing in from another device exists while it and signing in are released (CODE-20). */
export function needsDeviceSignIn(locals: App.Locals) {
  if (!locals.flags['sign-in'] || !locals.flags['device-sign-in']) error(404);
}

/** Signs this browser in if its request was approved (ADR-0010 §4), and sets its session's cookie. */
export async function collect({
  cookies,
  getClientAddress,
  request,
}: Pick<RequestEvent, 'cookies' | 'getClientAddress' | 'request'>) {
  const client = clientOf({ request, cookies, getClientAddress });
  const result = await collectSession(await authContext(), cookies.get(deviceCookie), client);
  if (!result.ok) return result.error;
  for (const cookie of result.cookies) cookies.set(cookie.name, cookie.value, cookie.options);
  keepBrowser(cookies, client);
  return 'signed-in';
}
