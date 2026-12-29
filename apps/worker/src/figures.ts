import { defaultFlags, type FiguresReport } from '@householdr/application';
import { m } from './lib/paraglide/messages.js';
import { templateNames } from './template-names';

const tooFew = 'too few households';

type Share = FiguresReport['figures']['stayed'];

const share = (value: Share) =>
  value === null ? tooFew : typeof value === 'number' ? `${String(value)}%` : `${value}%`;
const count = (value: number | null) => (value === null ? tooFew : String(value));
/** Minutes come to a multiple of 5, so what is less than half of that comes to none. */
const minutes = (value: number | null) =>
  value === null ? tooFew : value === 0 ? 'under 5 minutes' : `${String(value)} minutes`;
const times = (value: number | null) =>
  value === null ? tooFew : value === 0 ? 'less than once' : `${String(value)} times`;

/**
 * The operator's figures as the command prints them, in English, with what limits them (ADR-0052 §3,
 * §4).
 */
export function figureLines({ month, figures }: FiguresReport): string[] {
  // This program doesn't wait for a flag server.
  const nameOf = templateNames(defaultFlags);
  const countries = new Intl.DisplayNames('en', { type: 'region' });
  return [
    `Figures for ${month.toString()}, in UTC, over the households that count`,
    'Each is over at least 10 households, and rounded. Shares done and minutes are the middle ones, so',
    'one household’s own: for you, not to publish.',
    '',
    `Active households: ${count(figures.active)}`,
    `Staying power, still active in the 8th week after their first: ${share(figures.stayed)}`,
    '  Deleted households are gone, so this is higher than it is.',
    `Plans followed, planned tasks done in their week: ${share(figures.done)}`,
    `Changed by hand, swapped or given by a head: ${share(figures.byHand)}`,
    '  This includes changes to a draft.',
    '',
    'Per country:',
    ...figures.countries.map(
      ({ country, active, done, minutesPerWeek }) =>
        `- ${country === null ? 'other countries' : (countries.of(country) ?? country)}: active ${count(active)}, done ${share(done)}, planned per week ${minutes(minutesPerWeek)}`,
    ),
    '',
    'Per ready-made task:',
    ...figures.tasks.map(
      ({ template, households, minutes: set, timesInFourWeeks, done }) =>
        `- ${nameOf(template, 'en')}: in ${share(households)} of households, set to ${minutes(set)}, planned in 4 weeks ${times(timesInFourWeeks)}, done ${share(done)}`,
    ),
    `- any other: ${tooFew}`,
    '',
    'Per area of the catalogue:',
    ...figures.areas.map(
      ({ area, minutesPerWeek, done }) =>
        `- ${m[`area.${area}`]({}, { locale: 'en' })}: planned per week ${minutes(minutesPerWeek)}, done ${share(done)}`,
    ),
    `- any other: ${tooFew}`,
  ];
}
