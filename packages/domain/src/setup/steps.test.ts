import { describe, expect, it } from 'vitest';
import { resumeAt, stepAfter, stepBefore } from './steps';

const without = { calendar: false };
const withCalendar = { calendar: true };

describe('the steps of setting up (ADR-0007 §2)', () => {
  it('follow one another, step 5 only with a task that follows an outside calendar', () => {
    expect(([2, 4, 5, 6] as const).map((step) => stepAfter(step, withCalendar))).toEqual([
      3, 5, 6, 7,
    ]);
    expect(stepAfter(4, without)).toBe(6);
  });

  it('lead back the same way, never to the first, which created the household', () => {
    expect(([2, 3, 4, 5, 6, 7] as const).map((step) => stepBefore(step, withCalendar))).toEqual([
      undefined,
      2,
      3,
      4,
      5,
      6,
    ]);
    expect(stepBefore(6, without)).toBe(4);
  });

  it('resume at the first one not finished, unless it is passed over', () => {
    expect(([2, 3, 5, 6, 7] as const).map((step) => resumeAt(step, withCalendar))).toEqual([
      2, 3, 5, 6, 7,
    ]);
    expect(resumeAt(5, without)).toBe(6);
  });
});
