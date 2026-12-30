import { createAuth } from '@householdr/auth';
import type { testSignInContext } from '@householdr/auth/testing';
import { paraglideMiddleware } from '#lib/paraglide/server.js';
import { cookieName, type Locale } from '#lib/paraglide/runtime.js';

/**
 * Runs `run` as a request from a reader of `locale`, whose language cookie the server reads as it
 * does for every request (ADR-0008 §6), so what it returns is in their language.
 */
export function inLanguage<T>(locale: Locale, run: () => Promise<T>): Promise<T> {
  const request = new Request('https://householdr.example.org/', {
    headers: { cookie: `${cookieName}=${locale}` },
  });
  // The middleware hands back what `run` gives; it only expects a page's response.
  return paraglideMiddleware(
    request,
    run as unknown as () => Promise<Response>,
  ) as Promise<unknown> as Promise<T>;
}

/** Runs `run` as on an instance whose operator set no TOTP keys (ADR-0017 §7). */
export async function withoutKeys<T>(
  { context, secret }: Awaited<ReturnType<typeof testSignInContext>>,
  run: () => Promise<T>,
): Promise<T> {
  const { auth, db } = context;
  context.auth = createAuth({ db, baseUrl: 'https://householdr.example.org', secret });
  return run().finally(() => {
    context.auth = auth;
  });
}
