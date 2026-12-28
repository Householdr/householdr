import { randomBytes } from 'node:crypto';
import { replaceSession, type Cookie } from '@householdr/auth';
import type { Cookies, RequestEvent } from '@sveltejs/kit';

/**
 * The cookie an account's browsers are recognised by, only to e-mail its holder about a sign-in
 * from a new one (ADR-0010 §2, ADR-0012 §1, clarifications). Its random value says nothing, and
 * lasts a year from the last sign-in.
 */
export const browserCookie = {
  name: '__Host-householdr.browser',
  options: { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 365 * 24 * 60 * 60 },
} as const;

/** What 32 random bytes look like in base64url. */
const madeHere = /^[\w-]{43}$/;

/** Who sends a sign-in: its IP address, user agent and browser, which has its cookie or gets one. */
export function clientOf({
  request,
  cookies,
  getClientAddress,
}: Pick<RequestEvent, 'request' | 'cookies' | 'getClientAddress'>) {
  const known = cookies.get(browserCookie.name);
  const browser = known && madeHere.test(known) ? known : randomBytes(32).toString('base64url');
  return { address: getClientAddress(), userAgent: request.headers.get('user-agent'), browser };
}

/** Keeps the browser's cookie for another year, once it signed in or recovered an account. */
export function keepBrowser(cookies: Cookies, { browser }: { browser: string }) {
  cookies.set(browserCookie.name, browser, browserCookie.options);
}

/**
 * Signs this browser in with the new session's cookies, however it signed in. The session it had
 * until then ends, whichever account it is of, since nothing holds it any more; push on this device
 * stays on for the same account (ADR-0010 §6, clarification).
 */
export async function startSession(
  { cookies, locals }: Pick<RequestEvent, 'cookies' | 'locals'>,
  context: Parameters<typeof replaceSession>[0],
  started: Cookie[],
  client: { browser: string },
) {
  if (locals.session) await replaceSession(context, locals.session, started);
  for (const cookie of started) cookies.set(cookie.name, cookie.value, cookie.options);
  keepBrowser(cookies, client);
}
