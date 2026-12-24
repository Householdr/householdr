import type { availabilityPatterns } from '@householdr/db';
import { datedPattern, type DatedPattern, type HomePattern } from '@householdr/domain';

type Row = typeof availabilityPatterns.$inferSelect;

/** The columns of a member's pattern that say when they are here. */
export function patternColumns(
  pattern: HomePattern,
): Pick<Row, 'kind' | 'days' | 'start' | 'toDay' | 'fromTime' | 'toTime'> {
  const { kind, from, to } = pattern;
  return {
    kind,
    days: kind === 'days' ? [...pattern.days] : kind === 'week' ? [pattern.fromDay] : [],
    start: kind === 'fortnight' ? pattern.start.toString() : null,
    toDay: kind === 'days' ? null : pattern.toDay,
    fromTime: from.toString(),
    toTime: to.toString(),
  };
}

/** The pattern a row of `availability_patterns` holds, as the domain reads it. */
export function patternOf(row: Row): HomePattern {
  const { kind, days, start, toDay } = row;
  const from = Temporal.PlainTime.from(row.fromTime);
  const to = Temporal.PlainTime.from(row.toTime);
  if (kind === 'days') return { kind, days, from, to };
  const [fromDay] = days;
  if (kind === 'week' && fromDay && toDay) return { kind, fromDay, from, toDay, to };
  if (kind === 'fortnight' && start && toDay) {
    return { kind, start: Temporal.PlainDate.from(start), from, toDay, to };
  }
  throw new Error(`Availability pattern ${row.id} has no shape.`);
}

/**
 * A row's pattern on the days it counts on, to read around `day`. One set long ago counts from a
 * few weeks before it, so that its rule isn't expanded over the years in between.
 */
export function storedPattern(row: Row, day: Temporal.PlainDate): DatedPattern {
  const set = Temporal.PlainDate.from(row.firstDay);
  const recent = day.subtract({ weeks: 4 });
  return datedPattern(
    patternOf(row),
    Temporal.PlainDate.compare(set, recent) > 0 ? set : recent,
    row.lastDay === null ? undefined : Temporal.PlainDate.from(row.lastDay),
  );
}
