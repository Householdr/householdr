import { recordingMailer, settableFlags } from '@householdr/application/testing';
import { startTestQueue, testSignInContext } from '@householdr/auth/testing';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { deliverAccountEmail } from './account-emails';
import { workQueues } from './index';
import { deliverMorningEmail } from './morning-emails';
import {
  closeScheduledOccurrences,
  draftScheduledPlan,
  publishScheduledPlan,
  settleScheduledWeek,
} from './plans';
import { deliverPush } from './pushes';
import { deliverSameDayEmail } from './same-day-emails';

// What waited while the worker was busy or away, on a real queue (TEST-11). What each job does is
// tested with its use case.

vi.mock(import('./account-emails'), async (original) => ({
  ...(await original()),
  deliverAccountEmail: vi.fn(),
}));
vi.mock(import('./morning-emails'), async (original) => ({
  ...(await original()),
  deliverMorningEmail: vi.fn(),
}));
vi.mock(import('./plans'), async (original) => ({
  ...(await original()),
  draftScheduledPlan: vi.fn(),
  publishScheduledPlan: vi.fn(),
  closeScheduledOccurrences: vi.fn(),
  settleScheduledWeek: vi.fn(),
}));
vi.mock(import('./pushes'), async (original) => ({ ...(await original()), deliverPush: vi.fn() }));
vi.mock(import('./same-day-emails'), async (original) => ({
  ...(await original()),
  deliverSameDayEmail: vi.fn(),
}));

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

// Waiting out a poll of two seconds between the jobs would take longer than a test may.
it.each([
  ['account-email', deliverAccountEmail],
  ['notification-push', deliverPush],
  ['morning-email', deliverMorningEmail],
  ['same-day-email', deliverSameDayEmail],
  ['plan-draft', draftScheduledPlan],
  ['plan-publish', publishScheduledPlan],
  ['plan-close', closeScheduledOccurrences],
  ['plan-settle', settleScheduledWeek],
] as const)('%s jobs that wait come one after the other, once each', async (name, deliver) => {
  const ids = Array.from({ length: 10 }, () => crypto.randomUUID());
  const sender = await startTestQueue(test.context.db);
  for (const id of ids) await sender.send(name, { id }, { singletonKey: id });
  await sender.stop({ graceful: false });

  const came: unknown[] = [];
  let running = 0;
  let together = 0;
  let last = () => {};
  const all = new Promise<void>((resolve) => (last = resolve));
  vi.mocked(deliver as (context: unknown, job: unknown) => Promise<void>).mockImplementation(
    async (_, job) => {
      together = Math.max(together, ++running);
      came.push(typeof job === 'string' ? job : (job as { id: string }).id);
      await Promise.resolve();
      running--;
      if (came.length === ids.length) last();
      // One that fails holds up none of the others, and isn't tried again at once.
      if (came.length === 1) throw new Error('unexpected');
    },
  );
  const queue = await workQueues({
    ...test.context,
    mailer: recordingMailer(),
    push: null,
    origin: 'https://householdr.example.org',
    flags: settableFlags(),
  });
  try {
    await all;
    expect(together).toBe(1);
    expect(came.toSorted()).toEqual(ids.toSorted());
  } finally {
    await queue.stop({ graceful: false });
  }
});
