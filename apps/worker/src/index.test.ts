import { recordingMailer, settableFlags } from '@householdr/application/testing';
import { breakConnections, serverDatabase, testSignInContext } from '@householdr/auth/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { startWorker, workQueues } from './index';

// The worker as its container starts it, on a real database (ADR-0008 §13, TEST-11).

afterEach(() => {
  vi.restoreAllMocks();
});

it('logs a connection that breaks, and stops as usual (CODE-3)', async () => {
  const { url, close } = await serverDatabase();
  const name = crypto.randomUUID();
  let found = () => {};
  const lost = new Promise<void>((resolve) => (found = resolve));
  vi.spyOn(process.stdout, 'write').mockImplementation((line) => {
    if (String(line).includes('"event":"database.connection-lost"')) found();
    return true;
  });
  const stop = await startWorker({
    DATABASE_URL: `${url}&application_name=${name}`,
    WORKER_HEALTH_PORT: '0',
    ORIGIN: 'https://householdr.example.org',
    SESSION_SECRET: 'a-secret-of-at-least-32-characters',
    SMTP_HOST: 'localhost',
    SMTP_PORT: '25',
    MAIL_FROM: 'householdr@example.org',
  });
  try {
    await breakConnections(name);
    await lost;
  } finally {
    await stop();
    await close();
  }
});

it('logs an error of the queue (CODE-3)', async () => {
  const { context, close } = await testSignInContext();
  const queue = await workQueues({
    ...context,
    mailer: recordingMailer(),
    push: null,
    origin: 'https://householdr.example.org',
    flags: settableFlags({}),
  });
  const written = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  try {
    queue.emit('error', new Error('unexpected'));
    expect(String(written.mock.calls[0]?.[0])).toContain('"event":"queue.failed"');
  } finally {
    await queue.stop();
    await close();
  }
});
