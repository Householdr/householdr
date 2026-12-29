import { countries, isCountry, timeZonesOf } from '@householdr/domain';
import { countryName, languageName, timeZoneName } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';

/** The settings the form shows: the saved ones, or what was entered (UI-10). */
interface Shown {
  country: string;
  timeZone: string;
}

/** What a form of the page led to, if any was sent. */
type Sent = { saved?: boolean; helping?: boolean | undefined } | null | undefined;

/**
 * The choices of the household's settings (ADR-0007 §2): every country by its name, the chosen
 * country's time zones, its main one first, and the offered languages. Names are written in
 * `locale`, the one the root layout gives the page (ADR-0008 §6). Choosing another country chooses
 * its main time zone; without JavaScript, the server asks for one of the new country's instead.
 */
export function useHouseholdSettings(
  shown: () => Shown,
  languages: readonly string[],
  locale: string,
) {
  const chosen = $state({ country: shown().country, timeZone: shown().timeZone });
  // When the page loads other values, such as after saving, the form shows them. Loading the same
  // ones again changes nothing, so a choice just made stays.
  const loaded = $derived(shown().country);
  const loadedZone = $derived(shown().timeZone);
  $effect.pre(() => {
    chosen.country = loaded;
    chosen.timeZone = loadedZone;
  });

  /** What “Help improve Householdr” was switched to on this page, until the settings are saved. */
  let helping = $state<boolean>();

  const collator = new Intl.Collator(locale);
  const countryOptions = countries
    .map((code) => ({ code, name: countryName(code, locale) }))
    .sort((a, b) => collator.compare(a.name, b.name));
  const languageOptions = languages.map((code) => ({ code, name: languageName(code) }));
  const timeZones = $derived(
    (isCountry(chosen.country) ? timeZonesOf(chosen.country) : []).map((timeZone) => ({
      timeZone,
      name: timeZoneName(timeZone, locale),
    })),
  );

  return {
    chosen,
    countryOptions,
    languageOptions,
    get timeZones() {
      return timeZones;
    },
    /** Chooses a country, and its main time zone with it. */
    chooseCountry: (country: string) => {
      chosen.country = country;
      chosen.timeZone = isCountry(country) ? (timeZonesOf(country)[0] ?? '') : '';
    },
    /** What just changed, in words; nothing for a refusal, which the page shows by itself. */
    status: (sent: Sent) => {
      const switchedTo = helping ?? sent?.helping;
      if (switchedTo === undefined) return sent?.saved ? m['settings.saved']() : '';
      return switchedTo ? m['help-improve.switched-on']() : m['help-improve.switched-off']();
    },
    /** Says what the switch was set to, or nothing any more. */
    switched: (on: boolean | undefined) => {
      helping = on;
    },
    /** A country's name, in the reader's language. */
    countryName: (code: string) => countryName(code, locale),
    /** A time zone's city and name, in the reader's language. */
    timeZoneName: (timeZone: string) => timeZoneName(timeZone, locale),
  };
}
