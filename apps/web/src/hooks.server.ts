import { subscribe } from 'node:diagnostics_channel';
import type { ServerResponse } from 'node:http';
import { stdoutLogger } from '@householdr/adapters';
import { closedHouseholdOf, householdAccess } from '@householdr/application';
import { currentSession, sessionCookie, useAccount } from '@householdr/auth';
import { error, redirect, type RequestEvent } from '@sveltejs/kit';
import {
  sequence,
  type Handle,
  type HandleServerError,
  type ServerInit,
} from '@sveltejs/kit/hooks';
import { paraglideMiddleware } from './lib/paraglide/server.js';
import { authContext, checkSessionSecret, checkTotpKeys } from './lib/server/auth';
import { currentFlags } from './lib/server/current-flags';
import { reportContact } from './lib/server/report-contact';
import { securityHeaders } from './security';

/**
 * Gives a response the browser hardening of ADR-0017 §4, before anything answers the request. What
 * answers can still set a header of its own. That covers what no hook sees: an error or a redirect
 * thrown in one, a form post from another site, and the files.
 */
const harden = (message: unknown) => {
  const { response } = message as { response: ServerResponse };
  for (const [name, value] of Object.entries(securityHeaders)) response.setHeader(name, value);
};

/** Runs once, before the server takes requests: an error here stops it. */
export const init: ServerInit = () => {
  // Node announces here every request its server takes.
  subscribe('http.server.request.start', harden);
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
  '/change-email/[token]',
  '/change-email',
  '/approve-device/[code]',
  '/approve-device',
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

/** Each request renders in its language, which the page's `lang` attribute names (ADR-0008 §6). */
export const localise: Handle = ({ event, resolve }) =>
  paraglideMiddleware(event.request, ({ locale }) =>
    resolve(event, {
      transformPageChunk: ({ html }) => html.replace('%paraglide.lang%', locale),
    }),
  );

/** Every flag is evaluated once per request, on the server (ADR-0015 §3). */
export const flag: Handle = ({ event, resolve }) => {
  event.locals.flags = currentFlags(event.cookies);
  return resolve(event);
};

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
 */
export const authenticate: Handle = async ({ event, resolve }) => {
  event.locals.session = null;
  if (event.cookies.get(sessionCookie) !== undefined) {
    event.locals.session = await signedInAs(event);
    if (event.locals.session && event.request.body) {
      await complete(event.request);
      event.locals.session = await signedInAs(event);
    }
  }
  return resolve(event);
};

/** The routes anyone may open; every other one needs a session (ADR-0017 §2). */
const open = new Set([
  '/sign-in',
  '/sign-in/passkey/options',
  '/sign-in/passkey',
  '/sign-in/two-factor',
  '/sign-in/device',
  '/sign-in/device/session',
  // A child resting on this device goes on from the sign-in page (ADR-0010 §7, clarification).
  '/change-child',
  // Where signing in to a suspended account leads; it says nothing of whose it is (ADR-0018 §8).
  '/suspended',
  // The link in a waiting device's QR code; the page it leads to needs a session (ADR-0010 §4).
  '/approve-device/[code]',
  '/forgot-password',
  '/recovery-code',
  '/reset-password',
  '/reset-password/passkey/options',
  '/reset-password/passkey',
  '/reset-password/[token]',
  '/sign-up',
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
  '/health',
  // An e-mail's one-click unsubscribe works without signing in (ADR-0014 §6, clarification).
  '/unsubscribe/[token]',
  '/unsubscribe',
  // How to report a vulnerability, for anyone (ADR-0017 §11).
  '/.well-known/security.txt',
]);

/**
 * One guard, deny by default: without a session, a route sends to the sign-in page, and a route in a
 * household needs a membership of it, or is not found, whether or not the household exists
 * (ADR-0017 §2).
 */
export const guard: Handle = async ({ event, resolve }) => {
  const route = event.route.id;
  const { session } = event.locals;
  if (route !== null && !open.has(route) && !session) redirect(303, '/sign-in');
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
    event.locals.membership = { householdId, member };
  }
  return resolve(event);
};

export const handle = sequence(keepReferrer, localise, flag, authenticate, guard);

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
