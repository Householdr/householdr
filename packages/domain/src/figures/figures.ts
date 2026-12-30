import type { TemplateKey } from '../templates/catalogue';
import type { CatalogueArea } from '../templates/lists';

/** How many households a figure needs behind it (ADR-0052 §4). */
const fewestHouseholds = 10;

/** One planned occurrence that counts, with the minutes its task is set to (ADR-0052 §3). */
export interface PlannedWork {
  /** The ready-made task and the catalogue's area it is, if they are; never a household's own. */
  template: TemplateKey | null;
  area: CatalogueArea | null;
  minutes: number;
  /** Whether it was done in the week it was planned for. */
  done: boolean;
  /** Whether it was swapped, or a head gave it to someone. */
  byHand: boolean;
}

/** What a report counts of one household, kept in memory only (ADR-0052 §4). */
export interface HouseholdFigures {
  country: string;
  /** Whether two or more adults completed something in the month. */
  active: boolean;
  /**
   * Whether an adult completed something in the 8th week after the first plan week; null if that week
   * didn't end in the month.
   */
  stayed: boolean | null;
  /** How many of its plan weeks count. */
  weeks: number;
  planned: PlannedWork[];
  /** The ready-made tasks it has, with their minutes. */
  tasks: { template: TemplateKey; minutes: number }[];
}

/** A share in whole percent, to 5, or beyond an end of the scale. */
export type RoundedShare = number | 'under 10' | 'over 90';

/** A figure, or null for one about too few households, whether there are none or nine. */
type Shown<T> = T | null;

/** The figures over all households, each over enough of them and rounded (ADR-0052 §3, §4). */
export interface Figures {
  active: Shown<number>;
  stayed: Shown<RoundedShare>;
  done: Shown<RoundedShare>;
  byHand: Shown<RoundedShare>;
  /** Each country with enough households by its code, then the others together, as null. */
  countries: {
    country: string | null;
    active: Shown<number>;
    done: Shown<RoundedShare>;
    minutesPerWeek: Shown<number>;
  }[];
  /** The ready-made tasks that enough households have. */
  tasks: {
    template: TemplateKey;
    households: RoundedShare;
    minutes: number;
    timesInFourWeeks: Shown<number>;
    done: Shown<RoundedShare>;
  }[];
  /** The catalogue's areas for which enough households had something planned. */
  areas: { area: CatalogueArea; minutesPerWeek: number; done: RoundedShare }[];
}

/** The figures over `households`, in which each counts once (ADR-0052 §3, §4). */
export function figuresOver(households: readonly HouseholdFigures[]): Figures {
  const planning = households.filter(({ weeks }) => weeks > 0);
  return {
    active: activeIn(households),
    stayed: shareOf(
      households.flatMap(({ stayed }) => (stayed === null ? [] : [stayed])),
      (stayed) => stayed,
    ),
    done: middleShare(planning, ({ done }) => done),
    byHand: middleShare(planning, ({ byHand }) => byHand),
    countries: countriesOf(households).map(({ country, households: there }) => ({
      country,
      active: activeIn(there),
      done: middleShare(there, ({ done }) => done),
      minutesPerWeek: minutesPerWeek(there),
    })),
    tasks: taskFigures(planning),
    areas: areaFigures(planning),
  };
}

const isEnough = (households: readonly unknown[]) => households.length >= fewestHouseholds;

/** To the nearest multiple of 5. */
const toFive = (value: number) => Math.round(value / 5) * 5;

/** `fraction` as a share; one near an end says only that, so never "nobody" or "everybody" (§4). */
function rounded(fraction: number): RoundedShare {
  if (fraction < 0.1) return 'under 10';
  if (fraction > 0.9) return 'over 90';
  return toFive(fraction * 100);
}

/** The middle one of `values`, of which there is at least one. */
function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const above = Math.floor(sorted.length / 2);
  const below = sorted.length % 2 === 0 ? above - 1 : above;
  return ((sorted[below] ?? 0) + (sorted[above] ?? 0)) / 2;
}

/** The middle one of the households' own `values`, if there are enough of them. */
const middle = (values: readonly number[]): Shown<number> =>
  isEnough(values) ? median(values) : null;

/** The share of `households` that `holds` holds for, if there are enough of them. */
function shareOf<T>(households: readonly T[], holds: (one: T) => boolean): Shown<RoundedShare> {
  if (!isEnough(households)) return null;
  return rounded(households.filter(holds).length / households.length);
}

/** How many of `households` are active, down to a multiple of 5. */
function activeIn(households: readonly HouseholdFigures[]): Shown<number> {
  const active = households.filter((household) => household.active);
  return isEnough(active) ? Math.floor(active.length / 5) * 5 : null;
}

/** The middle one of the households' shares of what they planned that `holds` holds for. */
function middleShare(
  households: readonly Pick<HouseholdFigures, 'planned'>[],
  holds: (work: PlannedWork) => boolean,
): Shown<RoundedShare> {
  const shares = middle(
    households.flatMap(({ planned }) =>
      planned.length > 0 ? [planned.filter(holds).length / planned.length] : [],
    ),
  );
  return shares === null ? null : rounded(shares);
}

/** The middle one of the minutes the households planned in a week, to 5. */
function minutesPerWeek(
  households: readonly Pick<HouseholdFigures, 'planned' | 'weeks'>[],
): Shown<number> {
  const minutes = middle(
    households.flatMap(({ planned, weeks }) =>
      planned.length > 0 ? [planned.reduce((sum, work) => sum + work.minutes, 0) / weeks] : [],
    ),
  );
  return minutes === null ? null : toFive(minutes);
}

/**
 * The households by country: one with too few isn't named, not even as having too few, but is among
 * the others, which come last and are always there (ADR-0052 §4).
 */
function countriesOf(households: readonly HouseholdFigures[]) {
  const byCountry = Map.groupBy(households, ({ country }) => country);
  const named = [...byCountry]
    .filter(([, there]) => isEnough(there))
    .toSorted(([a], [b]) => (a < b ? -1 : 1));
  const others = [...byCountry.values()].filter((there) => !isEnough(there)).flat();
  return [
    ...named.map(([country, there]) => ({ country, households: there })),
    { country: null, households: others },
  ];
}

/** The same households with only what they planned that `holds` holds for. */
const planningOnly = (
  households: readonly HouseholdFigures[],
  holds: (work: PlannedWork) => boolean,
) => households.map(({ weeks, planned }) => ({ weeks, planned: planned.filter(holds) }));

function taskFigures(households: readonly HouseholdFigures[]): Figures['tasks'] {
  const templates = new Set(
    households.flatMap(({ tasks }) => tasks.map(({ template }) => template)),
  );
  return [...templates].toSorted().flatMap((template) => {
    const having = households.filter(({ tasks }) =>
      tasks.some((task) => task.template === template),
    );
    const minutes = middle(
      having.map(({ tasks }) =>
        median(tasks.filter((task) => task.template === template).map((task) => task.minutes)),
      ),
    );
    const share = shareOf(households, (household) => having.includes(household));
    if (minutes === null || share === null) return [];
    const planning = planningOnly(having, (work) => work.template === template);
    const times = middle(
      planning.flatMap(({ planned, weeks }) =>
        planned.length > 0 ? [(planned.length / weeks) * 4] : [],
      ),
    );
    return {
      template,
      households: share,
      minutes: toFive(minutes),
      timesInFourWeeks: times === null ? null : Math.round(times),
      done: middleShare(planning, ({ done }) => done),
    };
  });
}

function areaFigures(households: readonly HouseholdFigures[]): Figures['areas'] {
  const areas = new Set(
    households.flatMap(({ planned }) => planned.flatMap(({ area }) => area ?? [])),
  );
  return [...areas].toSorted().flatMap((area) => {
    const planning = planningOnly(households, (work) => work.area === area);
    const minutes = minutesPerWeek(planning);
    const done = middleShare(planning, (work) => work.done);
    return minutes === null || done === null ? [] : { area, minutesPerWeek: minutes, done };
  });
}
