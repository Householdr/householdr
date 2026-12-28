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
// Cat and Dan have no account: Ann and Bob get Cat's reminders, and Bob gets Dan's.
const owner = fc.constantFrom('ann', 'bob', 'cat', 'dan', 'nobody', null);

const generated = fc
  .record({
    base: start.map((text) => Temporal.Instant.from(text)),
    timeZone: fc.constantFrom('Europe/Brussels', 'Europe/Lisbon', 'UTC'),
    quietHours: fc.tuple(quiet, quiet),
    cannotFor: fc.option(fc.integer({ min: 1, max: 48 * 60 })),
    catCannotFor: fc.option(fc.integer({ min: 1, max: 48 * 60 })),
    awayFrom: fc.option(fc.integer({ min: 0, max: 3 })),
    windows: fc.array(
      fc.record({
        // Close together often, so that reminders combine.
        opens: fc.oneof(
          // The second day, after the clocks change, included.
          fc.integer({ min: 0, max: 48 * 60 - 1 }),
          fc.integer({ min: 600, max: 615 }),
        ),
        // Often around the hour up to which there is only the first reminder.
        length: fc.oneof(fc.integer({ min: 1, max: 90 }), fc.integer({ min: 1, max: 48 * 60 })),
        isOpen: fc.boolean(),
        member: owner,
      }),
      { maxLength: 6 },
    ),
  })
  .map(({ base, timeZone, quietHours, cannotFor, catCannotFor, awayFrom, windows }) => {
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
        settledFor: {},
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
      through: [
        {
          id: 'cat',
          to: ['ann', 'bob'],
          cannotUntil: catCannotFor === null ? null : base.add({ minutes: catCannotFor }),
        },
        { id: 'dan', to: ['bob'], cannotUntil: null },
      ],
      occurrences,
    };
    return { base, household, ann };
  });

/** Who gets the reminders of `owner`'s tasks. */
const toOf = (owner: string | null) =>
  ({ ann: ['ann'], bob: ['bob'], cat: ['ann', 'bob'], dan: ['bob'] })[owner ?? ''] ?? [];

/** Every moment a reminder of `household` can be due, in order, from `from` on. */
function moments({ occurrences, members, timeZone }: HouseholdReminders, from: Temporal.Instant) {
  const times = occurrences.flatMap((occurrence) => {
    const quietHours = members
      .filter(({ id }) => toOf(occurrence.member).includes(id))
      .map((member) => member.quiet);
    return [occurrence.start, occurrence.end.subtract({ hours: 1 })]
      .flatMap((time) => [time, ...quietHours.map((q) => reminderTime(time, q, timeZone))])
      .map((time) => (Temporal.Instant.compare(time, from) < 0 ? from : time));
  });
  return [...new Map(times.map((time) => [time.epochMilliseconds, time])).values()].toSorted(
    (a, b) => Temporal.Instant.compare(a, b),
  );
}

/** What the reminders of `household` come to, ticked at each moment one can be due from `from`. */
function ticked(household: HouseholdReminders, from: Temporal.Instant) {
  const settled = new Map<string, ReminderKind[]>();
  const settledFor = new Map<string, Partial<Record<ReminderKind, string[]>>>();
  const came: { member: string; of?: string; at: Temporal.Instant; occurrences: string[] }[] = [];
  const current = () => ({
    ...household,
    occurrences: household.occurrences.map((o) => ({
      ...o,
      settled: settled.get(o.id) ?? [],
      settledFor: settledFor.get(o.id) ?? {},
    })),
  });
  for (const at of moments(household, from)) {
    const due = dueReminders(current(), at);
    came.push(...due.notifications.map((notification) => ({ ...notification, at })));
    for (const { occurrence, kind, for: some } of due.settled) {
      const before = settled.get(occurrence) ?? [];
      // Each is decided once, or once for each who gets it.
      expect(before).not.toContain(kind);
      if (some) {
        const had = settledFor.get(occurrence) ?? {};
        for (const member of some) expect(had[kind] ?? []).not.toContain(member);
        settledFor.set(occurrence, { ...had, [kind]: [...(had[kind] ?? []), ...some] });
      } else {
        settled.set(occurrence, [...before, kind]);
      }
    }
  }
  return { came, current };
}

describe('dueReminders invariants (ADR-0014 §4, clarification)', () => {
  it('reminds only whoever has an open occurrence, or gets their reminders, before it closes, never while away', async () => {
    await fc.assert(
      fc.property(generated, ({ base, household }) => {
        for (const { member, of, at, occurrences } of ticked(household, base).came) {
          expect(toOf(of ?? member)).toContain(member);
          expect(new Set(occurrences).size).toBe(occurrences.length);
          const today = at.toZonedDateTimeISO(household.timeZone).toPlainDate();
          expect(household.awayPeriods.some(({ from }) => from.equals(today))).toBe(false);
          for (const id of occurrences) {
            const occurrence = household.occurrences.find((o) => o.id === id);
            expect(occurrence).toMatchObject({ member: of ?? member, isOpen: true });
            expect(Temporal.Instant.compare(at, occurrence!.end)).toBeLessThan(0);
          }
        }
      }),
    );
  });

  it('reminds everyone who gets them of every open occurrence, in a household at home', async () => {
    await fc.assert(
      fc.property(generated, ({ base, household }) => {
        const named = ticked({ ...household, awayPeriods: [] }, base).came.flatMap(
          ({ member, occurrences }) => occurrences.map((id) => `${member} ${id}`),
        );
        const expected = household.occurrences
          .filter(({ isOpen }) => isOpen)
          .flatMap(({ id, member }) => toOf(member).map((to) => `${to} ${id}`));
        expect(new Set(named)).toEqual(new Set(expected));
      }),
    );
  });

  it('never comes before the window opens, unless quiet hours or another bring it on', async () => {
    await fc.assert(
      fc.property(generated, ({ base, household }) => {
        for (const { member, at, occurrences } of ticked(household, base).came) {
          const { quiet } = household.members.find(({ id }) => id === member)!;
          const isQuiet = (time: Temporal.Instant) =>
            !pushTime(time, quiet, household.timeZone).equals(time);
          for (const id of occurrences) {
            const { start: opens, end } = household.occurrences.find((o) => o.id === id)!;
            const lasts = opens.until(end).total('minutes');
            if (isQuiet(opens) || (lasts > 60 && isQuiet(end.subtract({ hours: 1 })))) continue;
            // At most 5 minutes early, together with another.
            expect(at.until(opens).total('minutes')).toBeLessThanOrEqual(5);
          }
        }
      }),
    );
  });

  it('comes at the same times whatever anyone else’s quiet hours are (§2, clarification)', async () => {
    await fc.assert(
      fc.property(generated, quiet, ({ base, household }, others) => {
        const members = household.members.map((member) =>
          member.id === 'bob' ? { ...member, quiet: others } : member,
        );
        const anns = (one: HouseholdReminders) =>
          ticked(one, base).came.filter(({ member }) => member === 'ann');
        expect(anns({ ...household, members })).toEqual(anns(household));
      }),
    );
  });

  it('decides every reminder, and leaves over 5 minutes between two to a member of the same member’s tasks', async () => {
    await fc.assert(
      fc.property(generated, ({ base, household }) => {
        const { came, current } = ticked(household, base);
        const later = base.add({ hours: 24 * 7 });
        expect(dueReminders(current(), later)).toEqual({ notifications: [], settled: [] });
        for (const whose of ['ann ann', 'bob bob', 'ann cat', 'bob cat', 'bob dan']) {
          const times = came
            .filter(({ member, of = member }) => `${member} ${of}` === whose)
            .map(({ at }) => at);
          times.slice(1).forEach((at, index) => {
            expect(at.since(times[index]!).total('minutes')).toBeGreaterThan(5);
          });
        }
      }),
    );
  });
});

/** What comes of Ann's pushes, each decided as its notification comes and again after a wait. */
function pushes(household: HouseholdReminders, from: Temporal.Instant) {
  return ticked(household, from)
    .came.filter(({ member }) => member === 'ann')
    .map(({ at, of, occurrences }) => {
      const reminder = { notifiedAt: at, of: of ?? null, occurrences };
      const first = reminderPush(reminder, 'ann', household, at);
      if (first.kind !== 'wait') return { ...reminder, at, push: first };
      const push = reminderPush(reminder, 'ann', household, first.until);
      return { ...reminder, at: first.until, push };
    });
}

describe('reminderPush invariants (ADR-0014 §4, clarification)', () => {
  it("waits once, until quiet hours end and the member can, and then goes if it's of use", async () => {
    await fc.assert(
      fc.property(generated, ({ base, household, ann }) => {
        for (const { notifiedAt, of, occurrences, at, push } of pushes(household, base)) {
          expect(Temporal.Instant.compare(at, notifiedAt)).toBeGreaterThanOrEqual(0);
          // Or just into them, for a reminder due the minute before that was noticed only then.
          const isIn = (time: Temporal.Instant) =>
            !pushTime(time, ann.quiet, household.timeZone).equals(time);
          expect(isIn(at) && (!at.equals(notifiedAt) || isIn(at.subtract({ minutes: 2 })))).toBe(
            false,
          );
          const cat = household.through.find(({ id }) => id === of)?.cannotUntil;
          for (const cannotUntil of [ann.cannotUntil, cat]) {
            if (!cannotUntil) continue;
            expect(Temporal.Instant.compare(at, cannotUntil)).toBeGreaterThanOrEqual(0);
          }
          const today = at.toZonedDateTimeISO(household.timeZone).toPlainDate();
          const isInTime =
            at.since(notifiedAt).total('hours') < 24 &&
            !household.awayPeriods.some(({ from }) => from.equals(today));
          const open = occurrences.filter((id) => {
            const { end } = household.occurrences.find((o) => o.id === id)!;
            return isInTime && Temporal.Instant.compare(end, at) > 0;
          });
          expect(push).toEqual(
            open.length > 0 ? { kind: 'send', occurrences: open } : { kind: 'drop' },
          );
        }
      }),
    );
  });
});

describe('reminderPushTimes invariants (ADR-0014 §4, clarification)', () => {
  it('foresees every push, if nothing changes', async () => {
    await fc.assert(
      fc.property(generated, ({ base, household }) => {
        const sent = pushes(household, base).filter(({ push }) => push.kind === 'send');
        const times = (each: Temporal.Instant[]) => each.map(String).toSorted();
        expect(times(reminderPushTimes(household, 'ann', [], base))).toEqual(
          times(sent.map(({ at }) => at)),
        );
      }),
    );
  });
});
