import type { Clock } from '@householdr/application';
import { deleteForgottenCounts as deleteCounts, type Database } from '@householdr/db';

/**
 * Deletes the rate-limit counters whose window ended, and returns how many (ADR-0012 §5,
 * clarification). Runs twice harmlessly.
 */
export const deleteForgottenCounts = ({ db, clock }: { db: Database; clock: Clock }) =>
  deleteCounts(db, clock.now());
