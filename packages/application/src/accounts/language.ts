import { languages, partsOf, type Language } from '@householdr/domain';
import { defaultFlags } from '../flags/values';
import type { Flags } from '../ports';

/**
 * The languages someone can choose, for themselves or for a household: the app's, French only while
 * its own release flag is on too, or English only while no language can be chosen (ADR-0016 §1, §2;
 * CODE-20).
 */
export const offeredLanguages = (flags: Flags = defaultFlags): readonly Language[] =>
  flags.isOn('choose-language')
    ? languages.filter((language) => language !== 'fr' || flags.isOn('french'))
    : ['en'];

/**
 * The language to write for an account of `culture` in (ADR-0016 §1, §7): its own, or English when
 * the app doesn't offer it.
 */
export function languageFor(culture: string, flags: Flags): Language {
  const { language } = partsOf(culture);
  return offeredLanguages(flags).find((offered) => offered === language) ?? 'en';
}

/** The culture to write for an account of `culture` in: `languageFor` it, with its own country. */
export const cultureFor = (culture: string, flags: Flags) =>
  `${languageFor(culture, flags)}-${partsOf(culture).country}`;
