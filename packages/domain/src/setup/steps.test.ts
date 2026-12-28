import { describe, expect, it } from 'vitest';
import { reachedAfter, resumeAt, stepBefore } from './steps';

const without = { calendar: false, alone: false };
const withCalendar = { calendar: true, alone: false };

describe('the steps of setting up (ADR-0007 §2)', () => {
  it('move on from the one setup is at to the one right after it', () => {
    expect(reachedAfter(2, 2, withCalendar)).toBe(3);
    expect(reachedAfter(5, 5, withCalendar)).toBe(6);
    expect(reachedAfter(6, 6, withCalendar)).toBe(7);
    // Step 5 isn't finished by passing over it, so a task that follows a calendar brings it back.
    expect(reachedAfter(4, 3, without)).toBe(5);
    expect(reachedAfter(6, 5, without)).toBe(7);
  });

  it('stay where they are when a head goes on from any other', () => {
    for (const step of [4, 5, 6] as const) expect(reachedAfter(step, 2, withCalendar)).toBe(2);
    for (const step of [2, 5, 6] as const) expect(reachedAfter(step, 3, withCalendar)).toBe(3);
    for (const step of [2, 4, 5] as const) expect(reachedAfter(step, 7, withCalendar)).toBe(7);
    expect(reachedAfter(6, 5, withCalendar)).toBe(5);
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

  it('pass over who does what for someone alone, until someone joins (ADR-0036 §2)', () => {
    const alone = { calendar: true, alone: true };
    expect(reachedAfter(5, 5, alone)).toBe(6);
    expect(resumeAt(6, alone)).toBe(7);
    expect(stepBefore(7, alone)).toBe(5);
    expect(resumeAt(5, { calendar: false, alone: true })).toBe(7);
    expect(resumeAt(6, withCalendar)).toBe(6);
  });
});
