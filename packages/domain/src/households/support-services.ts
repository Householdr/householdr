import type { Language } from '../cultures/culture';
import { isCountry, type Country } from './countries';

/** A support service for domestic violence: its name, its phone number and its website. */
export interface SupportService {
  name: string;
  phone: string;
  website: string;
}

/**
 * The support services for domestic violence the leave flow and the help pages name, by country
 * (ADR-0018 §8, clarification): one per country, from this list, which grows by pull request. Where a
 * country has one for each of its languages, the others are in `servicesInLanguage`.
 */
const services: Partial<Record<Country, SupportService>> = {
  BE: { name: '1712', phone: '1712', website: 'https://www.1712.be' },
  FR: { name: '3919', phone: '3919', website: 'https://arretonslesviolences.gouv.fr' },
  NL: { name: 'Veilig Thuis', phone: '0800 2000', website: 'https://veiligthuis.nl' },
};

/** Those of a country for the readers of one language, checked with the service or its government. */
const servicesInLanguage: Partial<Record<Country, Partial<Record<Language, SupportService>>>> = {
  // 1712 is the Flemish Community's line, this the French Community's.
  BE: {
    fr: {
      name: 'Écoute violences conjugales',
      phone: '0800 30 030',
      website: 'https://www.ecouteviolencesconjugales.be',
    },
  },
};

/**
 * The support service for domestic violence in country `code`, the household's, which is all we
 * know of where a member lives, for a reader of `language` (ADR-0018 §8, clarifications): none for a
 * country without one yet.
 */
export function supportServiceIn(code: string, language?: Language): SupportService | undefined {
  if (!isCountry(code)) return undefined;
  return (language && servicesInLanguage[code]?.[language]) ?? services[code];
}
