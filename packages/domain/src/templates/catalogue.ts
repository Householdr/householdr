import type { PlanTask } from '../plans/week-occurrences';
import { defaultTiming, type Frequency } from '../schedules/frequency';
import type { Timing } from '../schedules/occurrence';
import type { Interval } from '../schedules/since-last-done';

/** What setup asks about the home, which pre-selects templates (ADR-0007 §2 step 3). */
export const homeFeatures = ['garden', 'pets', 'car', 'children', 'dishwasher'] as const;
export type HomeFeature = (typeof homeFeatures)[number];

/** The areas of the catalogue, which become a household's areas as it adds templates (§6). */
export const catalogueAreas = [
  'kitchen',
  'bathroom',
  'living-spaces',
  'bedrooms',
  'laundry',
  'waste',
  'outdoor',
  'pets',
  'admin',
] as const;
export type CatalogueArea = (typeof catalogueAreas)[number];

/**
 * A template's default schedule: a simple frequency with its timing and on-miss policy, or an
 * interval since it was last done, which is always flexible and rolls over (ADR-0004 §3–§4, §8).
 */
export type TemplateSchedule =
  | { kind: 'frequency'; frequency: Frequency; timing: Timing; onMiss: PlanTask['onMiss'] }
  | { kind: 'since-last-done'; every: Interval };

/**
 * A task in the global catalogue (ADR-0007 §6): its seed duration in minutes, seed burden as a
 * factor around 1.0 (ADR-0003 §2) and seed minimum age in years; its default schedule; its area;
 * the answers about the home it needs to be pre-selected, none meaning every home; and whether it
 * usually follows an outside calendar, which brings it into setup's step 5. Its name and
 * description are messages (ADR-0016 §6).
 */
export interface TaskTemplate {
  duration: number;
  burden: number;
  minimumAge: number;
  schedule: TemplateSchedule;
  area: CatalogueArea;
  appliesTo: Partial<Record<HomeFeature, boolean>>;
  outsideCalendar: boolean;
}

/** Out the evening before, until the collection the morning of (ADR-0004 §4). */
const collection: Timing = {
  kind: 'fixed',
  from: { dayOffset: -1, time: Temporal.PlainTime.from('18:00') },
  to: { dayOffset: 0, time: Temporal.PlainTime.from('07:00') },
};

/** On a simple frequency, timed as any task on it starts (ADR-0004 §4). */
const onFrequency = (frequency: Frequency, onMiss: PlanTask['onMiss']): TemplateSchedule => ({
  kind: 'frequency',
  frequency,
  timing: defaultTiming(frequency),
  onMiss,
});

const every = (count: number, unit: Interval['unit']): TemplateSchedule => ({
  kind: 'since-last-done',
  every: { count, unit },
});

const bins = (frequency: Frequency): TemplateSchedule => ({
  kind: 'frequency',
  frequency,
  timing: collection,
  onMiss: 'lapse',
});

const everywhere = { appliesTo: {}, outsideCalendar: false } as const;

/**
 * The catalogue, by slug. A household's copy keeps its template's slug, and takes its name from it
 * until renamed (ADR-0016 §6), so **a slug is never removed or reused**: a template that is
 * dropped will be marked retired instead, once the first one is.
 *
 * A template without a natural date is counted from when it was last done (ADR-0004 §8), read as:
 * daily routines and weekly cleaning keep a frequency, and chores that come round when needed are
 * counted from when they were last done.
 */
export const templates = {
  'cook-dinner': {
    duration: 45,
    burden: 1.2,
    minimumAge: 12,
    schedule: onFrequency('daily', 'lapse'),
    area: 'kitchen',
    ...everywhere,
  },
  'set-table': {
    duration: 10,
    burden: 0.6,
    minimumAge: 5,
    schedule: onFrequency('daily', 'lapse'),
    area: 'kitchen',
    ...everywhere,
  },
  'load-dishwasher': {
    duration: 10,
    burden: 0.8,
    minimumAge: 8,
    schedule: onFrequency('daily', 'lapse'),
    area: 'kitchen',
    appliesTo: { dishwasher: true },
    outsideCalendar: false,
  },
  'empty-dishwasher': {
    duration: 10,
    burden: 0.7,
    minimumAge: 6,
    schedule: onFrequency('daily', 'lapse'),
    area: 'kitchen',
    appliesTo: { dishwasher: true },
    outsideCalendar: false,
  },
  'wash-up': {
    duration: 25,
    burden: 1.1,
    minimumAge: 10,
    schedule: onFrequency('daily', 'lapse'),
    area: 'kitchen',
    appliesTo: { dishwasher: false },
    outsideCalendar: false,
  },
  'wipe-kitchen': {
    duration: 10,
    burden: 0.8,
    minimumAge: 8,
    schedule: onFrequency('daily', 'lapse'),
    area: 'kitchen',
    ...everywhere,
  },
  'clean-fridge': {
    duration: 30,
    burden: 1.2,
    minimumAge: 12,
    schedule: every(1, 'months'),
    area: 'kitchen',
    ...everywhere,
  },
  'clean-oven': {
    duration: 45,
    burden: 1.5,
    minimumAge: 14,
    schedule: every(3, 'months'),
    area: 'kitchen',
    ...everywhere,
  },
  'clean-toilets': {
    duration: 15,
    burden: 1.4,
    minimumAge: 10,
    schedule: onFrequency('weekly', 'roll over'),
    area: 'bathroom',
    ...everywhere,
  },
  'clean-bathroom': {
    duration: 30,
    burden: 1.3,
    minimumAge: 10,
    schedule: onFrequency('weekly', 'roll over'),
    area: 'bathroom',
    ...everywhere,
  },
  'change-towels': {
    duration: 5,
    burden: 0.5,
    minimumAge: 6,
    schedule: onFrequency('weekly', 'lapse'),
    area: 'bathroom',
    ...everywhere,
  },
  'tidy-living-room': {
    duration: 10,
    burden: 0.7,
    minimumAge: 5,
    schedule: onFrequency('daily', 'lapse'),
    area: 'living-spaces',
    ...everywhere,
  },
  vacuum: {
    duration: 45,
    burden: 1.1,
    minimumAge: 10,
    schedule: onFrequency('weekly', 'roll over'),
    area: 'living-spaces',
    ...everywhere,
  },
  mop: {
    duration: 30,
    burden: 1.2,
    minimumAge: 12,
    schedule: onFrequency('weekly', 'roll over'),
    area: 'living-spaces',
    ...everywhere,
  },
  dust: {
    duration: 20,
    burden: 0.8,
    minimumAge: 8,
    schedule: every(2, 'weeks'),
    area: 'living-spaces',
    ...everywhere,
  },
  'water-plants': {
    duration: 10,
    burden: 0.5,
    minimumAge: 6,
    schedule: onFrequency('weekly', 'lapse'),
    area: 'living-spaces',
    ...everywhere,
  },
  'clean-windows': {
    duration: 60,
    burden: 1.3,
    minimumAge: 14,
    schedule: every(3, 'months'),
    area: 'living-spaces',
    ...everywhere,
  },
  'change-bedding': {
    duration: 20,
    burden: 1,
    minimumAge: 10,
    schedule: every(2, 'weeks'),
    area: 'bedrooms',
    ...everywhere,
  },
  'tidy-toys': {
    duration: 10,
    burden: 0.7,
    minimumAge: 4,
    schedule: onFrequency('daily', 'lapse'),
    area: 'bedrooms',
    appliesTo: { children: true },
    outsideCalendar: false,
  },
  'wash-laundry': {
    duration: 25,
    burden: 0.9,
    minimumAge: 12,
    schedule: every(3, 'days'),
    area: 'laundry',
    ...everywhere,
  },
  'fold-laundry': {
    duration: 20,
    burden: 1,
    minimumAge: 8,
    schedule: every(3, 'days'),
    area: 'laundry',
    ...everywhere,
  },
  ironing: {
    duration: 45,
    burden: 1.3,
    minimumAge: 14,
    schedule: every(1, 'weeks'),
    area: 'laundry',
    ...everywhere,
  },
  'take-out-rubbish': {
    duration: 5,
    burden: 0.8,
    minimumAge: 6,
    schedule: every(3, 'days'),
    area: 'waste',
    ...everywhere,
  },
  'bin-general': {
    duration: 5,
    burden: 0.7,
    minimumAge: 10,
    schedule: bins('weekly'),
    area: 'waste',
    appliesTo: {},
    outsideCalendar: true,
  },
  'bin-recycling': {
    duration: 5,
    burden: 0.7,
    minimumAge: 10,
    schedule: bins('biweekly'),
    area: 'waste',
    appliesTo: {},
    outsideCalendar: true,
  },
  'bin-paper': {
    duration: 5,
    burden: 0.6,
    minimumAge: 10,
    schedule: bins('monthly'),
    area: 'waste',
    appliesTo: {},
    outsideCalendar: true,
  },
  'bin-organic': {
    duration: 5,
    burden: 0.8,
    minimumAge: 10,
    schedule: bins('biweekly'),
    area: 'waste',
    appliesTo: {},
    outsideCalendar: true,
  },
  'mow-lawn': {
    duration: 45,
    burden: 1.2,
    minimumAge: 14,
    schedule: every(2, 'weeks'),
    area: 'outdoor',
    appliesTo: { garden: true },
    outsideCalendar: false,
  },
  'weed-garden': {
    duration: 45,
    burden: 1.3,
    minimumAge: 10,
    schedule: every(3, 'weeks'),
    area: 'outdoor',
    appliesTo: { garden: true },
    outsideCalendar: false,
  },
  'trim-hedges': {
    duration: 90,
    burden: 1.5,
    minimumAge: 16,
    schedule: every(3, 'months'),
    area: 'outdoor',
    appliesTo: { garden: true },
    outsideCalendar: false,
  },
  'sweep-outside': {
    duration: 20,
    burden: 0.8,
    minimumAge: 10,
    schedule: every(1, 'months'),
    area: 'outdoor',
    appliesTo: { garden: true },
    outsideCalendar: false,
  },
  'wash-car': {
    duration: 45,
    burden: 1,
    minimumAge: 14,
    schedule: every(1, 'months'),
    area: 'outdoor',
    appliesTo: { car: true },
    outsideCalendar: false,
  },
  'feed-pets': {
    duration: 5,
    burden: 0.4,
    minimumAge: 6,
    schedule: onFrequency('daily', 'lapse'),
    area: 'pets',
    appliesTo: { pets: true },
    outsideCalendar: false,
  },
  'walk-dog': {
    duration: 30,
    burden: 0.9,
    minimumAge: 10,
    schedule: onFrequency('daily', 'lapse'),
    area: 'pets',
    appliesTo: { pets: true },
    outsideCalendar: false,
  },
  'clean-litter': {
    duration: 15,
    burden: 1.4,
    minimumAge: 10,
    schedule: every(1, 'weeks'),
    area: 'pets',
    appliesTo: { pets: true },
    outsideCalendar: false,
  },
  groceries: {
    duration: 60,
    burden: 1,
    minimumAge: 14,
    schedule: onFrequency('weekly', 'roll over'),
    area: 'admin',
    ...everywhere,
  },
  'plan-meals': {
    duration: 20,
    burden: 0.9,
    minimumAge: 12,
    schedule: onFrequency('weekly', 'lapse'),
    area: 'admin',
    ...everywhere,
  },
  'bills-and-post': {
    duration: 30,
    burden: 1.2,
    minimumAge: 16,
    schedule: onFrequency('monthly', 'roll over'),
    area: 'admin',
    ...everywhere,
  },
} as const satisfies Record<string, TaskTemplate>;

export type TemplateKey = keyof typeof templates;

export const templateKeys = Object.keys(templates) as readonly TemplateKey[];

/** Whether `key` is the slug of a template, as stored on a household's copy. */
export function isTemplateKey(key: string): key is TemplateKey {
  return Object.hasOwn(templates, key);
}

/**
 * Whether `template` applies to a home that has `home` and none of the other features: every
 * answer it needs is the home's, and one that needs none applies to every home (ADR-0007 §6).
 */
export function appliesToHome({ appliesTo }: TaskTemplate, home: readonly HomeFeature[]): boolean {
  return homeFeatures.every(
    (feature) => appliesTo[feature] === undefined || appliesTo[feature] === home.includes(feature),
  );
}
