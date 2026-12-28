import { partsOf, type Language } from '@householdr/domain';
import type { Flags } from '../ports';

/**
 * The language to write for an account of `culture` in (ADR-0016 §1, §7): its own, or English when
 * the app doesn't have it, and for everyone while the release flag is off (CODE-20).
 */
export const languageFor = (culture: string, flags: Flags): Language =>
  (flags.isOn('choose-language') ? partsOf(culture).language : null) ?? 'en';

/** The culture to write for an account of `culture` in: `languageFor` it, with its own country. */
export const cultureFor = (culture: string, flags: Flags) =>
  `${languageFor(culture, flags)}-${partsOf(culture).country}`;
