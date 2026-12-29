import { countries, countryOfTimeZone, isCountry, timeZonesOf } from '@householdr/domain';
import { onMount } from 'svelte';
import { countryName, languageName, timeZoneName, weekdayName } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';

/** A field of a new household's form, by the name the server gives it. */
export type SetupField =
  | 'name'
  | 'country'
  | 'timeZone'
  | 'language'
  | 'weekStartDay'
  | 'headName'
  | 'headLanguage'
  | 'adult'
  | 'terms';

/**
 * Why the server refused a field, in words (CODE-13), in the order the form shows the fields, which
 * its error summary follows.
 */
export const setupProblems: Record<SetupField, () => string> = {
  name: m['household-setup.invalid-name'],
  country: m['household-setup.invalid-country'],
  timeZone: m['household-setup.invalid-time-zone'],
  language: m['household-setup.invalid-language'],
  weekStartDay: m['household-setup.invalid-week-start'],
  headName: m['household-setup.invalid-head-name'],
  headLanguage: m['household-setup.invalid-head-language'],
  adult: m['household-setup.invalid-adult'],
  terms: m['household-setup.invalid-terms'],
};

/** The refused fields among `invalid` for the error summary, in the form's order. */
export const refusedFields = (invalid: readonly SetupField[]) =>
  (Object.keys(setupProblems) as SetupField[])
    .filter((id) => invalid.includes(id))
    .map((id) => ({ id, problem: setupProblems[id]() }));

/** What the form starts with, such as what was entered when it was refused (UI-10). */
export interface Entered {
  name: string;
  country: string;
  timeZone: string;
  language: string;
  weekStartDay: string;
  headName: string;
  headLanguage: string;
  adult: boolean;
  terms: boolean;
}

/** A country's time zones, its main one first. */
const zonesOf = (country: string): readonly string[] =>
  isCountry(country) ? timeZonesOf(country) : [];

/**
 * The fields of a new household and its head (ADR-0007 §2), starting with what was `entered`. The
 * country and time zone come from the browser's time zone, never its IP address, and the languages are
 * the one the head `chose` already (ADR-0016 §2), or else the browser's, where they are offered; the
 * head confirms them. Names are written in `locale`.
 */
export function useHouseholdFields(
  languages: readonly string[],
  locale: string,
  chose: string | null,
  entered: Partial<Entered> = {},
) {
  const chosen = languages.find((code) => code === chose);
  const starts = chosen ?? languages[0] ?? '';
  const country = entered.country ?? '';
  const zones = zonesOf(country);
  const fields = $state({
    name: '',
    language: starts,
    // A select's value: 1 is Monday, the default (ADR-0007 §2).
    weekStartDay: '1',
    headName: '',
    headLanguage: starts,
    adult: false,
    terms: false,
    ...entered,
    country,
    // Without JavaScript, a country chosen brings its time zones only once the form comes back.
    timeZone: zones.find((zone) => zone === entered.timeZone) ?? zones[0] ?? '',
  });

  onMount(() => {
    if (fields.country) return;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const found = countryOfTimeZone(timeZone);
    if (found) {
      fields.country = found;
      fields.timeZone = timeZone;
    }
    if (chosen) return;
    const language = navigator.languages
      .map((tag) => tag.split('-')[0]?.toLowerCase() ?? '')
      .find((code) => languages.includes(code));
    if (language) {
      fields.language = language;
      fields.headLanguage = language;
    }
  });

  const collator = new Intl.Collator(locale);
  const countryOptions = countries
    .map((code) => ({ code, name: countryName(code, locale) }))
    .sort((a, b) => collator.compare(a.name, b.name));
  const languageOptions = languages.map((code) => ({ code, name: languageName(code) }));
  const weekdays = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, name: weekdayName(day, locale) }));
  // The chosen country's time zones, its main one first.
  const timeZones = $derived(
    zonesOf(fields.country).map((timeZone) => ({ timeZone, name: timeZoneName(timeZone, locale) })),
  );

  return {
    fields,
    countryOptions,
    languageOptions,
    weekdays,
    get timeZones() {
      return timeZones;
    },
    /** Chooses a country, and its main time zone with it. */
    chooseCountry: (chosen: string) => {
      fields.country = chosen;
      fields.timeZone = zonesOf(chosen)[0] ?? '';
    },
  };
}
