import { subscribe } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { stdoutLogger } from '@householdr/adapters';
import { closedHouseholdOf, householdAccess, livesAlone } from '@householdr/application';
import {
  currentSession,
  readAuthorizationRequest,
  sessionCookie,
  useAccount,
} from '@householdr/auth';
import { error, redirect, type RequestEvent } from '@sveltejs/kit';
import {
  sequence,
  type Handle,
  type HandleServerError,
  type ServerInit,
} from '@sveltejs/kit/hooks';
import { pageInLanguage } from './language-scripts';
import { signInFor } from './lib/after-sign-in.js';
import { cookieName } from './lib/paraglide/runtime.js';
import { paraglideMiddleware } from './lib/paraglide/server.js';
import { allowPath } from './lib/server/assistant-addresses';
import { authContext, checkOrigin, checkSessionSecret, checkTotpKeys } from './lib/server/auth';
import { currentFlags } from './lib/server/current-flags';
import { dividingRoutes } from './lib/server/dividing-routes';
import { pageLanguage } from './lib/server/language';
import { openRoutes } from './lib/server/open-routes';
import { reportContact } from './lib/server/report-contact';
import { themeOf } from './lib/server/theme';
import { takeTokenRequest } from './lib/server/token-request';
import { barMedia } from './lib/theme.js';
import { securityHeaders } from './security';

/**
 * Gives a response the browser hardening of ADR-0017 §4, before anything answers the request. What
 * answers can still set a header of its own. That covers what no hook sees: an error or a redirect
 * thrown in one, a form post from another site, and the files. A request for an assistant's tokens is
 * let past SvelteKit's origin check here, the only place that sees it before (ADR-0053 §5).
 */
const harden = (message: unknown) => {
  const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
  takeTokenRequest(request);
  for (const [name, value] of Object.entries(securityHeaders)) response.setHeader(name, value);
};

/** Runs once, before the server takes requests: an error here stops it. */
export const init: ServerInit = () => {
  // Node announces here every request its server takes.
  subscribe('http.server.request.start', harden);
  checkOrigin();
  checkSessionSecret();
  checkTotpKeys();
  reportContact();
};

/** The pages reached through a token link, from the link's own address to the page it leads to. */
const tokenLinkPages = new Set([
  '/reset-password/[token]',
  '/reset-password',
  '/reset-password/passkey/options',
  '/reset-password/passkey',
  '/sign-up/[token]',
  '/sign-up/household',
  '/sign-up/household/passkey/options',
  '/sign-up/household/passkey',
  '/invitations/[token]',
  '/invitation',
  '/invitation/passkey/options',
  '/invitation/passkey',
  '/guardian-invitations/[token]',
  '/guardian-invitation',
  '/unsubscribe/[token]',
  '/unsubscribe',
  '/stop-take-over/[token]',
  '/stop-take-over',
  '/change-email/[token]',
  '/change-email',
  '/approve-device/[code]',
  '/approve-device',
  '/calendar/[token].ics',
  '/allow',
]);

/**
 * Pages reached through a token link send no referrer to other sites, so the token can't leak there,
 * yet their forms keep their origin (ADR-0017 §4, clarification).
 */
export const keepReferrer: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);
  if (tokenLinkPages.has(event.route.id ?? '')) {
    response.headers.set('referrer-policy', 'same-origin');
  }
  return response;
};

/**
 * Lets the form of the page where someone allows an assistant lead on to the return address of the one
 * that asks, which browsers hold to `form-action` too (ADR-0053 §5): that address, on that page alone.
 */
export const leadBack: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);
  if (event.route.id !== allowPath) return response;
  const asking = readAuthorizationRequest(event.url.searchParams, event.url.origin);
  const policy = response.headers.get('content-security-policy');
  if (asking.ok && policy !== null) {
    const { returnTo } = asking.request.assistant;
    const wider = policy.replace("form-action 'self'", `form-action 'self' ${returnTo}`);
    response.headers.set('content-security-policy', wider);
  }
  return response;
};

/**
 * Each request renders in its language, which the page's `lang` attribute names (ADR-0008 §6). It
 * depends on the account and the flags, so Paraglide is told by a cookie of its own, on a request
 * only it sees. The page loads the scripts of that language alone (ADR-0054 §2). It also names its theme, so it is drawn in it from the start (ADR-0011 §3).
 */
export const localise: Handle = ({ event, resolve }) => {
  const headers = { cookie: `${cookieName}=${pageLanguage(event)}` };
  const theme = themeOf(event.cookies);
  return paraglideMiddleware(new Request(event.url, { headers }), ({ locale }) =>
    resolve(event, {
      transformPageChunk: ({ html }) =>
        pageInLanguage(locale, html)
          .replace('%paraglide.lang%', locale)
          .replace('%householdr.theme%', theme)
          .replace('%householdr.light%', barMedia[theme].light)
          .replace('%householdr.dark%', barMedia[theme].dark),
    }),
  );
};

/**
 * Every flag is evaluated once per request, on the server, for the household its address names
 * (ADR-0015 §3). The guard also takes an ID in capitals, which Flipt would take for another
 * household's. Whoever isn't in the household is stopped by the guard, before a page is made.
 */
export const flag: Handle = ({ event, resolve }) => {
  event.locals.flags = currentFlags(event.cookies, event.params.household?.toLowerCase());
  return resolve(event);
};

/**
 * The routes that never look at a session: a calendar's address is for whoever has it (ADR-0041), and
 * the API's and the MCP server's take an access key, never cookies (ADR-0025 §4, ADR-0026 §2), and an
 * assistant's server asks tokens with a code (ADR-0053 §5).
 */
const withoutSession = new Set([
  '/calendar/[token].ics',
  '/api/v1/tasks',
  '/api/v1/tasks/[id]/done',
  '/mcp',
  '/oauth/token',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
]);

/** Who the request is signed in as now, from its session cookie. */
const signedInAs = async ({ cookies, request }: RequestEvent) => {
  const context = await authContext();
  const { session, cookies: changed } = await currentSession(context.auth, request.headers);
  for (const cookie of changed) cookies.set(cookie.name, cookie.value, cookie.options);
  // A suspended account can't be used (ADR-0018 §8, clarifications).
  return session && (await useAccount(context, session.accountId)) ? session : null;
};

/**
 * Waits until all of the request's body is in, which the route still reads itself. A body that is too
 * large or breaks off is left to the route as well, which meets the same error when it reads it.
 */
const complete = (request: Request) =>
  request
    .clone()
    .body?.pipeTo(new WritableStream())
    .catch(() => undefined);

/**
 * Who the request is signed in as, from its session cookie (ADR-0010 §6, ADR-0023 §2,
 * clarification). Only a request with the cookie needs the database. One with a body, such as a
 * form, waits for it once signed in, so that who is asking is looked up when the request is complete.
 * What works without signing in looks at no session either.
 */
export const authenticate: Handle = async ({ event, resolve }) => {
  event.locals.session = null;
  const own = !withoutSession.has(event.route.id ?? '');
  if (own && event.cookies.get(sessionCookie) !== undefined) {
    event.locals.session = await signedInAs(event);
    if (event.locals.session && event.request.body) {
      await complete(event.request);
      event.locals.session = await signedInAs(event);
    }
  }
  return resolve(event);
};

/**
 * One guard, deny by default: without a session, a route sends to the sign-in page, which leads back
 * to a page of a household or the account (ADR-0010 §2, clarification), and a route in a household
 * needs a membership of it, or is not found, whether or not the household exists (ADR-0017 §2). In
 * a household of one, the routes that are only about dividing lead to its page (ADR-0036 §2).
 */
export const guard: Handle = async ({ event, resolve }) => {
  const route = event.route.id;
  const { session } = event.locals;
  if (route !== null && !openRoutes.has(route) && !session) {
    // Only an opened page is worth going back to: what a form sent is gone.
    const opened = event.request.method === 'GET';
    redirect(303, opened ? signInFor(event.url.pathname) : '/sign-in');
  }
  event.locals.membership = null;
  const householdId = event.params.household;
  if (householdId !== undefined) {
    const member = session
      ? await householdAccess(await authContext(), session.accountId, householdId, { opens: true })
      : null;
    if (!member) {
      // Of a closed household, its heads see only the page that restores it (ADR-0012 §6).
      if (session) {
        const context = { ...(await authContext()), account: session.accountId };
        const closed = await closedHouseholdOf(context, householdId);
        if (closed) redirect(303, `/closed-households/${closed.id}`);
      }
      error(404);
    }
    if (member === 'paused') redirect(303, '/paused');
    const membership = { householdId, member };
    if (
      dividingRoutes.has(route ?? '') &&
      (await livesAlone({ ...(await authContext()), ...membership }))
    ) {
      redirect(303, `/households/${householdId}`);
    }
    event.locals.membership = membership;
  }
  return resolve(event);
};

export const handle = sequence(keepReferrer, leadBack, flag, authenticate, localise, guard);

/**
 * An unexpected error is logged as the worker logs one, so without a failed query's values (SEC-3,
 * CODE-3), and names its route by its id: an address can hold a link's token. The message of any
 * other error is logged as it is, so none may be thrown with what a visitor entered in it. An
 * expected error, or a page that isn't there, is no failure to log. The visitor sees the error page,
 * which says nothing of the error itself (ADR-0017 §3).
 */
export const handleError: HandleServerError = ({ kind, error, event }) => {
  if (kind !== 'unknown') return;
  const fields = { method: event.request.method, route: event.route.id, status: 500 };
  stdoutLogger().error('request.failed', fields, error);
};
