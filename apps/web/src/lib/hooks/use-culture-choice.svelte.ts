import { cultureCountries, languages } from '@householdr/domain';
import { countryName, languageName } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';

/** A language of the app, or none when it doesn't have it, and a country. */
export interface Culture {
  language: string | null;
  country: string;
}

/**
 * What someone can choose to read the app in (ADR-0016 §1, §2): each language in its own name, and
 * every country by its name in `locale`, in the order of those names.
 */
export function useCultureChoice(locale: () => string) {
  const countries = $derived.by(() => {
    const collator = new Intl.Collator(locale());
    return cultureCountries
      .map((code) => ({ code, name: countryName(code, locale()) }))
      .sort((a, b) => collator.compare(a.name, b.name));
  });
  return {
    languages: languages.map((code) => ({ code, name: languageName(code) })),
    get countries() {
      return countries;
    },
    /** A choice as saved, in words. */
    said: ({ language, country }: Culture) =>
      m['account.language-now']({
        language: languageName(language ?? 'en'),
        country: countryName(country, locale()),
      }),
  };
}
