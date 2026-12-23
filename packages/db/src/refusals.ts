/**
 * Whether `error`, or what caused it, is the database refusing a row for `constraint`: a unique
 * index or a check. A race that the database settles can then be answered as the outcome it is.
 */
export function refusedBy(error: unknown, constraint: string): boolean {
  let at = error;
  while (typeof at === 'object' && at !== null) {
    if ('constraint' in at && at.constraint === constraint) return true;
    at = 'cause' in at ? at.cause : undefined;
  }
  return false;
}
