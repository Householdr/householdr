import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { planWeek, type HouseholdCalendar } from '../schedules/week';
import { nextTime } from './next-time';

// Invariants of a chore counted from when it was last done, marked done and taken back in any order
// (ADR-0004 §8, clarifications; TEST-1).

const calendar: HouseholdCalendar = { timeZone: 'Europe/Brussels', weekStartDay: 1 };
const monday = Temporal.PlainDate.from('2026-10-12');
const weeks = [monday, monday.add({ weeks: 1 }), monday.add({ weeks: 2 })].map((day) =>
  planWeek(day, calendar),
);
const compare = (a: string, b: string) => (a < b ? -1 : 1);

/** A chore's occurrences in the plans of three weeks, by their dates: open, or the day they were done. */
class Chore {
  readonly #every: number;
  readonly #start: Temporal.PlainDate;
  readonly held = new Map<string, Temporal.PlainDate | 'open'>();

  constructor(every: number, start: Temporal.PlainDate) {
    this.#every = every;
    this.#start = start;
    this.held.set(start.toString(), 'open');
  }

  dates(status: 'open' | 'done') {
    return [...this.held]
      .filter(([, done]) => (done === 'open') === (status === 'open'))
      .map(([date]) => date)
      .toSorted(compare);
  }

  get lastDone() {
    return [...this.held.values()]
      .filter((done) => done !== 'open')
      .toSorted((a, b) => Temporal.PlainDate.compare(a, b))
      .at(-1);
  }

  /** The open ones that weren't due yet when it was last done. */
  get next() {
    const { lastDone } = this;
    return this.dates('open').filter((date) => !lastDone || date > lastDone.toString());
  }

  tick(date: string, on: Temporal.PlainDate) {
    this.held.set(date, on);
    this.#follow();
  }

  takeBack(date: string) {
    this.held.set(date, 'open');
    this.#follow(date);
  }

  #follow(takenBack?: string) {
    const { lastDone } = this;
    const { date, enters, leaves } = nextTime({
      recurrence: {
        kind: 'sinceLastDone',
        every: { count: this.#every, unit: 'days' },
        start: this.#start,
        ...(lastDone && { lastDone }),
        closed: new Set(this.dates('done')),
      },
      away: [],
      open: this.dates('open').map((id) => ({ id, date: Temporal.PlainDate.from(id) })),
      plans: weeks.map((week) => ({ week, holds: new Set(this.held.keys()) })),
      ...(takenBack && { takenBack }),
    });
    for (const id of leaves) this.held.delete(id);
    if (enters.length > 0) this.held.set(date.toString(), 'open');
  }
}

/** Ticks one of what is open, or takes back one of what is done, some days after the last time. */
const step = fc.record({
  back: fc.boolean(),
  which: fc.nat(),
  later: fc.constantFrom(0, 0, 0, 1, 2),
});
const pick = (dates: readonly string[], which: number) => dates[which % dates.length];

describe('nextTime, whatever is marked done and taken back', () => {
  const chores = fc.record({
    every: fc.integer({ min: 1, max: 9 }),
    steps: fc.array(step, { maxLength: 8 }),
    order: fc.array(fc.nat(), { minLength: 8, maxLength: 8 }),
  });
  const after = ({ every, steps }: { every: number; steps: Step[] }, start = monday) => {
    const chore = new Chore(every, start);
    let today = monday;
    for (const { back, which, later } of steps) {
      today = today.add({ days: later });
      const date = pick(chore.dates(back ? 'done' : 'open'), which);
      if (date === undefined) continue;
      if (back) chore.takeBack(date);
      else chore.tick(date, today);
      expect(chore.next.length).toBeLessThanOrEqual(1);
    }
    return chore;
  };
  type Step = { back: boolean; which: number; later: number };

  it('never has more than one next time', async () => {
    await fc.assert(
      fc.property(chores, fc.integer({ min: 0, max: 6 }), (input, days) => {
        after(input, monday.add({ days }));
      }),
    );
  });

  it('is the same in whatever order two of those done are taken back', async () => {
    await fc.assert(
      fc.property(chores, ({ order: [one = 0, other = 0], ...input }) => {
        const steps = input.steps.map((step) => ({ ...step, back: false }));
        const [first, second] = [after({ ...input, steps }), after({ ...input, steps })];
        const done = first.dates('done');
        const a = pick(done, one);
        const b = pick(
          done.filter((date) => date !== a),
          other,
        );
        fc.pre(a !== undefined && b !== undefined);
        if (a === undefined || b === undefined) return;
        first.takeBack(a);
        first.takeBack(b);
        second.takeBack(b);
        second.takeBack(a);
        expect(second.next).toEqual(first.next);
      }),
      { numRuns: 1000 },
    );
  });

  it('is as before once all of it is taken back, in any order', async () => {
    await fc.assert(
      fc.property(chores, ({ order, ...input }) => {
        const chore = after(input);
        for (const which of order) {
          const date = pick(chore.dates('done'), which);
          if (date !== undefined) chore.takeBack(date);
        }
        expect(chore.dates('open')).toEqual([monday.toString()]);
      }),
      { numRuns: 1000 },
    );
  });
});
