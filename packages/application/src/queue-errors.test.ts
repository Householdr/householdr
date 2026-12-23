import { expect, it } from 'vitest';
import { logQueueErrors } from './queue-errors';
import { settableClock } from './testing';

it('logs each error of the queue at once, and the same one once a minute (CODE-3)', () => {
  const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
  const logged: unknown[] = [];
  const logger = {
    info: () => undefined,
    warn: () => undefined,
    error: (event: string, _: unknown, error: unknown) => logged.push([event, error]),
  };
  const log = logQueueErrors({ logger, clock });
  const [pushes, emails] = [new Error('Queue: push-tick'), new Error('Queue: email-tick')];
  log(pushes);
  log(emails);
  clock.advance({ seconds: 59 });
  log(pushes);
  expect(logged).toEqual([
    ['queue.failed', pushes],
    ['queue.failed', emails],
  ]);
  clock.advance({ seconds: 1 });
  log(pushes);
  log(pushes);
  expect(logged.slice(2)).toEqual([['queue.failed', pushes]]);
});
