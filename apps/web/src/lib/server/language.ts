import { languageFor, offeredLanguages, type Flags } from '@householdr/application';
import type { Language } from '@householdr/domain';
import type { RequestEvent } from '@sveltejs/kit';
import { baseLocale, cookieName, isLocale, type Locale } from '#lib/paraglide/runtime.js';
import { flagsOf } from './flags-of';

/**
 * The cookie that holds the language someone chose, for the pages before signing in (ADR-0016 §2,
 * ADR-0012 §1), for a year. Once signed in, their account says it.
 */
export const languageCookie = {
  name: '__Host-householdr.language',
  options: { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 365 * 24 * 60 * 60 },
} as const;

/** `code` as a language of the app, if it offers it (ADR-0016 §1, CODE-20). */
export const languageFrom = (code: unknown, flags: Flags): Language | undefined =>
  offeredLanguages(flags).find((language) => language === code);

/**
 * The language that whoever sends a request chose for themselves (ADR-0016 §2): their account's, or
 * before signing in the one chosen on this browser. None without a choice, nor while the release flag
 * is off (CODE-20).
 */
export function chosenLanguage({
  cookies,
  locals,
}: Pick<RequestEvent, 'cookies' | 'locals'>): Language | undefined {
  if (!locals.flags['choose-language']) return undefined;
  const flags = flagsOf(locals);
  if (locals.session) return languageFor(locals.session.culture, flags);
  return languageFrom(cookies.get(languageCookie.name), flags);
}

/** The first language that a browser asks for and the app offers, whatever the country. */
function askedLanguage({ locals, request }: Pick<RequestEvent, 'locals' | 'request'>) {
  const asked = (request.headers.get('accept-language') ?? '').split(',').map((entry) => {
    const [tag = '', ...parameters] = entry.split(';').map((part) => part.trim().toLowerCase());
    const weight = parameters.find((parameter) => parameter.startsWith('q='))?.slice(2);
    return { code: tag.split('-')[0], weight: Number(weight ?? 1) };
  });
  const flags = flagsOf(locals);
  return asked
    .filter(({ weight }) => weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .map(({ code }) => languageFrom(code, flags))
    .find((language) => language !== undefined);
}

/**
 * The language a request's page is in (ADR-0016 §1, §2): the account's; before signing in, the one
 * chosen on this browser, or else the first it asks for that the app has. English when the app
 * doesn't have it, and for everyone while the release flag is off (CODE-20).
 */
export function pageLanguage(event: RequestEvent): Locale {
  if (import.meta.env.MODE !== 'production') {
    // Paraglide's own cookie picks any locale in development and tests, the pseudo-locale included
    // (ADR-0016 §5).
    const forced = event.cookies.get(cookieName);
    if (isLocale(forced)) return forced;
  }
  if (!event.locals.flags['choose-language']) return baseLocale;
  return chosenLanguage(event) ?? askedLanguage(event) ?? baseLocale;
}
