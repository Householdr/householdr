import type { AreaName, TaskName } from '@householdr/application';
import {
  catalogueAreas,
  templateKeys,
  type CatalogueArea,
  type TemplateKey,
} from '@householdr/domain';
import { m } from '#lib/paraglide/messages.js';
import { getLocale, type Locale } from '#lib/paraglide/runtime.js';

/** The language to say it in: the reader’s, unless given. */
interface Options {
  locale?: Locale;
}

type Words = (inputs?: Record<string, never>, options?: Options) => string;

// One message for each template and area, so a missing one is a type error (ADR-0016 §6).
const names = {
  'cook-dinner': m['template.cook-dinner.name'],
  'set-table': m['template.set-table.name'],
  'load-dishwasher': m['template.load-dishwasher.name'],
  'empty-dishwasher': m['template.empty-dishwasher.name'],
  'wash-up': m['template.wash-up.name'],
  'wipe-kitchen': m['template.wipe-kitchen.name'],
  'clean-fridge': m['template.clean-fridge.name'],
  'clean-oven': m['template.clean-oven.name'],
  'clean-toilets': m['template.clean-toilets.name'],
  'clean-bathroom': m['template.clean-bathroom.name'],
  'change-towels': m['template.change-towels.name'],
  'tidy-living-room': m['template.tidy-living-room.name'],
  vacuum: m['template.vacuum.name'],
  mop: m['template.mop.name'],
  dust: m['template.dust.name'],
  'water-plants': m['template.water-plants.name'],
  'clean-windows': m['template.clean-windows.name'],
  'change-bedding': m['template.change-bedding.name'],
  'tidy-toys': m['template.tidy-toys.name'],
  'wash-laundry': m['template.wash-laundry.name'],
  'fold-laundry': m['template.fold-laundry.name'],
  ironing: m['template.ironing.name'],
  'take-out-rubbish': m['template.take-out-rubbish.name'],
  'bin-general': m['template.bin-general.name'],
  'bin-recycling': m['template.bin-recycling.name'],
  'bin-paper': m['template.bin-paper.name'],
  'bin-organic': m['template.bin-organic.name'],
  'mow-lawn': m['template.mow-lawn.name'],
  'weed-garden': m['template.weed-garden.name'],
  'trim-hedges': m['template.trim-hedges.name'],
  'sweep-outside': m['template.sweep-outside.name'],
  'wash-car': m['template.wash-car.name'],
  'feed-pets': m['template.feed-pets.name'],
  'walk-dog': m['template.walk-dog.name'],
  'clean-litter': m['template.clean-litter.name'],
  groceries: m['template.groceries.name'],
  'plan-meals': m['template.plan-meals.name'],
  'bills-and-post': m['template.bills-and-post.name'],
} satisfies Record<TemplateKey, Words>;

const descriptions = {
  'cook-dinner': m['template.cook-dinner.description'],
  'set-table': m['template.set-table.description'],
  'load-dishwasher': m['template.load-dishwasher.description'],
  'empty-dishwasher': m['template.empty-dishwasher.description'],
  'wash-up': m['template.wash-up.description'],
  'wipe-kitchen': m['template.wipe-kitchen.description'],
  'clean-fridge': m['template.clean-fridge.description'],
  'clean-oven': m['template.clean-oven.description'],
  'clean-toilets': m['template.clean-toilets.description'],
  'clean-bathroom': m['template.clean-bathroom.description'],
  'change-towels': m['template.change-towels.description'],
  'tidy-living-room': m['template.tidy-living-room.description'],
  vacuum: m['template.vacuum.description'],
  mop: m['template.mop.description'],
  dust: m['template.dust.description'],
  'water-plants': m['template.water-plants.description'],
  'clean-windows': m['template.clean-windows.description'],
  'change-bedding': m['template.change-bedding.description'],
  'tidy-toys': m['template.tidy-toys.description'],
  'wash-laundry': m['template.wash-laundry.description'],
  'fold-laundry': m['template.fold-laundry.description'],
  ironing: m['template.ironing.description'],
  'take-out-rubbish': m['template.take-out-rubbish.description'],
  'bin-general': m['template.bin-general.description'],
  'bin-recycling': m['template.bin-recycling.description'],
  'bin-paper': m['template.bin-paper.description'],
  'bin-organic': m['template.bin-organic.description'],
  'mow-lawn': m['template.mow-lawn.description'],
  'weed-garden': m['template.weed-garden.description'],
  'trim-hedges': m['template.trim-hedges.description'],
  'sweep-outside': m['template.sweep-outside.description'],
  'wash-car': m['template.wash-car.description'],
  'feed-pets': m['template.feed-pets.description'],
  'walk-dog': m['template.walk-dog.description'],
  'clean-litter': m['template.clean-litter.description'],
  groceries: m['template.groceries.description'],
  'plan-meals': m['template.plan-meals.description'],
  'bills-and-post': m['template.bills-and-post.description'],
} satisfies Record<TemplateKey, Words>;

const areaNames = {
  kitchen: m['area.kitchen'],
  bathroom: m['area.bathroom'],
  'living-spaces': m['area.living-spaces'],
  bedrooms: m['area.bedrooms'],
  laundry: m['area.laundry'],
  waste: m['area.waste'],
  outdoor: m['area.outdoor'],
  pets: m['area.pets'],
  admin: m['area.admin'],
} satisfies Record<CatalogueArea, Words>;

/** A template’s name, which its copies show until renamed (ADR-0007 §6, ADR-0016 §6). */
export function templateName(key: TemplateKey, options?: Options): string {
  return names[key]({}, options);
}

/** What a template’s chore involves, as the catalogue says when choosing it (ADR-0007 §2). */
export function templateDescription(key: TemplateKey, options?: Options): string {
  return descriptions[key]({}, options);
}

/** A catalogue area’s name, which a household’s area shows until renamed (ADR-0007 §6). */
export function catalogueAreaName(area: CatalogueArea, options?: Options): string {
  return areaNames[area]({}, options);
}

/** The catalogue’s area names in `locale`. */
const areaNamesIn = (locale: Locale) =>
  Object.fromEntries(
    catalogueAreas.map((area) => [area, catalogueAreaName(area, { locale })]),
  ) as Record<CatalogueArea, string>;

/**
 * The catalogue’s area names in every maintained language, for the use cases that compare a
 * household’s area names with them: the household’s language picks, which the page doesn’t know
 * (ADR-0007 §6, clarification). A language added is a type error here until it is named.
 */
export function catalogueAreaNames(): Record<Locale, Record<CatalogueArea, string>> {
  return { en: areaNamesIn('en'), nl: areaNamesIn('nl'), fr: areaNamesIn('fr') };
}

/**
 * The catalogue’s task names in every maintained language, for the use cases that compare names in a
 * list with those of a household’s copies (ADR-0051 §3).
 */
export function templateNames(): Record<Locale, Record<string, string>> {
  const namesIn = (locale: Locale) =>
    Object.fromEntries(templateKeys.map((key) => [key, templateName(key, { locale })]));
  return { en: namesIn('en'), nl: namesIn('nl'), fr: namesIn('fr') };
}

/** A task’s name as the reader reads it: its own, or its template’s in their language. */
export function nameOf(name: TaskName, options?: Options): string {
  return name.name ?? templateName(name.template, options);
}

/**
 * The name typed in `form`, unless it is the one the form showed, sent back as `shown-name`: saved
 * unchanged, a template's copy keeps following its template (ADR-0016 §6). A form that shows none
 * sends any name it has, so an emptied one is refused.
 */
export function changedName(form: FormData, name: string): string | undefined {
  const shown = form.get('shown-name');
  return typeof shown === 'string' && shown !== '' && name.trim() === shown ? undefined : name;
}

/** An area’s name as the reader reads it: its own, or its catalogue area’s in their language. */
export function areaNameText(name: AreaName): string {
  return name.name ?? catalogueAreaName(name.area);
}

/**
 * The list sorted by the names the reader reads, in their language’s order, then by id, so the
 * order never depends on the words it was translated from.
 */
export function byName<T extends { name: string; id?: string }>(
  list: readonly T[],
  { locale = getLocale() }: Options = {},
): T[] {
  return list.toSorted(
    (a, b) => a.name.localeCompare(b.name, locale) || (a.id ?? '').localeCompare(b.id ?? ''),
  );
}

/** The tasks' names as the reader reads them, in the order of `byName`. */
export function namesOf(tasks: readonly TaskName[], options?: Options): string[] {
  const named = tasks.map((task) => ({ name: nameOf(task, options) }));
  return byName(named, options).map(({ name }) => name);
}
