/**
 * A balance or its change of `value` points in whole points, as members see them (ADR-0002 §6,
 * clarification): a half is rounded away from 0, so a change and its opposite look alike.
 */
export function wholePoints(value: number): number {
  // Adding 0 makes -0, of a value just below 0, plain 0.
  return Math.sign(value) * Math.round(Math.abs(value)) + 0;
}
