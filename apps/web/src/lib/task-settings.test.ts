import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { burdenBriefly, whenBriefly, whoBriefly } from './task-settings';

// What the folded settings on a task's page are set to (ADR-0049 §4). Invented data (TEST-8).

beforeAll(() => vi.useFakeTimers({ now: new Date('2026-10-08T08:00:00Z') }));
afterAll(() => vi.useRealTimers());

describe('whenBriefly', () => {
  const weekly = {
    frequency: 'weekly',
    start: '2026-11-28',
    when: 'week',
    fromDay: '-1',
    fromTime: '19:00',
    toDay: '0',
    toTime: '07:00',
  };

  it.each([
    [{}, 'Any time that week, first on 28 November'],
    [
      { when: 'set' },
      'From the day before at 19:00 to the day itself at 07:00, first on 28 November',
    ],
    [{ when: 'set', toTime: '' }, 'At set times, first on 28 November'],
    [{ start: '' }, 'Any time that week'],
    // Each time is for its own day (ADR-0038 §1).
    [{ frequency: 'daily' }, 'Any time that day, first on 28 November'],
    // Their first times are the rules', the other task's, or all there is to say. They can come
    // several times a week too.
    [{ frequency: 'advanced' }, 'Without set times'],
    [{ frequency: 'shared' }, 'Without set times'],
    [{ frequency: 'since-last-done', when: 'set' }, 'First on 28 November'],
    [{ frequency: 'since-last-done', start: '' }, ''],
  ])('says %j', (changed, said) => {
    expect(whenBriefly({ ...weekly, ...changed }, 'en-BE')).toBe(said);
  });
});

describe('whoBriefly', () => {
  const members = [
    { id: '1', name: 'Jonas' },
    { id: '2', name: 'Lou' },
    { id: '3', name: 'Kim' },
  ];
  const linkable = [{ id: '9', name: 'Bins in' }];
  const anyone = { minimumAge: '', constraints: {}, linkedTo: '' };

  it.each([
    [{}, 'Everyone'],
    [{ minimumAge: '10' }, 'Everyone, from 10 years old'],
    [{ constraints: { 1: 'bound', 2: 'excluded' } }, 'Always Jonas, never Lou'],
    [{ constraints: { 1: 'excluded', 2: 'excluded', 3: '' } }, 'Everyone, never Jonas and Lou'],
    [
      { minimumAge: '10', constraints: { 2: 'allowed' } },
      'Everyone, from 10 years old, also Lou below that age',
    ],
    [{ linkedTo: '9' }, 'Everyone, then also Bins in'],
    // Refused, with its own error.
    [{ minimumAge: 'twelve' }, 'Everyone'],
  ])('says %j', (changed, said) => {
    expect(whoBriefly({ ...anyone, ...changed }, members, linkable, 'en-BE')).toBe(said);
  });
});

describe('burdenBriefly', () => {
  it.each([
    ['1', 'Average (1)'],
    ['1,5', 'Harder than average (1,5)'],
    ['0.5', 'Easier than average (0,5)'],
    ['', ''],
    ['abc', 'abc'],
  ])('says “%s”', (typed, said) => {
    expect(burdenBriefly(typed, 'en-BE')).toBe(said);
  });
});
