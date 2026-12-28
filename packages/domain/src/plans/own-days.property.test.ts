import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { allocate, type AllocationMember } from '../allocation/allocate';
import { isAvailableDuring } from '../availability/availability';
import type { HouseholdCalendar } from '../schedules/week';
import { weekOccurrences, type PlanTask } from './week-occurrences';

// Invariants of tasks that come several times a week (ADR-0038), from their schedules to who gets
// them (TEST-1), in weeks the clocks change in too (TEST-2).

const calendar: HouseholdCalendar = { timeZone: 'Europe/Brussels', weekStartDay: 1 };
const weekdays = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;

const task = (id: string, days: readonly string[]): PlanTask => ({
  id,
  duration: 30,
  onMiss: 'lapse',
  recurrence: {
    kind: 'schedule',
    schedule: {
      rules: [
        {
          rrule: `FREQ=WEEKLY;BYDAY=${days.join(',')}`,
          start: Temporal.PlainDate.from('2026-01-01'),
        },
      ],
      extraDates: [],
      exceptionDates: [],
    },
    timing: { kind: 'flexible' },
  },
});

const household = fc.record({
  week: fc
    .constantFrom('2026-10-12', '2026-10-19', '2026-03-23')
    .map((iso) => Temporal.PlainDate.from(iso)),
  tasks: fc
    .array(fc.subarray([...weekdays], { minLength: 1 }), { minLength: 1, maxLength: 3 })
    .map((list) => list.map((days, i) => task(`task-${String(i)}`, days))),
  /** Each member's days away in the week, by their place in it. */
  away: fc.array(fc.uniqueArray(fc.integer({ min: 0, max: 6 })), { minLength: 1, maxLength: 3 }),
  linked: fc.boolean(),
});

const planned = ({ week, tasks }: { week: Temporal.PlainDate; tasks: PlanTask[] }, own: boolean) =>
  weekOccurrences({
    week,
    calendar,
    tasks,
    open: [],
    placedEarlier: new Set(),
    away: [],
    ownDays: own,
  }).occurrences;

describe('tasks that come several times a week (ADR-0038)', () => {
  it('share out the week from their first date, each day to one time', async () => {
    await fc.assert(
      fc.property(household, (h) => {
        const list = planned(h, true);
        for (const { id } of h.tasks) {
          const mine = list.filter((o) => o.task === id);
          // One that comes once stays exactly as it is.
          if (mine.length === 1) {
            expect(mine).toEqual(planned(h, false).filter((o) => o.task === id));
            continue;
          }
          mine.forEach((o, i) => {
            const end = mine[i + 1]?.date ?? h.week.add({ weeks: 1 });
            expect(o.days?.start.toPlainDate().equals(o.date)).toBe(true);
            expect(o.days?.end.toPlainDate().equals(end)).toBe(true);
          });
        }
      }),
    );
  });

  it('are never given to someone away for all of their days, and only then left', async () => {
    await fc.assert(
      fc.property(household, (h) => {
        const members = h.away.map((days, i): AllocationMember => ({
          id: `member-${String(i)}`,
          fairFraction: 1 / h.away.length,
          availability: {
            absences: days.map((day) => {
              const date = h.week.add({ days: day });
              return { from: date, to: date };
            }),
            unavailable: [],
          },
          balance: 0,
          load: 0,
          lastWeek: new Set(),
          hadTwice: new Set(),
        }));
        const [, second] = h.tasks;
        const link = h.linked && second ? { linkedTo: second.id } : {};
        const list = planned(h, true).map((o) => ({ ...o, window: o.days ?? o.window }));
        const { assignments, unassigned } = allocate({
          week: h.week,
          calendar,
          rebalanceRate: 0,
          members,
          tasks: h.tasks.map(({ id, duration }, i) => ({
            id,
            duration,
            burden: new Map(members.map((m) => [m.id, 1])),
            constraints: new Map(),
            ...(i === 0 && link),
          })),
          occurrences: list,
          preAssigned: new Map(),
          carried: new Map(),
        });
        const windowOf = new Map(list.map((o) => [o.id, o.window]));
        const canDo = (member: AllocationMember | undefined, id: string) => {
          const window = windowOf.get(id);
          return !!member && !!window && isAvailableDuring(member.availability, window, calendar);
        };
        expect(assignments.length + unassigned.length).toBe(list.length);
        for (const { occurrence, member } of assignments) {
          expect(
            canDo(
              members.find((m) => m.id === member),
              occurrence,
            ),
          ).toBe(true);
        }
        // Linked ones need one person for all of them, so those can be left with someone at home.
        if ('linkedTo' in link) return;
        for (const { occurrence } of unassigned) {
          expect(members.some((member) => canDo(member, occurrence))).toBe(false);
        }
      }),
    );
  });
});
