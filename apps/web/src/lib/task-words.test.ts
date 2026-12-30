import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { howOften, howOftenBriefly, oneOffWhen, windowWords } from './task-words';

// How the list of tasks says a task (ADR-0049 §4). Invented data (TEST-8).

beforeAll(() => vi.useFakeTimers({ now: new Date('2026-10-08T08:00:00Z') }));
afterAll(() => vi.useRealTimers());

/** The range's dash and spaces differ between versions of the browser's own data. */
const plain = (text: string) => text.replace(/\s*–\s*/u, '–');

describe('howOftenBriefly', () => {
  it.each([
    [{ count: 1, unit: 'days' }, 'About every day'],
    [{ count: 3, unit: 'days' }, 'About every 3 days'],
    [{ count: 1, unit: 'weeks' }, 'About every week'],
    [{ count: 2, unit: 'weeks' }, 'About every 2 weeks'],
    [{ count: 1, unit: 'months' }, 'About every month'],
    [{ count: 6, unit: 'months' }, 'About every 6 months'],
  ] as const)('leaves out that %j is counted from the last time', (every, said) => {
    const task = { frequency: 'since-last-done', every } as const;
    expect(howOftenBriefly(task, 'en-BE')).toBe(said);
    expect(howOften(task, 'en-BE')).toBe(`${said}, counted from when it was last done`);
  });

  it('says anything else as ever', () => {
    const task = { frequency: 'weekly', start: '2026-10-08', window: {} } as const;
    expect(howOftenBriefly(task, 'en-BE')).toBe(howOften(task, 'en-BE'));
    expect(howOftenBriefly({ frequency: 'daily' }, 'en-BE')).toBe('Every day');
  });
});

describe('oneOffWhen (ADR-0004 §4)', () => {
  it.each([
    [{ date: '2026-10-14' }, 'In the week of 14 October'],
    [{ date: '2026-10-14', deadline: '2026-10-18' }, '14–18 October'],
    [{ date: '2027-10-01' }, 'In the week of 1 October 2027'],
    [{ date: '2026-10-01', notPlanned: true }, 'Not planned. It needs a new day.'],
  ])('says when %j can be done', (oneOff, said) => {
    expect(plain(oneOffWhen(oneOff, 'en-BE'))).toBe(said);
  });
});

describe('windowWords (ADR-0004 §4)', () => {
  it.each([
    [-1, 0, 'From the day before at 17:00 to the day itself at 18:00'],
    [0, 0, 'On the day itself, from 17:00 to 18:00'],
    [1, 1, 'On the day after, from 17:00 to 18:00'],
    [-2, -2, '2 days before, from 17:00 to 18:00'],
  ])('says from day %i to day %i, a day that is the same once', (from, to, said) => {
    const window = {
      from: { dayOffset: from, time: '17:00' },
      to: { dayOffset: to, time: '18:00' },
    };
    expect(windowWords(window)).toBe(said);
  });
});
