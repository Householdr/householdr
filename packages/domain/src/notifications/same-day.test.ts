import { describe, expect, it } from 'vitest';
import { mayNeedSameDay, sameDayTasks, type NotifiedTask } from './same-day';

// Which notifications can't wait for the next morning e-mail (ADR-0014 §5, clarification). Fixed
// dates in Brussels, two hours ahead of UTC (TEST-2).

const at = (text: string) => Temporal.Instant.from(text);
/** Monday 12 October 2026, 10:00, with the next morning e-mail on Tuesday at 07:30. */
const until = {
  now: at('2026-10-12T08:00:00Z'),
  morning: at('2026-10-13T05:30:00Z'),
  quiet: { start: Temporal.PlainTime.from('21:30'), end: Temporal.PlainTime.from('07:30') },
  timeZone: 'Europe/Brussels',
  away: [] as { from: Temporal.PlainDate; to: Temporal.PlainDate }[],
};
const fixed = (start: string, end: string): NotifiedTask => ({
  closes: at(end),
  setTimes: { start: at(start), end: at(end) },
});
const anyTime = (closes: string): NotifiedTask => ({ closes: at(closes), setTimes: null });

describe('mayNeedSameDay (ADR-0014 §5, clarification)', () => {
  it('is for a swap proposed and the kinds that may give a fixed task', () => {
    for (const kind of [
      'swap.proposed',
      'swap.accepted',
      'plan.published',
      'plan.changed',
    ] as const) {
      expect(mayNeedSameDay(kind)).toBe(true);
    }
    for (const kind of [
      'swap.declined',
      'swap.closed',
      'plan.drafted',
      'head.named',
      'head.proposed',
      'membership.ended',
      'guardianship.ended',
      'member.came-of-age',
      'completion.waiting',
      'reminder.due',
    ] as const) {
      expect(mayNeedSameDay(kind)).toBe(false);
      expect(
        sameDayTasks(kind, [fixed('2026-10-12T15:00:00Z', '2026-10-12T17:00:00Z')], until),
      ).toEqual([]);
    }
  });
});

describe('sameDayTasks for a swap proposed', () => {
  it('gives the tasks that close by the next morning e-mail, at set times or not', () => {
    const tonight = fixed('2026-10-12T15:00:00Z', '2026-10-12T17:00:00Z');
    const midnight = anyTime('2026-10-12T22:00:00Z');
    // Closed as that e-mail comes, at 07:30.
    const asItComes = anyTime('2026-10-13T05:30:00Z');
    const later = fixed('2026-10-12T15:00:00Z', '2026-10-13T05:31:00Z');
    expect(sameDayTasks('swap.proposed', [tonight, midnight, asItComes, later], until)).toEqual([
      tonight,
      midnight,
      asItComes,
    ]);
  });

  it('leaves out one that closed already', () => {
    expect(sameDayTasks('swap.proposed', [anyTime('2026-10-12T08:00:00Z')], until)).toEqual([]);
  });
});

describe('sameDayTasks for a plan change', () => {
  it('gives the fixed tasks whose first reminder is due before the next morning e-mail', () => {
    const tonight = fixed('2026-10-12T15:00:00Z', '2026-10-12T17:00:00Z');
    // Opened at 09:00, and still open.
    const open = fixed('2026-10-12T07:00:00Z', '2026-10-12T17:00:00Z');
    // Opens at 06:00 tomorrow, in quiet hours, so its reminder comes tonight at 21:29.
    const early = fixed('2026-10-13T04:00:00Z', '2026-10-13T17:00:00Z');
    // Opens as that e-mail comes, which is before its reminder no more.
    const asItComes = fixed('2026-10-13T05:30:00Z', '2026-10-13T17:00:00Z');
    for (const kind of ['plan.published', 'plan.changed', 'swap.accepted'] as const) {
      expect(sameDayTasks(kind, [tonight, open, early, asItComes], until)).toEqual([
        tonight,
        open,
        early,
      ]);
    }
  });

  it('leaves out a task at no set times, and one whose window has closed', () => {
    const closed = fixed('2026-10-12T06:00:00Z', '2026-10-12T08:00:00Z');
    expect(sameDayTasks('plan.changed', [anyTime('2026-10-12T22:00:00Z'), closed], until)).toEqual(
      [],
    );
  });

  it('leaves out one whose reminder would come while the household is away (ADR-0005 §5)', () => {
    const day = (text: string) => Temporal.PlainDate.from(text);
    // Decided on Monday at 23:30, with quiet hours from 01:00 to 08:00. The task opens on Tuesday
    // at 05:00, so its reminder comes at 00:59 on Tuesday.
    const late = {
      ...until,
      now: at('2026-10-12T21:30:00Z'),
      morning: at('2026-10-13T06:00:00Z'),
      quiet: { start: Temporal.PlainTime.from('01:00'), end: Temporal.PlainTime.from('08:00') },
    };
    const early = fixed('2026-10-13T03:00:00Z', '2026-10-13T17:00:00Z');
    const awayOn = (from: string, to: string) => [{ from: day(from), to: day(to) }];
    const needs = (away: typeof until.away) =>
      sameDayTasks('plan.changed', [early], { ...late, away });
    expect(needs([])).toEqual([early]);
    expect(needs(awayOn('2026-10-13', '2026-10-20'))).toEqual([]);
    expect(needs(awayOn('2026-10-10', '2026-10-12'))).toEqual([early]);
    // One due already would come now, on Monday.
    const open = fixed('2026-10-12T16:00:00Z', '2026-10-13T17:00:00Z');
    expect(
      sameDayTasks('plan.changed', [open], { ...late, away: awayOn('2026-10-12', '2026-10-12') }),
    ).toEqual([]);
  });
});
