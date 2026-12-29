import { describe, expect, it } from 'vitest';
import { initialsOf } from './initials';

describe('the initials on an avatar (ADR-0048 §2)', () => {
  it.each([
    ['Robin', 'R'],
    ['robin peeters', 'RP'],
    ['Alex van den Berg', 'AB'],
    ['  Mia   Claes ', 'MC'],
    ['élodie Østby', 'ÉØ'],
    ['👩‍👧 Thuis', '👩‍👧T'],
    ['(Bob) Peeters', 'BP'],
    ['“Mia” - Claes', 'MC'],
    ['🇧🇪 2de', '🇧🇪2'],
    ['', ''],
  ])('are those of the first and last word of “%s”', (name, initials) => {
    expect(initialsOf(name, 'nl-BE')).toBe(initials);
  });

  it('are written as the language writes capitals', () => {
    expect(initialsOf('irem', 'tr')).toBe('İ');
  });
});
