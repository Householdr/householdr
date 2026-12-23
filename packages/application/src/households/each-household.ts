import type { Logger } from '../ports';

/**
 * Does `work` for each of `households` in turn, for the worker's ticks (ADR-0008 §10). One
 * household's error is logged as `event`, by the household's ID, and doesn't keep the others from
 * their turn (CODE-3). Once all had theirs, it fails if any did, so that the tick's job is still
 * marked as failed; that error says only how many.
 */
export async function eachHousehold(
  households: readonly string[],
  { logger, event }: { logger: Logger; event: string },
  work: (household: string) => Promise<void>,
) {
  let failed = 0;
  for (const household of households) {
    try {
      await work(household);
    } catch (error) {
      failed++;
      logger.error(event, { household }, error);
    }
  }
  if (failed > 0) {
    throw new Error(`${event}: ${String(failed)} of ${String(households.length)} households`);
  }
}
