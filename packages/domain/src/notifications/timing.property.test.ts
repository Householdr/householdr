import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  emailTime,
  gatheredAt,
  joinsGathering,
  netChanges,
  pushTime,
  reminderTime,
  underCeiling,
} from './timing';

// Invariants of when a push goes out, over generated moments, quiet hours and zones (TEST-1,
// ADR-0014 §4, clarification).

const zone = fc.constantFrom('Europe/Brussels', 'Europe/Lisbon', 'Europe/Helsinki', 'UTC');
const minutes = fc.integer({ min: 0, max: 24 * 60 - 1 });
const timeOf = (m: number) => Temporal.PlainTime.from({ hour: Math.floor(m / 60), minute: m % 60 });
const minuteOf = ({ hour, minute }: Temporal.PlainTime) => hour * 60 + minute;
const quiet = fc
  .tuple(minutes, minutes)
  .filter(([start, end]) => start !== end)
  .map(([start, end]) => ({ start: timeOf(start), end: timeOf(end) }));
// Moments over 2026, both daylight-saving changes included.
const moment = fc
  .integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2027, 0, 1) })
  .map((ms) => Temporal.Instant.fromEpochMilliseconds(ms));

describe('pushTime invariants (ADR-0014 §4, clarification)', () => {
  it('never sends early, waits less than a day, and lands outside quiet hours', async () => {
    await fc.assert(
      fc.property(moment, quiet, zone, (at, hours, timeZone) => {
        const sent = pushTime(at, hours, timeZone);
        expect(Temporal.Instant.compare(sent, at)).toBeGreaterThanOrEqual(0);
        expect(sent.since(at).total('hours')).toBeLessThan(25);
        // By the clock on the wall there; quiet hours that pass midnight are two stretches.
        const { hour, minute } = sent.toZonedDateTimeISO(timeZone);
        const [now, start, end] = [hour * 60 + minute, minuteOf(hours.start), minuteOf(hours.end)];
        const isQuiet = start < end ? now >= start && now < end : now >= start || now < end;
        expect(isQuiet).toBe(false);
      }),
    );
  });

  it('lets only one due before quiet hours go out in them, for less than 10 minutes', async () => {
    const waited = fc.integer({ min: 0, max: 30 * 60_000 });
    await fc.assert(
      fc.property(moment, waited, quiet, zone, (due, ms, hours, timeZone) => {
        const now = due.add({ milliseconds: ms });
        const isQuiet = (time: Temporal.Instant) => !pushTime(time, hours, timeZone).equals(time);
        const sent = pushTime(now, hours, timeZone, due);
        // Otherwise it goes when any push would.
        if (!sent.equals(now)) expect(sent).toEqual(pushTime(now, hours, timeZone));
        else if (isQuiet(now)) {
          expect(isQuiet(due) && ms < 10 * 60_000).toBe(false);
          expect(isQuiet(now.subtract({ minutes: 10 })) && ms >= 10 * 60_000).toBe(false);
        }
      }),
    );
  });
});

describe('emailTime invariants (ADR-0014 §5, clarification)', () => {
  it('never comes before a push would, comes within a day, and as quiet hours end', async () => {
    await fc.assert(
      fc.property(moment, quiet, zone, (at, hours, timeZone) => {
        const sent = emailTime(at, hours, timeZone);
        expect(
          Temporal.Instant.compare(sent, pushTime(at, hours, timeZone)),
        ).toBeGreaterThanOrEqual(0);
        expect(sent.since(at).total('hours')).toBeLessThan(25);
        // What is made as it comes goes in it.
        expect(emailTime(sent, hours, timeZone)).toEqual(sent);
      }),
    );
  });
});

describe('coalescing invariants (ADR-0014 §4, clarification)', () => {
  it.each([
    ['plan.changed', 5],
    ['completion.waiting', 60],
  ] as const)(
    'gathers %s for %i minutes from the first, never before it',
    async (kind, minutes) => {
      const length = minutes * 60_000;
      const offset = fc.integer({ min: -2 * length, max: 2 * length });
      await fc.assert(
        fc.property(moment, offset, (first, ms) => {
          const at = first.add({ milliseconds: ms });
          expect(joinsGathering(kind, first, at)).toBe(ms >= 0 && ms < length);
          expect(gatheredAt(kind, first).since(first).total('minutes')).toBe(minutes);
          // What doesn't join starts a notification of its own, which it joins.
          expect(joinsGathering(kind, at, at)).toBe(true);
        }),
      );
    },
  );
});

describe('net changes invariants (ADR-0014 §4, clarification)', () => {
  const ids = fc.uniqueArray(fc.constantFrom('a', 'b', 'c', 'd', 'e'));
  const sorted = (list: string[]) => list.toSorted();

  it('undoes a change made twice, so taken and given back comes to nothing', async () => {
    await fc.assert(
      fc.property(ids, ids, (gathered, changed) => {
        expect(sorted(netChanges(netChanges(gathered, changed), changed))).toEqual(
          sorted(gathered),
        );
        expect(netChanges(changed, changed)).toEqual([]);
      }),
    );
  });

  it('counts each assignment once, whatever order the changes come in', async () => {
    await fc.assert(
      fc.property(ids, ids, ids, (gathered, first, second) => {
        const net = netChanges(netChanges(gathered, first), second);
        expect(new Set(net).size).toBe(net.length);
        expect(sorted(net)).toEqual(sorted(netChanges(netChanges(gathered, second), first)));
      }),
    );
  });
});

describe('reminderTime invariants (ADR-0014 §4, clarification)', () => {
  // At least two hours a day are not quiet: a daylight-saving change can skip less than that.
  const nights = quiet.filter(({ start, end }) => {
    const free = end.until(start).total('minutes');
    return (free + 24 * 60) % (24 * 60) >= 120;
  });

  it('never comes after the window opens or in quiet hours, and at most a day before', async () => {
    await fc.assert(
      fc.property(moment, nights, zone, (start, hours, timeZone) => {
        const reminder = reminderTime(start, hours, timeZone);
        expect(Temporal.Instant.compare(reminder, start)).toBeLessThanOrEqual(0);
        expect(reminder.until(start).total('hours')).toBeLessThan(25);
        expect(pushTime(reminder, hours, timeZone)).toEqual(reminder);
      }),
    );
  });
});

describe('underCeiling invariants (ADR-0014 §4, clarification)', () => {
  it('lets another push through exactly when every reminder to come still fits after it', async () => {
    const hours = fc.integer({ min: 0, max: 23 });
    await fc.assert(
      fc.property(
        fc.array(hours, { maxLength: 6 }),
        hours,
        fc.array(hours, { maxLength: 6 }),
        zone,
        // Both daylight-saving changes, and a day without one.
        fc.constantFrom('2026-03-29', '2026-10-08', '2026-10-25'),
        (before, hour, after, timeZone, date) => {
          const on = (h: number) =>
            Temporal.PlainDate.from(date)
              .toZonedDateTime({ timeZone, plainTime: { hour: h } })
              .toInstant();
          const sent = before.filter((h) => h <= hour).map(on);
          const reminders = after
            .filter((h) => h >= hour)
            .toSorted((a, b) => a - b)
            .map(on);
          const allowed = underCeiling(sent, on(hour), timeZone, reminders);
          expect(allowed).toBe(sent.length + 1 + reminders.length <= 5);
          if (!allowed) return;
          sent.push(on(hour));
          for (const reminder of reminders) {
            expect(underCeiling(sent, reminder, timeZone)).toBe(true);
            sent.push(reminder);
          }
        },
      ),
    );
  });
});
