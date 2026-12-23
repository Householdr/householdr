import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  allocationUnits,
  linkedPairs,
  type PairedOccurrence,
  type PlannedOccurrence,
} from './units';

// Invariants of same-person units over generated occurrences and links (TEST-1).

const tasks = ['a', 'b', 'c', 'd'] as const;
const start = Temporal.ZonedDateTime.from('2026-10-12T00:00[Europe/Brussels]');
const occurrences: fc.Arbitrary<PlannedOccurrence[]> = fc
  .array(fc.tuple(fc.constantFrom(...tasks), fc.integer({ min: 0, max: 20 * 24 - 1 })), {
    maxLength: 25,
  })
  .map((items) =>
    items.map(([task, hour], i) => {
      const begin = start.add({ hours: hour });
      return {
        id: `o${String(i)}`,
        task,
        date: begin.toPlainDate(),
        window: { start: begin, end: begin.add({ hours: 2 }) },
      };
    }),
  );
const links = fc
  .array(fc.tuple(fc.constantFrom(...tasks), fc.constantFrom(...tasks)), { maxLength: 4 })
  .map((pairs) => new Map<string, string>(pairs));
const unitIds = (list: readonly PlannedOccurrence[], l: ReadonlyMap<string, string>) =>
  allocationUnits(list, l).map((unit) => unit.map((o) => o.id));

describe('unit invariants (ADR-0001 §7)', () => {
  it('puts every occurrence in exactly one unit', async () => {
    await fc.assert(
      fc.property(occurrences, links, (list, l) => {
        const all = unitIds(list, l).flat();
        expect(all.toSorted()).toEqual(list.map((o) => o.id).sort());
      }),
    );
  });

  it('keeps each linked pair together', async () => {
    await fc.assert(
      fc.property(occurrences, links, (list, l) => {
        const unitOf = new Map(unitIds(list, l).flatMap((ids, n) => ids.map((id) => [id, n])));
        for (const [first, second] of linkedPairs(list, l)) {
          expect(unitOf.get(first.id)).toBe(unitOf.get(second.id));
        }
      }),
    );
  });

  it('pairs with the earliest occurrence of the linked task on or after the date, unless over before the first was planned', async () => {
    const weeks = fc.array(fc.option(fc.tuple(fc.nat({ max: 3 }), fc.nat({ max: 3 }))), {
      minLength: 25,
      maxLength: 25,
    });
    const day = (week: number) => start.toPlainDate().add({ weeks: week });
    await fc.assert(
      fc.property(occurrences, weeks, links, (all, planned, l) => {
        const list = all.map((o, i): PairedOccurrence => {
          const of = planned[i];
          return of ? { ...o, planned: { first: day(of[0]), last: day(of[0] + of[1]) } } : o;
        });
        const byId = new Map(list.map((o) => [o.id, o]));
        const mayPair = (one: PlannedOccurrence, o: PairedOccurrence) => {
          const first = byId.get(one.id)?.planned?.first;
          const over = first && o.planned && Temporal.PlainDate.compare(o.planned.last, first) < 0;
          return (
            o.task === l.get(one.task) && Temporal.PlainDate.compare(o.date, one.date) >= 0 && !over
          );
        };
        const pairs = new Map(linkedPairs(list, l).map(([a, b]) => [a.id, b]));
        for (const one of list) {
          const dates = list
            .filter((o) => o.task !== one.task && mayPair(one, o))
            .map((o) => o.date.toString())
            .toSorted();
          const next = pairs.get(one.id);
          expect(next?.date.toString()).toBe(dates[0]);
          if (next) expect(mayPair(one, next)).toBe(true);
        }
      }),
    );
  });

  it('joins some of the occurrences only by the pairs of them all, both parts being among the some', async () => {
    const some = occurrences.chain((all) => fc.tuple(fc.constant(all), fc.subarray(all)));
    await fc.assert(
      fc.property(some, links, ([all, list], l) => {
        const units = allocationUnits(list, l, all).map((unit) => unit.map((o) => o.id));
        expect(units.flat().toSorted()).toEqual(list.map((o) => o.id).toSorted());
        const pairs = linkedPairs(all, l).map(([a, b]) => [a.id, b.id] as const);
        for (const unit of units) {
          // Everything in the unit is reached from its first occurrence over those pairs alone.
          const reached = new Set(unit.slice(0, 1));
          for (let step = 0; step < unit.length; step++) {
            for (const [a, b] of pairs) {
              if (unit.includes(a) && unit.includes(b) && (reached.has(a) || reached.has(b))) {
                reached.add(a).add(b);
              }
            }
          }
          expect(reached.size).toBe(unit.length);
        }
        const unitOf = new Map(units.flatMap((ids, n) => ids.map((id) => [id, n])));
        for (const [a, b] of pairs) {
          if (unitOf.has(a) && unitOf.has(b)) expect(unitOf.get(a)).toBe(unitOf.get(b));
        }
      }),
    );
  });

  it('does not depend on the order of the input', async () => {
    await fc.assert(
      fc.property(
        occurrences.chain((list) =>
          fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length })),
        ),
        links,
        ([list, shuffled], l) => {
          expect(unitIds(shuffled, l)).toEqual(unitIds(list, l));
        },
      ),
    );
  });
});
