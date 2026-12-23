import type { Place } from './daily-ceiling';

/** The place in the daily ceiling of a push or same-day e-mail that is to go out, in a test. */
export function placeOf(prepared: { place: Place } | null): Place {
  if (!prepared) throw new Error('Nothing is to go out.');
  return prepared.place;
}
