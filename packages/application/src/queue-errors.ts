import type { FailedJob } from '@householdr/db';
import type { Clock, Logger } from './ports';

/**
 * Logs the job queue's errors (CODE-3). What a job's handler throws is logged each time, with the
 * job's queue and ID: the job itself keeps only a code. An error outside any job is logged at once,
 * and the same one at most once a minute after that, as every queue's worker reports one every two
 * seconds while the database is away.
 */
export function logQueueErrors({ logger, clock }: { logger: Logger; clock: Clock }) {
  const logged = new Map<string, Temporal.Instant>();
  return (error: Error, job?: FailedJob) => {
    if (job) {
      logger.error('job.failed', { queue: job.queue, job: job.id }, error);
      return;
    }
    const minuteAgo = clock.now().subtract({ minutes: 1 });
    // What was logged longer ago may be logged again, and needs no keeping.
    for (const [key, at] of logged) {
      if (Temporal.Instant.compare(at, minuteAgo) <= 0) logged.delete(key);
    }
    // A message can leave out what went wrong, as when every address of the database fails.
    const same = `${error.message}\n${'code' in error ? String(error.code) : ''}`;
    if (logged.has(same)) return;
    logged.set(same, clock.now());
    logger.error('queue.failed', {}, error);
  };
}
