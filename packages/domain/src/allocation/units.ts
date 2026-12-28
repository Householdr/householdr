import type { Window } from '../schedules/occurrence';

/** An occurrence as the allocator sees it: which task, and when. */
export interface PlannedOccurrence {
  id: string;
  task: string;
  date: Temporal.PlainDate;
  /** When it can be done. */
  window: Window;
  /**
   * The part of its window that decides who can get it, for a task that comes more than once in its
   * week (`ownDays`); its whole window without it.
   */
  days?: Window;
}

/** An occurrence links are worked out over, which may be of an earlier week. */
export interface PairedOccurrence extends PlannedOccurrence {
  /**
   * The starts of the first and the last plan week it was in, for one that may have been in others:
   * it rolled over, or floated to a later week than its date's.
   */
  planned?: { first: Temporal.PlainDate; last: Temporal.PlainDate };
}

/**
 * The occurrences that go to the same member because of same-person links (ADR-0001 §7,
 * clarification): each occurrence of a task with a link, then the linked task's next occurrence on
 * or after its date. `links` maps a task to the task linked to it, as "put the bin out" to "bring it
 * in". To carry links over from last week, pass the occurrences of both weeks. One that floated to a
 * later week isn't paired with one whose last plan week was over by then.
 */
export function linkedPairs(
  occurrences: readonly PairedOccurrence[],
  links: ReadonlyMap<string, string>,
): [PlannedOccurrence, PlannedOccurrence][] {
  const sorted = occurrences.toSorted(byTime);
  const pairs: [PlannedOccurrence, PlannedOccurrence][] = [];
  for (const first of sorted) {
    const linked = links.get(first.task);
    if (linked === undefined || linked === first.task) continue;
    const next = sorted.find(
      (o) =>
        o.task === linked &&
        Temporal.PlainDate.compare(o.date, first.date) >= 0 &&
        !overBefore(o, first),
    );
    if (next) pairs.push([first, next]);
  }
  return pairs;
}

/**
 * The week's allocation units (ADR-0001 §7): occurrences paired by links, directly or through others,
 * form one unit. Each unit and the list are in time order. When there are more occurrences than the
 * ones to allocate, those of earlier weeks or the rest of a published plan, pass them all as `among`:
 * they decide what pairs with what, and a pair counts when both its parts are in `occurrences`.
 */
export function allocationUnits(
  occurrences: readonly PlannedOccurrence[],
  links: ReadonlyMap<string, string>,
  among: readonly PairedOccurrence[] = occurrences,
): PlannedOccurrence[][] {
  const root = new Map(occurrences.map((o) => [o.id, o.id]));
  const find = (id: string): string => {
    const parent = root.get(id) ?? id;
    return parent === id ? id : find(parent);
  };
  for (const [first, second] of linkedPairs(among, links)) {
    if (!root.has(first.id) || !root.has(second.id)) continue;
    const [a, b] = [find(first.id), find(second.id)];
    if (a !== b) root.set(b, a);
  }
  const units = new Map<string, PlannedOccurrence[]>();
  for (const occurrence of occurrences.toSorted(byTime)) {
    const key = find(occurrence.id);
    const unit = units.get(key);
    if (unit) unit.push(occurrence);
    else units.set(key, [occurrence]);
  }
  return [...units.values()];
}

/** Whether the last plan week of `o` was before the first one of `other`. */
function overBefore(o: PairedOccurrence, other: PairedOccurrence) {
  if (!o.planned || !other.planned) return false;
  return Temporal.PlainDate.compare(o.planned.last, other.planned.first) < 0;
}

// By date, then window start, then id, so the same occurrences always come out in the same order.
export function byTime(a: PlannedOccurrence, b: PlannedOccurrence) {
  return (
    Temporal.PlainDate.compare(a.date, b.date) ||
    Temporal.ZonedDateTime.compare(a.window.start, b.window.start) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}
