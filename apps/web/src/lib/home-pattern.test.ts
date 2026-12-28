import { describe, expect, it } from 'vitest';
import { patternWords, timeHereWords, timesFor } from './home-pattern';

// When a member is usually here, in words (ADR-0005 §2, clarification).

describe('patternWords', () => {
  const days = { kind: 'days', days: [4, 1], from: '08:00', to: '20:00' } as const;
  const say = (pattern: Parameters<typeof patternWords>[0]) => patternWords(pattern, 'en-BE');

  it('says each shape', () => {
    const span = { fromDay: 5, from: '18:00', toDay: 7, to: '19:30' };
    expect(say({ kind: 'week', ...span })).toBe('Every week, from Friday 18:00 to Sunday 19:30.');
    expect(say({ kind: 'fortnight', ...span })).toBe(
      'Every other week, from Friday 18:00 to Sunday 19:30.',
    );
    expect(say({ ...days, days: [4, 1] })).toBe(
      'Every week on Monday and Thursday, from 08:00 to 20:00.',
    );
  });

  it('says when someone stays overnight, or all day', () => {
    expect(say({ ...days, days: [1], from: '20:00', to: '08:00' })).toBe(
      'Every week on Monday, from 20:00 to 08:00 the next day.',
    );
    expect(say({ ...days, days: [1], from: '00:00', to: '00:00' })).toBe(
      'Every week on Monday, all day.',
    );
  });
});

describe('timesFor', () => {
  const evenings = { from: '18:00', to: '18:00' };
  const midnights = { from: '00:00', to: '00:00' };

  it('starts the same days every week on whole days, and the other shapes on evenings', () => {
    expect(timesFor('days', evenings)).toEqual(midnights);
    for (const kind of ['week', 'fortnight']) {
      expect(timesFor(kind, midnights)).toEqual(evenings);
      expect(timesFor(kind, evenings)).toEqual(evenings);
    }
  });

  it('keeps times that were changed', () => {
    for (const times of [
      { from: '18:00', to: '17:00' },
      { from: '00:00', to: '18:00' },
    ]) {
      for (const kind of ['days', 'week', 'fortnight'])
        expect(timesFor(kind, times)).toEqual(times);
    }
  });
});

describe('timeHereWords', () => {
  it('says from when to when, in the household’s time zone', () => {
    const time = {
      start: Date.parse('2026-10-09T16:00:00Z'),
      end: Date.parse('2026-10-11T16:00:00Z'),
      timeZone: 'Europe/Brussels',
    };
    const words = timeHereWords(time, 'en-BE');
    expect(words).toMatch(/Friday.*9 October.*18:00.*Sunday.*11 October.*18:00/);
  });
});
