import { describe, expect, it } from 'vitest';
import { countries } from '../households/countries';
import { hasConsentAgeOn } from './consent-age';

// The age from which a child's account is their own (ADR-0010 §9), on fixed dates (TEST-2).

const date = (text: string) => Temporal.PlainDate.from(text);
const today = date('2026-10-08');
/** Whether someone who turns `age` today has reached it in `codes`. */
const reached = (age: number, ...codes: [string, ...string[]]) =>
  hasConsentAgeOn(today.subtract({ years: age }), today, codes);

describe('hasConsentAgeOn (ADR-0010 §9)', () => {
  it('is 13 in Belgium, 15 in France and 16 in the Netherlands', () => {
    expect([reached(12, 'BE'), reached(13, 'BE')]).toEqual([false, true]);
    expect([reached(14, 'FR'), reached(15, 'FR')]).toEqual([false, true]);
    expect([reached(15, 'NL'), reached(16, 'NL')]).toEqual([false, true]);
  });

  it('is reached on the birthday, not the day before', () => {
    expect(hasConsentAgeOn(date('2013-10-09'), today, ['BE'])).toBe(false);
    expect(hasConsentAgeOn(date('2013-10-08'), today, ['BE'])).toBe(true);
  });

  it('is the highest for a child with households in several countries', () => {
    expect(reached(13, 'BE', 'FR')).toBe(false);
    expect(reached(15, 'FR', 'BE')).toBe(true);
    expect(reached(15, 'BE', 'NL', 'FR')).toBe(false);
  });

  it('is from 13 to 16 in every country, and 16 where none is known (GDPR, article 8)', () => {
    for (const country of countries) {
      expect(reached(12, country), country).toBe(false);
      expect(reached(16, country), country).toBe(true);
    }
    expect([reached(15, 'XX'), reached(16, 'XX')]).toEqual([false, true]);
  });
});
