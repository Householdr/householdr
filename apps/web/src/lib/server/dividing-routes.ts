/**
 * The routes in a household that are only about dividing its tasks: in a household of one, they lead
 * to its page instead (ADR-0036 §2).
 */
export const dividingRoutes = new Set([
  '/households/[household]/balances',
  '/households/[household]/balances/[member]',
  '/households/[household]/shares',
  '/households/[household]/comparisons',
  '/households/[household]/comparisons/first',
  // A weekly pattern, which counts only beside someone else.
  '/households/[household]/availability/[member]',
]);
