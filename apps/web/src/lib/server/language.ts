import { languageFor } from '@householdr/application';
import { languages, type Language } from '@householdr/domain';
import type { RequestEvent } from '@sveltejs/kit';
import {
  baseLocale,
  cookieName,
  extractLocaleFromHeader,
  isLocale,
  type Locale,
} from '#lib/paraglide/runtime.js';
import { flagsOf } from './flags-of';

/**
 * The cookie that holds the language someone chose, for the pages before signing in (ADR-0016 §2,
 * ADR-0012 §1), for a year. Once signed in, their account says it.
 */
export const languageCookie = {
  name: '__Host-householdr.language',
  options: { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 365 * 24 * 60 * 60 },
} as const;

/** `code` as a language of the app, if it is one. */
export const languageFrom = (code: unknown): Language | undefined =>
  languages.find((language) => language === code);

/**
 * The language a request's page is in (ADR-0016 §1, §2): the account's; before signing in, the one
 * chosen on this browser, or else the first it asks for that the app has. English when the app
 * doesn't have it, and for everyone while the release flag is off (CODE-20).
 */
export function pageLanguage({ cookies, locals, request }: RequestEvent): Locale {
  if (import.meta.env.MODE !== 'production') {
    // Paraglide's own cookie picks any locale in development and tests, the pseudo-locale included
    // (ADR-0016 §5).
    const forced = cookies.get(cookieName);
    if (isLocale(forced)) return forced;
  }
  if (!locals.flags['choose-language']) return baseLocale;
  if (locals.session) return languageFor(locals.session.culture, flagsOf(locals));
  const chosen = languageFrom(cookies.get(languageCookie.name));
  return chosen ?? extractLocaleFromHeader(request) ?? baseLocale;
}
