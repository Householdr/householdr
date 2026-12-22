import { describe, expect, it } from 'vitest';
import {
  dueReminders,
  reminderPush,
  reminderPushTimes,
  type HouseholdReminders,
  type RemindedMember,
  type RemindedOccurrence,
} from './reminders';

// When fixed tasks' reminders come, together or not at all, and when they are pushed (ADR-0014 §4,
// clarification). Fixed dates in Brussels, two hours ahead of UTC, with the default quiet hours,
// 21:30 to 07:30 (TEST-2).

const local = (text: string) =>
  Temporal.PlainDateTime.from(text).toZonedDateTime('Europe/Brussels').toInstant();
const day = (text: string) => Temporal.PlainDate.from(text);

const ann: RemindedMember = {
  id: 'ann',
  quiet: { start: Temporal.PlainTime.from('21:30'), end: Temporal.PlainTime.from('07:30') },
  cannotUntil: null,
};
const bob: RemindedMember = { ...ann, id: 'bob' };

const occurrence = (
  id: string,
  start: string,
  end: string,
  rest: Partial<RemindedOccurrence> = {},
): RemindedOccurrence => ({
  id,
  start: local(start),
  end: local(end),
  isOpen: true,
  member: 'ann',
  settled: [],
  ...rest,
});
const household = (
  occurrences: RemindedOccurrence[],
  rest: Partial<HouseholdReminders> = {},
): HouseholdReminders => ({
  timeZone: 'Europe/Brussels',
  awayPeriods: [],
  members: [ann, bob],
  occurrences,
  ...rest,
});

/** The afternoon of Monday 12 October 2026. */
const bin = occurrence('bin', '2026-10-12T14:00', '2026-10-12T18:00');
const none = { notifications: [], settled: [] };

describe('dueReminders (ADR-0014 §4, clarification)', () => {
  it('reminds whoever has it as its window opens, not before', () => {
    expect(dueReminders(household([bin]), local('2026-10-12T13:59'))).toEqual(none);
    expect(dueReminders(household([bin]), local('2026-10-12T14:00'))).toEqual({
      notifications: [{ member: 'ann', occurrences: ['bin'] }],
      settled: [{ occurrence: 'bin', kind: 'start' }],
    });
  });

  it('nudges 1 hour before it closes, if it is still open', () => {
    const started = { ...bin, settled: ['start'] as const };
    expect(dueReminders(household([started]), local('2026-10-12T16:59'))).toEqual(none);
    const settled = [{ occurrence: 'bin', kind: 'nudge' }];
    expect(dueReminders(household([started]), local('2026-10-12T17:00'))).toEqual({
      notifications: [{ member: 'ann', occurrences: ['bin'] }],
      settled,
    });
    expect(
      dueReminders(household([{ ...started, isOpen: false }]), local('2026-10-12T17:00')),
    ).toEqual({ notifications: [], settled });
  });

  it('gives a window of an hour or less only the first', () => {
    const hour = occurrence('hour', '2026-10-12T14:00', '2026-10-12T15:00', { settled: ['start'] });
    expect(dueReminders(household([hour]), local('2026-10-12T14:59'))).toEqual(none);
    const longer = { ...hour, end: local('2026-10-12T15:01') };
    expect(dueReminders(household([longer]), local('2026-10-12T14:01')).notifications).toHaveLength(
      1,
    );
  });

  it('comes once, the evening before, for a window quiet hours move both reminders of', () => {
    const early = occurrence('early', '2026-10-13T05:00', '2026-10-13T07:00');
    expect(dueReminders(household([early]), local('2026-10-12T21:28'))).toEqual(none);
    expect(dueReminders(household([early]), local('2026-10-12T21:29'))).toEqual({
      notifications: [{ member: 'ann', occurrences: ['early'] }],
      settled: [
        { occurrence: 'early', kind: 'start' },
        { occurrence: 'early', kind: 'nudge' },
      ],
    });
  });

  it("takes along a member's reminders due within 5 minutes, and nobody else's", () => {
    const at = (id: string, start: string, member = 'ann') =>
      occurrence(id, start, '2026-10-12T18:00', { member });
    const all = [
      at('six', '2026-10-12T14:06'),
      at('five', '2026-10-12T14:05'),
      at('first', '2026-10-12T14:00'),
      at('his', '2026-10-12T14:02', 'bob'),
    ];
    expect(dueReminders(household(all), local('2026-10-12T14:00'))).toEqual({
      notifications: [{ member: 'ann', occurrences: ['first', 'five'] }],
      settled: [
        { occurrence: 'first', kind: 'start' },
        { occurrence: 'five', kind: 'start' },
      ],
    });
  });

  it('catches up after an outage or a late plan, in one, only while the window is open', () => {
    const closed = occurrence('closed', '2026-10-12T08:00', '2026-10-12T16:30');
    expect(dueReminders(household([bin, closed]), local('2026-10-12T16:30'))).toEqual({
      notifications: [{ member: 'ann', occurrences: ['bin'] }],
      settled: [
        { occurrence: 'closed', kind: 'start' },
        { occurrence: 'bin', kind: 'start' },
        { occurrence: 'closed', kind: 'nudge' },
      ],
    });
  });

  it('settles one nobody with an account has, so whoever is given it later gets none', () => {
    const settled = [{ occurrence: 'bin', kind: 'start' }];
    for (const member of [null, 'child without an account']) {
      expect(dueReminders(household([{ ...bin, member }]), local('2026-10-12T14:00'))).toEqual({
        notifications: [],
        settled,
      });
    }
  });

  it('sends none while the household is away, both days included (ADR-0005 §5)', () => {
    const awayPeriods = [{ from: day('2026-10-11'), to: day('2026-10-12') }];
    expect(dueReminders(household([bin], { awayPeriods }), local('2026-10-12T14:00'))).toEqual({
      notifications: [],
      settled: [{ occurrence: 'bin', kind: 'start' }],
    });
    const before = [{ from: day('2026-10-10'), to: day('2026-10-11') }];
    expect(
      dueReminders(household([bin], { awayPeriods: before }), local('2026-10-12T14:00'))
        .notifications,
    ).toHaveLength(1);
  });

  it("comes in the list while the member can't: only its push waits", () => {
    const members = [{ ...ann, cannotUntil: local('2026-10-13T00:00') }];
    expect(
      dueReminders(household([bin], { members }), local('2026-10-12T14:00')).notifications,
    ).toHaveLength(1);
  });
});

describe('reminderPush (ADR-0014 §4, clarification)', () => {
  const now = local('2026-10-12T14:00');
  const reminder = { notifiedAt: now, occurrences: ['bin'] };

  it('goes out at once, about what may still be reminded of', () => {
    expect(reminderPush(reminder, ann, household([bin]), now)).toEqual({
      at: now,
      occurrences: ['bin'],
    });
    const other = occurrence('other', '2026-10-12T14:00', '2026-10-12T18:00', { isOpen: false });
    const both = { ...reminder, occurrences: ['bin', 'other'] };
    expect(reminderPush(both, ann, household([bin, other]), now).occurrences).toEqual(['bin']);
  });

  it('is about nothing once done, no longer theirs, gone, closed, or the household is away', () => {
    const awayPeriods = [{ from: day('2026-10-12'), to: day('2026-10-12') }];
    for (const changed of [
      household([{ ...bin, isOpen: false }]),
      household([{ ...bin, member: 'bob' }]),
      household([]),
      household([{ ...bin, end: now }]),
      household([bin], { awayPeriods }),
    ]) {
      expect(reminderPush(reminder, ann, changed, now)).toEqual({ at: now, occurrences: [] });
    }
  });

  it("waits until the member can again, then until quiet hours end (ADR-0005 §3, 'I can't')", () => {
    const long = occurrence('bin', '2026-10-12T14:00', '2026-10-13T12:00');
    // Until midnight, in quiet hours that end at 07:30.
    const cannot = { ...ann, cannotUntil: local('2026-10-13T00:00') };
    const held = { at: local('2026-10-13T07:30'), occurrences: ['bin'] };
    expect(reminderPush(reminder, cannot, household([long]), now)).toEqual(held);
    // "I can after all".
    expect(reminderPush(reminder, ann, household([long]), now).at).toEqual(now);
    // One that ended since holds nothing.
    expect(reminderPush(reminder, { ...ann, cannotUntil: now }, household([long]), now).at).toEqual(
      now,
    );
  });

  it('has nothing left to say then if the window closes first, or a day has passed', () => {
    const cannot = { ...ann, cannotUntil: local('2026-10-13T00:00') };
    expect(reminderPush(reminder, cannot, household([bin]), now).occurrences).toEqual([]);
    const long = occurrence('bin', '2026-10-12T14:00', '2026-10-15T12:00');
    const longer = { ...ann, cannotUntil: local('2026-10-13T14:00') };
    expect(reminderPush(reminder, longer, household([long]), now).occurrences).toEqual([]);
  });
});

describe('reminderPushTimes (ADR-0014 §4, clarification)', () => {
  const now = local('2026-10-12T12:00');

  it('gives a push for each notification to come, and for those held', () => {
    const soon = occurrence('soon', '2026-10-12T14:03', '2026-10-12T18:00');
    const his = occurrence('his', '2026-10-12T15:00', '2026-10-12T20:00', { member: 'bob' });
    const held = occurrence('held', '2026-10-12T08:00', '2026-10-12T13:00', {
      settled: ['start', 'nudge'],
    });
    const pending = [{ notifiedAt: local('2026-10-12T12:00'), occurrences: ['held'] }];
    expect(reminderPushTimes(household([bin, soon, his, held]), ann, pending, now)).toEqual([
      now,
      local('2026-10-12T14:00'),
      local('2026-10-12T17:00'),
    ]);
  });

  it("leaves out those whose window closes while the member can't, or that fall while away", () => {
    const cannot = { ...ann, cannotUntil: local('2026-10-13T00:00') };
    expect(reminderPushTimes(household([bin]), cannot, [], now)).toEqual([]);
    const awayPeriods = [{ from: day('2026-10-12'), to: day('2026-10-12') }];
    expect(reminderPushTimes(household([bin], { awayPeriods }), ann, [], now)).toEqual([]);
  });
});
