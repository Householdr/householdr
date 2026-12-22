import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  dueReminders,
  reminderPush,
  reminderPushTimes,
  type HouseholdReminders,
  type RemindedMember,
  type RemindedOccurrence,
  type ReminderKind,
} from './reminders';
import { pushTime, reminderTime } from './timing';

// Invariants of reminders over generated windows, quiet hours and zones (TEST-1, ADR-0014 §4,
// clarification), around both daylight-saving changes of 2026 (TEST-2).

const minutes = fc.integer({ min: 0, max: 24 * 60 - 1 });
const timeOf = (m: number) => Temporal.PlainTime.from({ hour: Math.floor(m / 60), minute: m % 60 });
// At least two hours a day are not quiet: a daylight-saving change can skip less than that.
const quiet = fc
  .tuple(minutes, minutes)
  .filter(([start, end]) => start !== end && (start - end + 24 * 60) % (24 * 60) >= 120)
  .map(([start, end]) => ({ start: timeOf(start), end: timeOf(end) }));
const start = fc.constantFrom('2026-03-28T00:00Z', '2026-07-01T00:00Z', '2026-10-24T00:00Z');
const owner = fc.constantFrom('ann', 'bob', 'nobody', null);

const generated = fc
  .record({
    base: start.map((text) => Temporal.Instant.from(text)),
    timeZone: fc.constantFrom('Europe/Brussels', 'Europe/Lisbon', 'UTC'),
    quietHours: fc.tuple(quiet, quiet),
    cannotFor: fc.option(fc.integer({ min: 1, max: 48 * 60 })),
    awayFrom: fc.option(fc.integer({ min: 0, max: 3 })),
    windows: fc.array(
      fc.record({
        // Close together often, so that reminders combine.
        opens: fc.oneof(minutes, fc.integer({ min: 600, max: 615 })),
        length: fc.integer({ min: 1, max: 48 * 60 }),
        isOpen: fc.boolean(),
        member: owner,
      }),
      { maxLength: 6 },
    ),
  })
  .map(({ base, timeZone, quietHours, cannotFor, awayFrom, windows }) => {
    const ann: RemindedMember = {
      id: 'ann',
      quiet: quietHours[0],
      cannotUntil: cannotFor === null ? null : base.add({ minutes: cannotFor }),
    };
    const bob: RemindedMember = { id: 'bob', quiet: quietHours[1], cannotUntil: null };
    const first = base.toZonedDateTimeISO(timeZone).toPlainDate();
    const occurrences = windows.map(
      ({ opens, length, isOpen, member }, index): RemindedOccurrence => ({
        id: String(index),
        start: base.add({ minutes: opens }),
        end: base.add({ minutes: opens + length }),
        isOpen,
        member,
        settled: [],
      }),
    );
    const awayPeriods =
      awayFrom === null
        ? []
        : [{ from: first.add({ days: awayFrom }), to: first.add({ days: awayFrom }) }];
    const household: HouseholdReminders = {
      timeZone,
      awayPeriods,
      members: [ann, bob],
      occurrences,
    };
    return { base, household, ann };
  });

/** Every moment a reminder of `household` can be due, in order, from `from` on. */
function moments({ occurrences, members, timeZone }: HouseholdReminders, from: Temporal.Instant) {
  const times = occurrences.flatMap((occurrence) => {
    const quietHours = members.find(({ id }) => id === occurrence.member)?.quiet;
    return [occurrence.start, occurrence.end.subtract({ hours: 1 })]
      .map((time) => (quietHours ? reminderTime(time, quietHours, timeZone) : time))
      .map((time) => (Temporal.Instant.compare(time, from) < 0 ? from : time));
  });
  return [...new Map(times.map((time) => [time.epochMilliseconds, time])).values()].toSorted(
    (a, b) => Temporal.Instant.compare(a, b),
  );
}

/** What the reminders of `household` come to, ticked at each moment one can be due from `from`. */
function ticked(household: HouseholdReminders, from: Temporal.Instant) {
  const settled = new Map<string, ReminderKind[]>();
  const came: { member: string; at: Temporal.Instant; occurrences: string[] }[] = [];
  const current = () => ({
    ...household,
    occurrences: household.occurrences.map((o) => ({ ...o, settled: settled.get(o.id) ?? [] })),
  });
  for (const at of moments(household, from)) {
    const due = dueReminders(current(), at);
    came.push(...due.notifications.map((notification) => ({ ...notification, at })));
    for (const { occurrence, kind } of due.settled) {
      const before = settled.get(occurrence) ?? [];
      // Each is decided once.
      expect(before).not.toContain(kind);
      settled.set(occurrence, [...before, kind]);
    }
  }
  return { came, current };
}

describe('dueReminders invariants (ADR-0014 §4, clarification)', () => {
  it('reminds only whoever has an open occurrence, before it closes, never while away', async () => {
    await fc.assert(
      fc.property(generated, ({ base, household }) => {
        for (const { member, at, occurrences } of ticked(household, base).came) {
          expect(new Set(occurrences).size).toBe(occurrences.length);
          const today = at.toZonedDateTimeISO(household.timeZone).toPlainDate();
          expect(household.awayPeriods.some(({ from }) => from.equals(today))).toBe(false);
          for (const id of occurrences) {
            const occurrence = household.occurrences.find((o) => o.id === id);
            expect(occurrence).toMatchObject({ member, isOpen: true });
            expect(Temporal.Instant.compare(at, occurrence!.end)).toBeLessThan(0);
          }
        }
      }),
    );
  });

  it('decides every reminder, and leaves over 5 minutes between two to a member', async () => {
    await fc.assert(
      fc.property(generated, ({ base, household }) => {
        const { came, current } = ticked(household, base);
        const later = base.add({ hours: 24 * 7 });
        expect(dueReminders(current(), later)).toEqual({ notifications: [], settled: [] });
        for (const { id } of household.members) {
          const times = came.filter(({ member }) => member === id).map(({ at }) => at);
          times.slice(1).forEach((at, index) => {
            expect(at.since(times[index]!).total('minutes')).toBeGreaterThan(5);
          });
        }
      }),
    );
  });
});

describe('reminderPush invariants (ADR-0014 §4, clarification)', () => {
  it("never goes out in quiet hours or while the member can't, nor a day late", async () => {
    await fc.assert(
      fc.property(generated, ({ base, household, ann }) => {
        for (const { member, at, occurrences } of ticked(household, base).came) {
          if (member !== 'ann') continue;
          const push = reminderPush({ notifiedAt: at, occurrences }, ann, household, at);
          expect(Temporal.Instant.compare(push.at, at)).toBeGreaterThanOrEqual(0);
          expect(pushTime(push.at, ann.quiet, household.timeZone)).toEqual(push.at);
          if (ann.cannotUntil) {
            expect(Temporal.Instant.compare(push.at, ann.cannotUntil)).toBeGreaterThanOrEqual(0);
          }
          if (push.occurrences.length > 0) {
            expect(push.at.since(at).total('hours')).toBeLessThan(24);
          }
          // Decided again when it is due, it goes out as foreseen.
          expect(reminderPush({ notifiedAt: at, occurrences }, ann, household, push.at)).toEqual(
            push,
          );
        }
      }),
    );
  });
});

describe('reminderPushTimes invariants (ADR-0014 §4, clarification)', () => {
  it('foresees every push, if nothing changes', async () => {
    await fc.assert(
      fc.property(generated, ({ base, household, ann }) => {
        const pushed = ticked(household, base)
          .came.filter(({ member }) => member === 'ann')
          .map(({ at, occurrences }) =>
            reminderPush({ notifiedAt: at, occurrences }, ann, household, at),
          )
          .filter(({ occurrences }) => occurrences.length > 0)
          .map(({ at }) => at);
        expect(reminderPushTimes(household, ann, [], base)).toEqual(pushed);
      }),
    );
  });
});
