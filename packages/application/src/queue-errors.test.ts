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

it('logs every failed job, with its queue and ID (CODE-3)', () => {
  const logged: unknown[] = [];
  const logger = {
    info: () => undefined,
    warn: () => undefined,
    error: (...line: unknown[]) => logged.push(line),
  };
  const log = logQueueErrors({
    logger,
    clock: settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z')),
  });
  const error = new Error('unexpected');
  log(error, { queue: 'push-tick', id: 'one' });
  log(error, { queue: 'push-tick', id: 'two' });
  expect(logged).toEqual([
    ['job.failed', { queue: 'push-tick', job: 'one' }, error],
    ['job.failed', { queue: 'push-tick', job: 'two' }, error],
  ]);
});

it('takes errors with the same message but another code as different (CODE-3)', () => {
  const logged: unknown[] = [];
  const logger = {
    info: () => undefined,
    warn: () => undefined,
    error: (_event: string, _fields: unknown, error: unknown) => logged.push(error),
  };
  const log = logQueueErrors({
    logger,
    clock: settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z')),
  });
  const errors = ['ECONNREFUSED', 'ETIMEDOUT'].map((code) =>
    Object.assign(new Error('Queue: push-tick'), { code }),
  );
  for (const error of [...errors, ...errors]) log(error);
  expect(logged).toEqual(errors);
  expect(logged).toHaveLength(2);
});
