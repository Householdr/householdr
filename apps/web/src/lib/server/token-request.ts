import type { IncomingMessage } from 'node:http';

/** Where an assistant's server gets tokens (ADR-0053 §5). */
export const tokenPath = '/oauth/token';

/** What the form of such a request is called from here on: no type that a browser sends by itself. */
export const tokenRequest = 'application/x-householdr-token-request';

/**
 * Lets a form sent to exactly `tokenPath` without an `Origin` past SvelteKit's origin check, by naming
 * its type differently before SvelteKit sees it (ADR-0053 §5): it comes from a server, which has no
 * origin. Its cookies go first. Every other request stays as it is. Node calls this for each request
 * it takes, where an error would end the whole server, so there is nothing in it that throws.
 */
export function takeTokenRequest({
  method,
  url,
  headers,
}: Pick<IncomingMessage, 'method' | 'url' | 'headers'>) {
  if (method !== 'POST' || url !== tokenPath || headers.origin !== undefined) return;
  delete headers.cookie;
  const type = headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase();
  if (type === 'application/x-www-form-urlencoded') headers['content-type'] = tokenRequest;
}
