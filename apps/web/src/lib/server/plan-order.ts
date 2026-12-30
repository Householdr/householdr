import { byWhen, type PlannedFor, type TaskName } from '@householdr/application';
import { byPlace, type DayPlace } from '@householdr/domain';
import { getLocale } from '#lib/paraglide/runtime.js';
import { nameOf } from '#lib/template-names.js';

type Ordered = PlannedFor & { occurrence: string; task: TaskName };

/**
 * Tasks in the order the plan shows them: by when, as `viewPlan` has them, then by name in the
 * reader's language (ADR-0016 §6).
 */
export const inOrder = <T extends Ordered>(items: readonly T[]): T[] => {
  const locale = getLocale();
  return items.toSorted(
    (a, b) =>
      byWhen(a, b) ||
      nameOf(a.task).localeCompare(nameOf(b.task), locale) ||
      a.occurrence.localeCompare(b.occurrence),
  );
};

/** The reader's own tasks of the week that goes on, by where each stands on a day (ADR-0049 §3). */
export const inDayOrder = <T extends Ordered>(
  items: readonly T[],
  placeOf: (item: T) => DayPlace,
) => inOrder(items).sort((a, b) => byPlace(placeOf(a), placeOf(b)));
