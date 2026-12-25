import { randomBytes } from 'node:crypto';
import {
  makeWay,
  restingCookie,
  sessionCookie,
  type Browser,
  type Cookie,
  type SignInContext,
} from '@householdr/auth';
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

/** Who is signed in on this browser, and the children resting there (ADR-0010 §7, clarification). */
export const browserOf = ({
  cookies,
  locals,
}: Pick<RequestEvent, 'cookies' | 'locals'>): Browser => ({
  session: locals.session,
  using: cookies.get(sessionCookie),
  resting: cookies.get(restingCookie),
});

/**
 * Signs this browser in with the new session's cookies, however it signed in. The session it had
 * until then ends, whichever account it is of, since nothing holds it any more; push on this device
 * stays on for the same account (ADR-0010 §6, clarification). Only that of a child on the device
 * rests, with the others there (§7, clarification).
 */
export async function startSession(
  { cookies, locals }: Pick<RequestEvent, 'cookies' | 'locals'>,
  context: Pick<SignInContext, 'auth' | 'db' | 'clock'>,
  started: Cookie[],
  client: { browser: string },
) {
  const resting = await makeWay(context, browserOf({ cookies, locals }), started);
  for (const cookie of [...started, ...(resting ? [resting] : [])])
    cookies.set(cookie.name, cookie.value, cookie.options);
  keepBrowser(cookies, client);
}
