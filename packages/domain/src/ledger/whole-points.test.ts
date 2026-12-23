import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { wholePoints } from './whole-points';

// Balances in whole points (ADR-0002 §6, clarification).

describe('wholePoints', () => {
  it('rounds to the nearest point, and a half away from 0', () => {
    expect([20.4, 20.5, -20.4, -20.5].map(wholePoints)).toEqual([20, 21, -20, -21]);
  });

  it('is a plain 0 just below 0', () => {
    expect(wholePoints(-0.3)).toBe(0);
    expect(wholePoints(-0)).toBe(0);
  });

  it('makes a change and its opposite look alike', async () => {
    await fc.assert(
      fc.property(fc.double({ min: -1e6, max: 1e6, noNaN: true }), (value) => {
        expect(wholePoints(-value) + wholePoints(value)).toBe(0);
      }),
    );
  });
});
