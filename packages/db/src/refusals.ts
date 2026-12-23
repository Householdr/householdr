/**
 * Whether `error`, or what caused it, is the database refusing a row for `constraint`: a unique
 * index or a check. A race that the database settles can then be answered as the outcome it is.
 */
export function refusedBy(error: unknown, constraint: string): boolean {
  return causedBy(error, (at) => 'constraint' in at && at.constraint === constraint);
}

/** A deadlock, a transaction that can't be put in order with others, and a lock not got in time. */
const passing: readonly unknown[] = ['40P01', '40001', '55P03'];

/**
 * Whether `error`, or what caused it, is the database giving up a transaction for others that run
 * at the same time: made again, it may go through.
 */
export function passes(error: unknown): boolean {
  return causedBy(error, (at) => 'code' in at && passing.includes(at.code));
}

/** Whether `is` holds for `error` or for what caused it. */
function causedBy(error: unknown, is: (at: object) => boolean): boolean {
  let at = error;
  while (typeof at === 'object' && at !== null) {
    if (is(at)) return true;
    at = 'cause' in at ? at.cause : undefined;
  }
  return false;
}
