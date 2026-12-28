import { describe, expect, it } from 'vitest';
import {
  dueReminders,
  earlyReminders,
  listedInMorning,
  remindedInstead,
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
  settledFor: {},
  ...rest,
});
const household = (
  occurrences: RemindedOccurrence[],
  rest: Partial<HouseholdReminders> = {},
): HouseholdReminders => ({
  timeZone: 'Europe/Brussels',
  awayPeriods: [],
  members: [ann, bob],
  through: [],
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

  it('comes the evening before a morning clocks change, either way', () => {
    for (const [evening, morning] of [
      ['2026-03-28', '2026-03-29'],
      ['2026-10-24', '2026-10-25'],
    ] as const) {
      const early = household([occurrence('early', `${morning}T05:00`, `${morning}T07:00`)]);
      expect(dueReminders(early, local(`${evening}T21:28`))).toEqual(none);
      expect(dueReminders(early, local(`${evening}T21:29`)).notifications).toEqual([
        { member: 'ann', occurrences: ['early'] },
      ]);
    }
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

describe('earlyReminders (ADR-0014 §2, clarification)', () => {
  const early = occurrence('early', '2026-10-13T05:00', '2026-10-13T08:45');

  it('gives those that quiet hours made due, only while their own time is to come', () => {
    const at = (time: string) => earlyReminders(household([early]), local(time));
    const start = [{ occurrence: 'early', kind: 'start' }];
    expect(at('2026-10-12T21:28')).toEqual([]);
    expect(at('2026-10-12T21:29')).toEqual(start);
    expect(at('2026-10-13T04:59')).toEqual(start);
    // Due by its own time now, and its nudge at 07:45, outside quiet hours, isn't due yet.
    expect(at('2026-10-13T05:00')).toEqual([]);
  });

  it('gives none settled already, done, or of someone without an account', () => {
    const night = local('2026-10-12T22:00');
    for (const rest of [{ settled: ['start' as const] }, { isOpen: false }, { member: 'cat' }]) {
      expect(earlyReminders(household([{ ...early, ...rest }]), night)).toEqual([]);
    }
  });
});

describe('listedInMorning (ADR-0014 §5, clarification)', () => {
  const now = local('2026-10-12T07:30');
  const next = local('2026-10-13T07:30');
  const listed = (occurrences: RemindedOccurrence[], rest?: Partial<HouseholdReminders>) =>
    listedInMorning(household(occurrences, rest), 'ann', { now, next }).map(({ id }) => id);

  it('gives theirs whose first reminder is due before the next e-mail, soonest first', () => {
    // Before Wednesday's quiet hours end, so due on Tuesday evening; and Tuesday's as they end.
    const early = occurrence('early', '2026-10-13T05:00', '2026-10-13T06:00');
    const wednesday = occurrence('wednesday', '2026-10-14T05:00', '2026-10-14T06:00');
    const asItComes = occurrence('as it comes', '2026-10-13T07:30', '2026-10-13T09:00');
    expect(listed([early, wednesday, asItComes, bin])).toEqual(['bin', 'early']);
  });

  it('gives one due before and still open, whether or not it was reminded of', () => {
    const open = occurrence('open', '2026-10-11T14:00', '2026-10-13T18:00');
    const closed = occurrence('closed', '2026-10-11T14:00', '2026-10-12T07:30');
    expect(listed([open, { ...open, id: 'settled', settled: ['start'] }, closed])).toEqual([
      'open',
      'settled',
    ]);
  });

  it('gives none done, someone else’s, or due while the household is away', () => {
    expect(listed([{ ...bin, isOpen: false }])).toEqual([]);
    expect(listed([{ ...bin, member: 'bob' }])).toEqual([]);
    expect(listed([bin], { members: [bob] })).toEqual([]);
    const away = [{ from: day('2026-10-12'), to: day('2026-10-12') }];
    expect(listed([bin], { awayPeriods: away })).toEqual([]);
  });

  it("leaves out what would come while the member can't, until they can again (ADR-0005 §3)", () => {
    const today = { members: [{ ...ann, cannotUntil: local('2026-10-13T00:00') }] };
    const open = occurrence('open', '2026-10-11T14:00', '2026-10-13T18:00');
    // Due on Monday evening, before quiet hours.
    const early = occurrence('early', '2026-10-13T05:00', '2026-10-13T06:00');
    expect(listed([open, bin, early], today)).toEqual([]);
    const until = (time: string) => ({ members: [{ ...ann, cannotUntil: local(time) }] });
    expect(listed([bin], until('2026-10-12T14:01'))).toEqual([]);
    expect(listed([bin], until('2026-10-12T14:00'))).toEqual(['bin']);
    const tomorrow = { now: next, next: local('2026-10-14T07:30') };
    const later = listedInMorning(household([open, bin, early], today), 'ann', tomorrow);
    expect(later.map(({ id }) => id)).toEqual(['open']);
  });
});

describe('reminderPush (ADR-0014 §4, clarification)', () => {
  const now = local('2026-10-12T14:00');
  const reminder = { notifiedAt: now, occurrences: ['bin'] };
  const drop = { kind: 'drop' };
  const annCannot = (until: string) => ({ members: [{ ...ann, cannotUntil: local(until) }, bob] });

  it("goes out at once, about what may still be reminded of, in the notification's order", () => {
    expect(reminderPush(reminder, 'ann', household([bin]), now)).toEqual({
      kind: 'send',
      occurrences: ['bin'],
    });
    const other = { ...bin, id: 'other' };
    const both = { ...reminder, occurrences: ['other', 'bin'] };
    expect(reminderPush(both, 'ann', household([bin, other]), now)).toEqual({
      kind: 'send',
      occurrences: ['other', 'bin'],
    });
    expect(reminderPush(both, 'ann', household([bin, { ...other, isOpen: false }]), now)).toEqual({
      kind: 'send',
      occurrences: ['bin'],
    });
  });

  it('is dropped once done, no longer theirs, gone, closed, or the household is away', () => {
    const awayPeriods = [{ from: day('2026-10-12'), to: day('2026-10-12') }];
    for (const changed of [
      household([{ ...bin, isOpen: false }]),
      household([{ ...bin, member: 'bob' }]),
      household([]),
      household([{ ...bin, end: now }]),
      household([bin], { awayPeriods }),
      // They left.
      household([bin], { members: [bob] }),
    ]) {
      expect(reminderPush(reminder, 'ann', changed, now)).toEqual(drop);
    }
  });

  it("waits until the member can again, then until quiet hours end (ADR-0005 §3, 'I can't')", () => {
    const long = occurrence('bin', '2026-10-12T14:00', '2026-10-13T12:00');
    const send = { kind: 'send', occurrences: ['bin'] };
    // Until midnight, in quiet hours that end at 07:30.
    const cannot = household([long], annCannot('2026-10-13T00:00'));
    const until = local('2026-10-13T07:30');
    expect(reminderPush(reminder, 'ann', cannot, now)).toEqual({ kind: 'wait', until });
    expect(reminderPush(reminder, 'ann', cannot, until)).toEqual(send);
    // "I can after all".
    expect(reminderPush(reminder, 'ann', household([long]), now)).toEqual(send);
    // One that ended since holds nothing.
    const ended = household([long], annCannot('2026-10-12T14:00'));
    expect(reminderPush(reminder, 'ann', ended, now)).toEqual(send);
  });

  it('still waits if the window closes first, as they may be able after all, and drops then', () => {
    const cannot = household([bin], annCannot('2026-10-13T00:00'));
    const until = local('2026-10-13T07:30');
    expect(reminderPush(reminder, 'ann', cannot, now)).toEqual({ kind: 'wait', until });
    expect(reminderPush(reminder, 'ann', cannot, until)).toEqual(drop);
  });

  describe('due just before quiet hours, from 21:30 (clarification)', () => {
    // Its first reminder is due at 21:29, as it opens in quiet hours.
    const early = occurrence('bin', '2026-10-13T05:00', '2026-10-13T09:00');
    const send = { kind: 'send', occurrences: ['bin'] };
    const wait = { kind: 'wait', until: local('2026-10-13T07:30') };
    const notified = (text: string) => ({ notifiedAt: local(text), occurrences: ['bin'] });
    const pushAt = (text: string, given: ReturnType<typeof notified>, members = [ann]) =>
      reminderPush(given, 'ann', household([early], { members }), local(text));

    it('still goes out until 10 minutes after they begin, such as after a failed try', () => {
      const given = notified('2026-10-12T21:29');
      expect(pushAt('2026-10-12T21:30', given)).toEqual(send);
      expect(pushAt('2026-10-12T21:39', given)).toEqual(send);
      expect(pushAt('2026-10-12T21:40', given)).toEqual(wait);
    });

    it('was due then too if the worker noticed it at its next look, a minute later', () => {
      const given = notified('2026-10-12T21:30:59');
      expect(pushAt('2026-10-12T21:31', given)).toEqual(send);
      expect(
        reminderPushTimes(household([early]), 'ann', [], local('2026-10-12T21:30:59')),
      ).toEqual([local('2026-10-12T21:30:59'), local('2026-10-13T08:00')]);
    });

    it('waits if it came later, such as for a plan published in quiet hours', () => {
      expect(pushAt('2026-10-12T21:31', notified('2026-10-12T21:31'))).toEqual(wait);
      // Due at 20:00, and published just after they began.
      const cook = occurrence('bin', '2026-10-12T20:00', '2026-10-13T09:00');
      const given = notified('2026-10-12T21:30:30');
      expect(reminderPush(given, 'ann', household([cook]), local('2026-10-12T21:31'))).toEqual(
        wait,
      );
    });

    it("waits if its member couldn't until after they began", () => {
      const given = notified('2026-10-12T21:29');
      const could = (text: string) => [{ ...ann, cannotUntil: local(text) }];
      expect(pushAt('2026-10-12T21:33', given, could('2026-10-12T21:32'))).toEqual(wait);
      expect(pushAt('2026-10-12T21:33', given, could('2026-10-12T21:29:30'))).toEqual(send);
    });
  });

  it('is dropped a day after its notification', () => {
    const long = household([occurrence('bin', '2026-10-12T14:00', '2026-10-15T12:00')]);
    expect(reminderPush(reminder, 'ann', long, local('2026-10-13T13:59')).kind).toBe('send');
    expect(reminderPush(reminder, 'ann', long, local('2026-10-13T14:00'))).toEqual(drop);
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
    const pending = [{ notifiedAt: now, occurrences: ['held'] }];
    expect(reminderPushTimes(household([bin, soon, his, held]), 'ann', pending, now)).toEqual([
      now,
      local('2026-10-12T14:00'),
      local('2026-10-12T17:00'),
    ]);
  });

  describe('for a notification from before, whose push is still to go out', () => {
    const settled = ['start', 'nudge'] as const;
    const pending = [{ notifiedAt: local('2026-10-12T14:00'), occurrences: ['bin'] }];
    const long = { ...bin, end: local('2026-10-13T12:00'), settled };

    it('gives now for one due again now, such as after a failed send', () => {
      const again = local('2026-10-12T14:05');
      expect(reminderPushTimes(household([{ ...bin, settled }]), 'ann', pending, again)).toEqual([
        again,
      ]);
    });

    it('gives nothing once its window has closed', () => {
      expect(
        reminderPushTimes(
          household([{ ...bin, settled }]),
          'ann',
          pending,
          local('2026-10-12T18:00'),
        ),
      ).toEqual([]);
    });

    it("gives the end of the wait for one held by quiet hours or 'I can't today'", () => {
      expect(
        reminderPushTimes(household([long]), 'ann', pending, local('2026-10-12T22:00')),
      ).toEqual([local('2026-10-13T07:30')]);
      const members = [{ ...ann, cannotUntil: local('2026-10-12T20:00') }];
      expect(
        reminderPushTimes(
          household([long], { members }),
          'ann',
          pending,
          local('2026-10-12T15:00'),
        ),
      ).toEqual([local('2026-10-12T20:00')]);
    });
  });

  it("leaves out those whose window closes while the member can't, or that fall while away", () => {
    const members = [{ ...ann, cannotUntil: local('2026-10-13T00:00') }];
    expect(reminderPushTimes(household([bin], { members }), 'ann', [], now)).toEqual([]);
    const awayPeriods = [{ from: day('2026-10-12'), to: day('2026-10-12') }];
    expect(reminderPushTimes(household([bin], { awayPeriods }), 'ann', [], now)).toEqual([]);
  });

  it('gives none for someone without an account in the household', () => {
    expect(reminderPushTimes(household([bin], { members: [bob] }), 'ann', [], now)).toEqual([]);
  });
});

describe('remindedInstead (ADR-0014 §2, clarification)', () => {
  const head = { id: 'head', role: 'head', hasAccount: true } as const;
  const parent = { id: 'parent', role: 'adult', hasAccount: true } as const;
  const child = { id: 'child', role: 'child', hasAccount: false } as const;
  const without = { hasAccount: false };

  it('gives the guardians with an account, whether they are heads or not', () => {
    const everyone = [head, parent, child];
    expect(remindedInstead(everyone, new Set(['parent']))).toEqual(['parent']);
    expect(remindedInstead(everyone, new Set(['parent', 'head']))).toEqual(['head', 'parent']);
  });

  it('gives the heads with an account if no guardian there has one', () => {
    const other = { ...head, id: 'other', ...without };
    const everyone = [head, other, parent, child];
    expect(remindedInstead(everyone, new Set())).toEqual(['head']);
    expect(remindedInstead(everyone, new Set(['elsewhere']))).toEqual(['head']);
    expect(remindedInstead([head, { ...parent, ...without }, child], new Set(['parent']))).toEqual([
      'head',
    ]);
    expect(remindedInstead([other, parent, child], new Set())).toEqual([]);
  });
});

describe('the reminders of someone without an account (ADR-0014 §2, clarification)', () => {
  const sams = { ...bin, member: 'sam' };
  const through = [{ id: 'sam', to: ['ann', 'bob'], cannotUntil: null }];
  const now = local('2026-10-12T14:00');
  const settled = [{ occurrence: 'bin', kind: 'start' }];

  it('come to each who gets them, apart from those of their own', () => {
    const own = occurrence('own', '2026-10-12T14:00', '2026-10-12T18:00');
    expect(dueReminders(household([sams, own], { through }), now)).toEqual({
      notifications: [
        { member: 'ann', occurrences: ['own'] },
        { member: 'ann', of: 'sam', occurrences: ['bin'] },
        { member: 'bob', of: 'sam', occurrences: ['bin'] },
      ],
      settled: [...settled, { occurrence: 'own', kind: 'start' }],
    });
    // As nobody gets them, none comes.
    expect(dueReminders(household([sams]), now)).toEqual({ notifications: [], settled });
  });

  describe('around quiet hours', () => {
    const early = occurrence('bin', '2026-10-13T06:00', '2026-10-13T06:30', { member: 'sam' });
    const quiet = {
      start: Temporal.PlainTime.from('20:00'),
      end: Temporal.PlainTime.from('07:00'),
    };
    const both = (rest: Partial<RemindedOccurrence> = {}) =>
      household([{ ...early, ...rest }], { through, members: [ann, { ...bob, quiet }] });
    const to = (member: string) => [{ member, of: 'sam', occurrences: ['bin'] }];
    const bobs = { settledFor: { start: ['bob'] } };

    it('come to each before their own, never by someone else’s', () => {
      expect(dueReminders(both(), local('2026-10-12T19:58'))).toEqual(none);
      expect(dueReminders(both(), local('2026-10-12T19:59'))).toEqual({
        notifications: to('bob'),
        settled: [{ occurrence: 'bin', kind: 'start', for: ['bob'] }],
      });
      expect(dueReminders(both(bobs), local('2026-10-12T21:28'))).toEqual(none);
      expect(dueReminders(both(bobs), local('2026-10-12T21:29'))).toEqual({
        notifications: to('ann'),
        settled,
      });
    });

    it('are decided for each once as the work changes hands without notice', () => {
      expect(earlyReminders(both(), local('2026-10-12T20:00'))).toEqual([
        { occurrence: 'bin', kind: 'start', for: ['bob'] },
      ]);
      expect(earlyReminders(both(bobs), local('2026-10-12T20:00'))).toEqual([]);
      expect(earlyReminders(both(bobs), local('2026-10-12T21:30'))).toEqual(settled);
    });

    it('have their room in each one’s day at their own time', () => {
      const pushed = (member: string, rest = {}) =>
        reminderPushTimes(both(rest), member, [], local('2026-10-12T19:00'));
      expect(pushed('ann')).toEqual([local('2026-10-12T21:29')]);
      expect(pushed('bob')).toEqual([local('2026-10-12T19:59')]);
      expect(pushed('bob', bobs)).toEqual([]);
    });
  });

  it('are pushed while the reader still gets them, and both they and whoever has it can', () => {
    const reminder = { notifiedAt: now, of: 'sam', occurrences: ['bin'] };
    const push = (rest: Partial<HouseholdReminders>, task: RemindedOccurrence = sams) =>
      reminderPush(reminder, 'ann', household([task], { through, ...rest }), now);
    expect(push({})).toEqual({ kind: 'send', occurrences: ['bin'] });
    // Given to Ann since, or no longer hers to be reminded of.
    expect(push({}, bin)).toEqual({ kind: 'drop' });
    expect(push({ through: [{ id: 'sam', to: ['bob'], cannotUntil: null }] })).toEqual({
      kind: 'drop',
    });
    const until = local('2026-10-12T16:00');
    const wait = { kind: 'wait', until };
    expect(push({ members: [{ ...ann, cannotUntil: until }, bob] })).toEqual(wait);
    expect(push({ through: [{ id: 'sam', to: ['ann'], cannotUntil: until }] })).toEqual(wait);
  });

  it('are listed in the morning e-mail of each, unless either can’t then', () => {
    const morning = { now: local('2026-10-12T07:30'), next: local('2026-10-13T07:30') };
    const listed = (member: string, rest: Partial<HouseholdReminders> = {}) =>
      listedInMorning(household([sams], { through, ...rest }), member, morning);
    expect(listed('ann')).toEqual([sams]);
    expect(listed('bob')).toEqual([sams]);
    const cannotUntil = local('2026-10-12T16:00');
    expect(listed('ann', { through: [{ id: 'sam', to: ['ann'], cannotUntil }] })).toEqual([]);
    expect(listed('ann', { through: [{ id: 'sam', to: ['bob'], cannotUntil: null }] })).toEqual([]);
  });
});
