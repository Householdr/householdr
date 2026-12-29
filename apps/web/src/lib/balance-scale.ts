/** The points that fill a bar when no balance is larger: an hour of average work (ADR-0049 §5). */
const leastFull = 60;

/** From the middle of a balance's bar to either end, in the units of its drawing. */
export const halfBar = 100;

/**
 * The points a full bar stands for, to either side (ADR-0049 §5): the largest of the `balances`
 * that get a bar, ahead or behind, but at least an hour of average work, so that a small difference
 * looks small.
 */
export const fullBar = (balances: number[]) =>
  Math.max(leastFull, ...balances.map((balance) => Math.abs(balance)));

/**
 * What is filled of the bar of a `balance`, where `full` points fill one side: from where, and how
 * much. Ahead goes on from the middle, behind goes back from it, and 0 fills nothing.
 */
export function filledBar(balance: number, full: number) {
  const width = (Math.abs(balance) / full) * halfBar;
  return { x: balance < 0 ? halfBar - width : halfBar, width };
}
