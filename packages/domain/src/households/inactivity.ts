/**
 * The days that count on `today` for an account nobody uses, or a household nobody opens (ADR-0012
 * §5, clarifications).
 */
export const inactivityDays = (today: Temporal.PlainDate) => ({
  /**
   * What was last used on this day, 24 months ago, or before is inactive. What was last used on 29
   * February is so from 1 March, as that year has no such day.
   */
  inactiveSince: today.subtract({ months: 24 }),
  /**
   * The day a warning that is sent today says it is deleted: the first one after 30 whole days,
   * whatever the hour it was sent.
   */
  deletionDay: today.add({ days: 31 }),
  /** A warning queued on this day, a week ago, or before, and still not sent, is queued again. */
  warnAgainSince: today.subtract({ days: 7 }),
});
