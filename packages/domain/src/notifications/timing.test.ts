import { describe, expect, it } from 'vitest';
import {
  channelsFor,
  emailTime,
  isSummarised,
  isTooLate,
  mornings,
  pushTime,
  readyAt,
  reminderTime,
  underCeiling,
  type Reach,
} from './timing';

// When a push goes out, how many a day, and by which channels (ADR-0014 §3–§5, clarifications).
// Fixed dates and zones (TEST-2), across midnight and daylight-saving changes.

const time = (text: string) => Temporal.PlainTime.from(text);
const at = (text: string) => Temporal.Instant.from(text);
const brussels = 'Europe/Brussels';
/** The default quiet hours, 21:30 to 07:30 (ADR-0014 §4). */
const night = { start: time('21:30'), end: time('07:30') };

describe('mornings (ADR-0014 §5, clarification)', () => {
  it('gives today’s e-mail, the start of tomorrow, and the next e-mail, at any time of the day', () => {
    // 00:00, 07:30 and 23:59 in Brussels, on the day before clocks go back.
    for (const now of ['2026-10-23T22:00:00Z', '2026-10-24T05:30:00Z', '2026-10-24T21:59:00Z']) {
      expect(mornings(at(now), night, brussels)).toEqual({
        today: at('2026-10-24T05:30:00Z'),
        tomorrow: at('2026-10-24T22:00:00Z'),
        next: at('2026-10-25T06:30:00Z'),
      });
    }
  });

  it('begins tomorrow at the first time that exists', () => {
    // Clocks go forward at midnight in Beirut on 29 March 2026.
    const { tomorrow, next } = mornings(at('2026-03-28T10:00:00Z'), night, 'Asia/Beirut');
    expect(tomorrow).toEqual(at('2026-03-28T22:00:00Z'));
    expect(next).toEqual(at('2026-03-29T04:30:00Z'));
  });
});

describe('pushTime (ADR-0014 §4, clarification)', () => {
  it('sends a push outside quiet hours at once', () => {
    // 12:00 in Brussels.
    expect(pushTime(at('2026-10-08T10:00:00Z'), night, brussels)).toEqual(
      at('2026-10-08T10:00:00Z'),
    );
    // 21:29, a minute before they begin.
    expect(pushTime(at('2026-10-08T19:29:00Z'), night, brussels)).toEqual(
      at('2026-10-08T19:29:00Z'),
    );
  });

  it('holds one in quiet hours until they end, the next morning when they pass midnight', () => {
    // 21:30, as they begin, and 23:59: until 07:30 the next day.
    expect(pushTime(at('2026-10-08T19:30:00Z'), night, brussels)).toEqual(
      at('2026-10-09T05:30:00Z'),
    );
    expect(pushTime(at('2026-10-08T21:59:00Z'), night, brussels)).toEqual(
      at('2026-10-09T05:30:00Z'),
    );
    // 03:00: until 07:30 the same day.
    expect(pushTime(at('2026-10-09T01:00:00Z'), night, brussels)).toEqual(
      at('2026-10-09T05:30:00Z'),
    );
  });

  describe('for one that was due before they began (clarification)', () => {
    const due = at('2026-10-08T19:29:00Z');
    const held = at('2026-10-09T05:30:00Z');

    it('still sends it until 10 minutes after they begin', () => {
      for (const now of ['2026-10-08T19:30:00Z', '2026-10-08T19:39:59.999Z']) {
        expect(pushTime(at(now), night, brussels, due)).toEqual(at(now));
      }
      expect(pushTime(at('2026-10-08T19:40:00Z'), night, brussels, due)).toEqual(held);
    });

    it('sends one that has been tried for longer too, for those 10 minutes', () => {
      const noon = at('2026-10-08T10:00:00Z');
      const now = at('2026-10-08T19:39:00Z');
      expect(pushTime(now, night, brussels, noon)).toEqual(now);
      expect(pushTime(at('2026-10-08T19:40:00Z'), night, brussels, noon)).toEqual(held);
    });

    it('holds one due as they began, or since', () => {
      const now = at('2026-10-08T19:35:00Z');
      for (const since of ['2026-10-08T19:30:00Z', '2026-10-08T19:33:00Z']) {
        expect(pushTime(now, night, brussels, at(since))).toEqual(held);
      }
      expect(pushTime(now, night, brussels, at('2026-10-08T19:29:59.999Z'))).toEqual(now);
    });

    it('still sends one that the quiet hours of the night before held', () => {
      // They ended meanwhile, so it was due before those of that evening.
      const now = at('2026-10-08T19:35:00Z');
      expect(pushTime(now, night, brussels, at('2026-10-08T05:30:00Z'))).toEqual(now);
    });

    it('counts from when they really begin when clocks change', () => {
      // From 02:30 on 29 March 2026, when 02:00 becomes 03:00: they begin at 03:00, 01:00 UTC.
      const early = { start: time('02:30'), end: time('07:30') };
      const before = at('2026-03-29T00:59:00Z');
      const now = at('2026-03-29T01:09:00Z');
      expect(pushTime(now, early, brussels, before)).toEqual(now);
      expect(pushTime(at('2026-03-29T01:10:00Z'), early, brussels, before)).toEqual(
        at('2026-03-29T05:30:00Z'),
      );
    });
  });

  it('sends one due as they end at once: they run up to their end', () => {
    expect(pushTime(at('2026-10-09T05:30:00Z'), night, brussels)).toEqual(
      at('2026-10-09T05:30:00Z'),
    );
  });

  it('holds one in quiet hours within a day, such as an afternoon nap', () => {
    const nap = { start: time('13:00'), end: time('15:00') };
    expect(pushTime(at('2026-10-08T11:30:00Z'), nap, brussels)).toEqual(at('2026-10-08T13:00:00Z'));
    expect(pushTime(at('2026-10-08T13:00:00Z'), nap, brussels)).toEqual(at('2026-10-08T13:00:00Z'));
  });

  it('reads them in the time zone of the household it comes from', () => {
    // 20:00 UTC is 22:00 in Brussels, quiet, and 21:00 in Lisbon, not yet.
    expect(pushTime(at('2026-10-08T20:00:00Z'), night, brussels)).toEqual(
      at('2026-10-09T05:30:00Z'),
    );
    expect(pushTime(at('2026-10-08T20:00:00Z'), night, 'Europe/Lisbon')).toEqual(
      at('2026-10-08T20:00:00Z'),
    );
  });

  it('ends them at 07:30 on the clock when clocks change that night', () => {
    // Clocks go back at 03:00 on 25 October 2026: 07:30 is then 06:30 UTC, not 05:30.
    expect(pushTime(at('2026-10-24T21:00:00Z'), night, brussels)).toEqual(
      at('2026-10-25T06:30:00Z'),
    );
    // And forward at 02:00 on 29 March 2026: 07:30 is then 05:30 UTC.
    expect(pushTime(at('2026-03-28T22:00:00Z'), night, brussels)).toEqual(
      at('2026-03-29T05:30:00Z'),
    );
  });

  it('ends them as late as the clock allows when the change skips their end', () => {
    // 01:00 to 02:30 on 29 March 2026, when 02:00 becomes 03:00: they end at 03:30, 01:30 UTC.
    const short = { start: time('01:00'), end: time('02:30') };
    expect(pushTime(at('2026-03-29T00:15:00Z'), short, brussels)).toEqual(
      at('2026-03-29T01:30:00Z'),
    );
  });

  it('ends them after the push was due in the hour clocks repeat', () => {
    // 02:00 to 02:45 on 25 October 2026, when 03:00 becomes 02:00 again. At 02:15 the second
    // time, 01:15 UTC, they end at 02:45 the second time, 01:45 UTC.
    const repeated = { start: time('02:00'), end: time('02:45') };
    expect(pushTime(at('2026-10-25T01:15:00Z'), repeated, brussels)).toEqual(
      at('2026-10-25T01:45:00Z'),
    );
    // At 02:15 the first time, 00:15 UTC, at 02:45 the first time.
    expect(pushTime(at('2026-10-25T00:15:00Z'), repeated, brussels)).toEqual(
      at('2026-10-25T00:45:00Z'),
    );
  });
});

describe('emailTime (ADR-0014 §5, clarification)', () => {
  it('sends what came since the last morning e-mail when quiet hours next end', () => {
    // 07:31 on Thursday and 23:00: on Friday at 07:30.
    expect(emailTime(at('2026-10-08T05:31:00Z'), night, brussels)).toEqual(
      at('2026-10-09T05:30:00Z'),
    );
    expect(emailTime(at('2026-10-08T21:00:00Z'), night, brussels)).toEqual(
      at('2026-10-09T05:30:00Z'),
    );
    // 03:00 on Friday: that morning.
    expect(emailTime(at('2026-10-09T01:00:00Z'), night, brussels)).toEqual(
      at('2026-10-09T05:30:00Z'),
    );
  });

  it('sends one made as they end in that e-mail', () => {
    expect(emailTime(at('2026-10-09T05:30:00Z'), night, brussels)).toEqual(
      at('2026-10-09T05:30:00Z'),
    );
  });

  it('comes when they end, whenever that is, such as after a night shift', () => {
    const day = { start: time('08:00'), end: time('15:00') };
    expect(emailTime(at('2026-10-08T14:00:00Z'), day, brussels)).toEqual(
      at('2026-10-09T13:00:00Z'),
    );
  });

  it('reads them in the time zone of the household it comes from', () => {
    // 06:00 UTC is 08:00 in Brussels, past 07:30, and 07:00 in Lisbon, not yet.
    expect(emailTime(at('2026-10-08T06:00:00Z'), night, brussels)).toEqual(
      at('2026-10-09T05:30:00Z'),
    );
    expect(emailTime(at('2026-10-08T06:00:00Z'), night, 'Europe/Lisbon')).toEqual(
      at('2026-10-08T06:30:00Z'),
    );
  });

  it('comes at 07:30 on the clock when clocks change that night', () => {
    expect(emailTime(at('2026-10-24T21:00:00Z'), night, brussels)).toEqual(
      at('2026-10-25T06:30:00Z'),
    );
    expect(emailTime(at('2026-03-28T22:00:00Z'), night, brussels)).toEqual(
      at('2026-03-29T05:30:00Z'),
    );
  });

  it('comes as late as the clock allows when the change skips their end', () => {
    const short = { start: time('01:00'), end: time('02:30') };
    expect(emailTime(at('2026-03-29T00:15:00Z'), short, brussels)).toEqual(
      at('2026-03-29T01:30:00Z'),
    );
  });

  it('comes the second time round in the hour clocks repeat', () => {
    const repeated = { start: time('02:00'), end: time('02:45') };
    expect(emailTime(at('2026-10-25T01:15:00Z'), repeated, brussels)).toEqual(
      at('2026-10-25T01:45:00Z'),
    );
    expect(emailTime(at('2026-10-25T00:15:00Z'), repeated, brussels)).toEqual(
      at('2026-10-25T00:45:00Z'),
    );
  });
});

describe('underCeiling (ADR-0014 §4, clarification)', () => {
  // Four pushes on Thursday 8 October in Brussels, and one late on the 7th.
  const sent = [
    at('2026-10-07T21:50:00Z'),
    at('2026-10-08T06:00:00Z'),
    at('2026-10-08T08:00:00Z'),
    at('2026-10-08T12:00:00Z'),
    at('2026-10-08T15:00:00Z'),
  ];

  it('lets a fifth push through on a day, and no sixth', () => {
    expect(underCeiling(sent, at('2026-10-08T16:00:00Z'), brussels)).toBe(true);
    const fifth = [...sent, at('2026-10-08T16:00:00Z')];
    expect(underCeiling(fifth, at('2026-10-08T17:00:00Z'), brussels)).toBe(false);
  });

  it('leaves room for the reminders still to come that day (ADR-0014 §4, clarification)', () => {
    const now = at('2026-10-08T16:00:00Z');
    const tonight = at('2026-10-08T19:29:00Z');
    // Four went out today: a fifth would take the reminder's place.
    expect(underCeiling(sent, now, brussels, [tonight])).toBe(false);
    expect(underCeiling(sent.slice(0, -1), now, brussels, [tonight])).toBe(true);
    // Midnight in Brussels, so tomorrow's.
    expect(underCeiling(sent, now, brussels, [at('2026-10-08T22:00:00Z')])).toBe(true);
  });

  it('leaves room until the day ends, also when clocks change', () => {
    const four = (day: string) => [6, 7, 8, 9].map((hour) => at(`${day}T0${String(hour)}:00:00Z`));
    // 23:30 on 25 October 2026 in Brussels, a day of 25 hours.
    expect(
      underCeiling(four('2026-10-25'), at('2026-10-25T12:00:00Z'), brussels, [
        at('2026-10-25T22:30:00Z'),
      ]),
    ).toBe(false);
    // 00:10 on 30 March, after a day of 23 hours: the next day's.
    expect(
      underCeiling(four('2026-03-29'), at('2026-03-29T12:00:00Z'), brussels, [
        at('2026-03-29T22:10:00Z'),
      ]),
    ).toBe(true);
  });

  it('counts the calendar day in the zone of the household the push comes from', () => {
    const fifth = [...sent, at('2026-10-08T16:00:00Z')];
    // 22:30 UTC is the 9th in Brussels: a new day.
    expect(underCeiling(fifth, at('2026-10-08T22:30:00Z'), brussels)).toBe(true);
    // 21:50 UTC on the 7th is still the 7th in Lisbon, so the 8th there has had five.
    expect(underCeiling(fifth, at('2026-10-08T22:30:00Z'), 'Europe/Lisbon')).toBe(false);
  });

  it('starts each day at its midnight, also when clocks change', () => {
    // 25 October 2026 begins at 22:00 UTC on the 24th in Brussels, and lasts 25 hours.
    const day = Array.from({ length: 5 }, (_, i) => at(`2026-10-24T22:0${String(i)}:00Z`));
    expect(underCeiling(day, at('2026-10-25T22:59:00Z'), brussels)).toBe(false);
    expect(underCeiling(day, at('2026-10-25T23:00:00Z'), brussels)).toBe(true);
  });
});

describe('isTooLate (ADR-0014 §4, clarification)', () => {
  it('drops a push a day after its notification', () => {
    const notified = at('2026-10-08T10:00:00Z');
    expect(isTooLate(notified, at('2026-10-09T09:59:00Z'))).toBe(false);
    expect(isTooLate(notified, at('2026-10-09T10:00:00Z'))).toBe(true);
  });
});

describe('isSummarised (ADR-0014 §2, clarification)', () => {
  const published = at('2026-10-08T10:00:00Z');
  const [before, after] = [at('2026-10-08T09:59:00Z'), at('2026-10-08T10:01:00Z')];
  it('is for a plan published once the member had chosen it, for a day', () => {
    expect(isSummarised(published, before, after)).toBe(true);
    expect(isSummarised(published, published, after)).toBe(true);
    expect(isSummarised(published, after, after)).toBe(false);
    expect(isSummarised(published, before, at('2026-10-09T09:59:00Z'))).toBe(true);
    expect(isSummarised(published, before, at('2026-10-09T10:00:00Z'))).toBe(false);
  });
});

describe('readyAt (ADR-0014 §4, §5, clarifications)', () => {
  const made = at('2026-10-13T05:27:00Z');
  it('is when the 5 minutes of a changed plan are over', () => {
    expect(readyAt('plan.changed', made)).toEqual(at('2026-10-13T05:32:00Z'));
  });
  it('is when the hour of what waits for approval is over', () => {
    expect(readyAt('completion.waiting', made)).toEqual(at('2026-10-13T06:27:00Z'));
  });
  it('is at once for any other notification', () => {
    expect(readyAt('swap.proposed', made)).toEqual(made);
    expect(readyAt('plan.published', made)).toEqual(made);
  });
});

describe('channelsFor (ADR-0014 §3, §5)', () => {
  const adult: Reach = { choice: 'push', child: false, hasPush: true, emailFallback: true };

  it('pushes or e-mails as the member chose', () => {
    expect(channelsFor('plan.published', adult)).toEqual({ push: true, email: false });
    const both = { ...adult, choice: 'push-and-email' as const };
    expect(channelsFor('plan.published', both)).toEqual({ push: true, email: true });
    const email = { ...adult, choice: 'email' as const };
    expect(channelsFor('plan.drafted', email)).toEqual({ push: false, email: true });
    const app = { ...adult, choice: 'app' as const };
    expect(channelsFor('plan.published', app)).toEqual({ push: false, email: false });
  });

  it('e-mails a member without push instead, for a row that falls back, unless they turned it off', () => {
    const without = { ...adult, hasPush: false };
    expect(channelsFor('plan.published', without)).toEqual({ push: false, email: true });
    // A draft ready for review has no e-mail in the catalogue (§2).
    expect(channelsFor('plan.drafted', without)).toEqual({ push: false, email: false });
    // Nor has a member who turned 18.
    expect(channelsFor('member.came-of-age', without)).toEqual({ push: false, email: false });
    expect(channelsFor('completion.waiting', without)).toEqual({ push: false, email: false });
    // Being named head falls back, as the catalogue says.
    expect(channelsFor('head.named', without)).toEqual({ push: false, email: true });
    expect(channelsFor('reminder.due', without)).toEqual({ push: false, email: true });
    // A kind the member doesn't choose has the catalogue's channels, so nothing to fall back to.
    expect(channelsFor('membership.ended', without)).toEqual({ push: false, email: false });
    expect(channelsFor('plan.published', { ...without, emailFallback: false })).toEqual({
      push: false,
      email: false,
    });
  });

  it('never e-mails a child (ADR-0014 §3, ADR-0012 §7)', () => {
    const child = { ...adult, child: true };
    expect(channelsFor('plan.published', { ...child, choice: 'push-and-email' })).toEqual({
      push: true,
      email: false,
    });
    expect(channelsFor('plan.published', { ...child, choice: 'email' })).toEqual({
      push: false,
      email: false,
    });
    expect(channelsFor('plan.published', { ...child, hasPush: false })).toEqual({
      push: false,
      email: false,
    });
  });
});

describe('reminderTime (ADR-0014 §4, clarification)', () => {
  it('is when the window opens, outside quiet hours', () => {
    expect(reminderTime(at('2026-10-13T16:00:00Z'), night, brussels)).toEqual(
      at('2026-10-13T16:00:00Z'),
    );
    // 07:30, as they end.
    expect(reminderTime(at('2026-10-13T05:30:00Z'), night, brussels)).toEqual(
      at('2026-10-13T05:30:00Z'),
    );
  });

  it('is the last minute before quiet hours for a window that opens in them, across midnight', () => {
    // 22:00, and 05:00 the next day: 21:29.
    expect(reminderTime(at('2026-10-13T20:00:00Z'), night, brussels)).toEqual(
      at('2026-10-13T19:29:00Z'),
    );
    expect(reminderTime(at('2026-10-14T03:00:00Z'), night, brussels)).toEqual(
      at('2026-10-13T19:29:00Z'),
    );
    const nap = { start: time('13:00'), end: time('15:00') };
    expect(reminderTime(at('2026-10-13T12:00:00Z'), nap, brussels)).toEqual(
      at('2026-10-13T10:59:00Z'),
    );
  });

  it('comes before quiet hours whose beginning a daylight-saving change skips', () => {
    // Clocks go from 02:00 to 03:00 on 29 March 2026; the window opens at 05:00.
    const late = { start: time('02:30'), end: time('07:30') };
    expect(reminderTime(at('2026-03-29T03:00:00Z'), late, brussels)).toEqual(
      at('2026-03-29T00:29:00Z'),
    );
  });
});
