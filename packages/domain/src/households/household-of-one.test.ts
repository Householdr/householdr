import { describe, expect, it } from 'vitest';
import { isHouseholdOfOne } from './household-of-one';

describe('a household of one (ADR-0036 §1)', () => {
  it.each([
    [1, true],
    [2, false],
    [5, false],
    // Everyone left: there is nobody to leave anything out for.
    [0, false],
  ])('with %i members: %s', (members, expected) => {
    expect(isHouseholdOfOne(members)).toBe(expected);
  });
});
