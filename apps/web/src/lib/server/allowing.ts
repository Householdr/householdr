import {
  assistantAnswer,
  assistants,
  authorizationFields,
  readAuthorizationRequest,
  type AuthorizationRequest,
} from '@householdr/auth';
import { redirect, type RequestEvent } from '@sveltejs/kit';
import { allowPath } from './assistant-addresses';

/**
 * The cookie that keeps what an assistant asked while someone signs in first, for 10 minutes at most
 * (ADR-0053 §3). It holds no secret: the assistant sent all of it through the browser.
 */
export const allowingCookie = {
  name: '__Host-householdr.allowing',
  options: { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 10 * 60 },
} as const;

const theirOrigins = assistants.map(({ returnTo }) => new URL(returnTo).origin);

/** Leads back to an assistant, at `to`: never to any other site (§2). */
export function backToAssistant(to: string): never {
  redirect(303, to, { external: theirOrigins });
}

type Asking = Pick<RequestEvent, 'cookies' | 'url'>;

/** The query of our page for `request`, with what we know of it and nothing else. */
export const asked = (request: AuthorizationRequest) => authorizationFields(request).toString();

/**
 * What the assistant asks, from the page's whole address, checked anew each time; null if no assistant
 * that we know does. Whoever comes back from signing in gets the address again, once. An assistant that
 * asks something else gets that said, on its own address.
 */
export function assistantAsking({ cookies, url }: Asking): AuthorizationRequest | null {
  const kept = cookies.get(allowingCookie.name);
  if (url.search === '' && kept !== undefined) {
    cookies.delete(allowingCookie.name, allowingCookie.options);
    const fields = new URLSearchParams(Buffer.from(kept, 'base64url').toString());
    const before = readAuthorizationRequest(fields, url.origin);
    if (before.ok) redirect(303, `${allowPath}?${asked(before.request)}`);
  }
  const read = readAuthorizationRequest(url.searchParams, url.origin);
  if (read.ok) return read.request;
  if (read.error === 'refused') backToAssistant(read.to);
  return null;
}

/** Leads to signing in, which comes back to `request` (§3). */
export function signInToAllow(
  cookies: RequestEvent['cookies'],
  request: AuthorizationRequest,
): never {
  const kept = Buffer.from(asked(request)).toString('base64url');
  cookies.set(allowingCookie.name, kept, allowingCookie.options);
  redirect(303, '/sign-in?next=allow');
}

/** Where "Don't allow" leads: back to the assistant, which gets nothing (§3). */
export const notAllowed = (request: AuthorizationRequest, origin: string) =>
  assistantAnswer(request, { error: 'access_denied' }, origin);
