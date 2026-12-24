import { households, members } from '@householdr/db';
import { hasConsentAgeOn, householdDate } from '@householdr/domain';
import type { Clock } from '../ports';

/** What tells whether a child with only a profile has the consent age. */
export const consentAgeColumns = {
  birthDate: members.birthDate,
  country: households.country,
  timeZone: households.timeZone,
};

/**
 * Whether a child has the consent age in their household, by its country and its date (ADR-0010 §9).
 * A child with only a profile is in no other household as far as the app knows, so no other country
 * counts.
 */
export function hasConsentAge(
  clock: Clock,
  child: { birthDate: string | null; country: string; timeZone: string },
): boolean {
  if (child.birthDate === null) throw new Error('A child has a birth date.');
  const today = householdDate(clock.now(), child.timeZone);
  return hasConsentAgeOn(Temporal.PlainDate.from(child.birthDate), today, child.country);
}
