import { recordingMailer, settableFlags } from '@householdr/application/testing';
import { startTestQueue, testSignInContext } from '@householdr/auth/testing';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { workQueues } from './index';

// Which job deletes what, and that it logs only how many (SEC-3), on a real queue (TEST-11). What
// each deletion does is tested with its use case.

vi.mock('@householdr/application', async (original) => ({
  ...(await original<typeof import('@householdr/application')>()),
  deleteExpiredConsents: vi.fn(() => Promise.reject(new Error('unexpected'))),
  deleteExpiredExports: vi.fn(() => Promise.reject(new Error('unexpected'))),
  deleteExpiredGuardianInvitations: vi.fn(() => Promise.resolve(7)),
  deleteExpiredGuardianRequests: vi.fn(() => Promise.resolve(1)),
  deleteExpiredInvitations: vi.fn(() => Promise.resolve(2)),
  deleteFormerNames: vi.fn(() => Promise.resolve(3)),
  deleteExpiredUnsubscribeLinks: vi.fn(() => Promise.resolve(4)),
}));
vi.mock('@householdr/auth', async (original) => ({
  ...(await original<typeof import('@householdr/auth')>()),
  deleteExpiredAccessKeys: vi.fn(() => Promise.resolve(8)),
  deleteExpiredLinks: vi.fn(() => Promise.reject(new Error('unexpected'))),
  deleteExpiredSessions: vi.fn(() => Promise.resolve(5)),
  deleteForgottenCounts: vi.fn(() => Promise.resolve(6)),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

it('deletes what expired in the jobs of its schedule, and logs only how many', async () => {
  const { context, close } = await testSignInContext();
  onTestFinished(close);
  const lines: Record<string, unknown>[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((line) => {
    lines.push(JSON.parse(String(line)) as Record<string, unknown>);
    return true;
  });
  const sender = await startTestQueue(context.db);
  for (const name of ['expired-consents', 'expired-sign-up-links', 'expired-data-exports'] as const)
    await sender.send(name, {});
  await sender.stop({ graceful: false });
  const queue = await workQueues({
    ...context,
    mailer: recordingMailer(),
    push: null,
    origin: 'https://householdr.example.org',
    flags: settableFlags({}),
  });
  try {
    const deleted = () =>
      lines
        .filter(({ event }) => String(event).endsWith('.deleted'))
        .map(({ event, count }) => `${String(event)} ${String(count)}`)
        .sort();
    // The first part of each job fails, which keeps none of its others from running.
    await expect
      .poll(deleted, { timeout: 4_000 })
      .toEqual([
        'expired-access-keys.deleted 8',
        'expired-guardian-links.deleted 7',
        'expired-guardian-requests.deleted 1',
        'expired-invitations.deleted 2',
        'expired-sessions.deleted 5',
        'expired-unsubscribe-links.deleted 4',
        'forgotten-counts.deleted 6',
        'former-names.deleted 3',
      ]);
  } finally {
    await queue.stop({ graceful: false });
  }
});
