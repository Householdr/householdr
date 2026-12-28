import { error } from '@sveltejs/kit';
import { isLocale, type Locale } from '#lib/paraglide/runtime.js';

/**
 * Whether the consent box of `form` was ticked, and the `sentence` beside it as the page showed it,
 * which the consent is kept with (ADR-0010 §9). The page says which language it was in, in
 * `shown-in`: the person may have chosen another since, in another tab. The words are ours, never the
 * browser's.
 */
export function consentIn(
  form: FormData,
  sentence: (inputs: Record<string, never>, options: { locale: Locale }) => string,
) {
  // A ticked checkbox sends `on`; one left empty sends nothing.
  const consent = form.get('consent') === 'on';
  const language = form.get('shown-in');
  // Without a consent nothing is kept, so any language will do.
  if (consent && !isLocale(language)) error(400);
  const locale = isLocale(language) ? language : 'en';
  return { consent, consentText: { text: sentence({}, { locale }), language: locale } };
}
