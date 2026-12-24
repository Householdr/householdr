import { isCountry, type Country } from '../households/countries';

/** The age where no lower one applies (GDPR, article 8(1); ADR-0010 §9). */
const highest = 16;

/**
 * The countries with a lower age, each as read in its law, or at its data protection authority, on
 * 24 December 2026. A country goes in here only once an official source confirms its age: until then
 * it keeps the highest, as too high is better than too low.
 */
const lowerAges: Partial<Record<Country, number>> = {
  // DSG § 4(4): https://www.ris.bka.gv.at/GeltendeFassung.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10001597
  AT: 14,
  // Act of 30 July 2018, article 7: https://www.ejustice.just.fgov.be/eli/wet/2018/07/30/2018040581/justel
  BE: 13,
  // Databeskyttelsesloven § 6(2), at Datatilsynet:
  // https://www.datatilsynet.dk/presse-og-nyheder/nyhedsarkiv/2024/maj/brev-til-boerns-vilkaar-om-boern-og-sociale-medier
  DK: 15,
  // Organic Law 3/2018, article 7: https://www.boe.es/buscar/act.php?id=BOE-A-2018-16673
  ES: 14,
  // Tietosuojalaki 5 §: https://www.finlex.fi/fi/lainsaadanto/2018/1050
  FI: 13,
  // Act 78-17, article 45, at the CNIL: https://www.cnil.fr/fr/la-loi-informatique-et-libertes
  FR: 15,
  // Act 4624/2019, article 21, at the authority: https://www.dpa.gr/el/polites/prostasia
  GR: 15,
  // Legislative Decree 196/2003, article 2-quinquies:
  // https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2003-06-30;196~art2quinquies
  IT: 14,
  // Personal Data Processing Law, section 33: https://likumi.lv/ta/en/en/id/300099-personal-data-processing-law
  LV: 13,
  // Subsidiary Legislation 586.11, regulation 4: https://legislation.mt/eli/sl/586.11/eng
  MT: 13,
  // Personopplysningsloven § 5: https://lovdata.no/dokument/NL/lov/2018-06-15-38/%C2%A75
  NO: 13,
  // Act 58/2019, article 16: https://www.pgdlisboa.pt/leis/lei_mostra_articulado.php?nid=3118&tabela=leis
  PT: 13,
  // Act 2018:218, chapter 2, section 4:
  // https://www.riksdagen.se/sv/dokument-och-lagar/dokument/svensk-forfattningssamling/lag-2018218-med-kompletterande-bestammelser_sfs-2018-218/
  SE: 13,
  // ZVOP-2, article 8, at the authority: https://www.ip-rs.si/zakonodaja/zakon-o-varstvu-osebnih-podatkov/
  SI: 15,
};

/**
 * Whether a child born on `birthDate` has reached the consent age on `date`, from which their account
 * is their own (ADR-0010 §7, §9): the highest of those of `countries`, the ones their households are
 * in, by their codes. Ages are in whole years, as `isAdultOn` counts them.
 */
export function hasConsentAgeOn(
  birthDate: Temporal.PlainDate,
  date: Temporal.PlainDate,
  countries: readonly [string, ...string[]],
): boolean {
  const age = Math.max(
    ...countries.map((code) => (isCountry(code) ? lowerAges[code] : undefined) ?? highest),
  );
  return birthDate.until(date, { largestUnit: 'years' }).years >= age;
}
