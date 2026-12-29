/** The languages every text of the app is written in, the source language first (ADR-0016 §1, §4). */
export const languages = ['en', 'nl', 'fr'] as const;
export type Language = (typeof languages)[number];

/**
 * The countries whose conventions a culture can have: every one, wherever households can be
 * (ADR-0016 §1), by its ISO 3166-1 alpha-2 code.
 */
export const cultureCountries: readonly string[] = [
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR',
  'BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ',
  'EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW',
  'GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY',
  'KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV',
  'MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY',
  'QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG',
  'TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM',
  'ZW',
].flatMap((codes) => codes.split(' '));

const cultureParts = /^([a-z]{2,3})-([A-Z]{2})$/;

/**
 * The language and the country of a culture, such as `nl-BE` (ADR-0008 §6): the language only if the
 * app has it, null otherwise (ADR-0016 §1).
 */
export function partsOf(culture: string): { language: Language | null; country: string } {
  const [, code, country] = cultureParts.exec(culture) ?? [];
  if (country === undefined) throw new Error(`${culture} is not a culture.`);
  return { language: languages.find((language) => language === code) ?? null, country };
}
