/** Whole days since `then`, so the page needs no time zone. */
export const daysSince = (now: Temporal.Instant, then: Temporal.Instant) =>
  Math.floor(now.since(then).total('hours') / 24);
