import { connect } from '@householdr/application';
import { recordingMailer, settableFlags } from '@householdr/application/testing';
import { breakConnections, serverDatabase, testSignInContext } from '@householdr/auth/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { startWorker, workQueues } from './index';

// The worker as its container starts it, on a real database (ADR-0008 §13, TEST-11).

// As it is, but it tells what it returned: the connections of the worker, which keeps them to itself.
vi.mock('@householdr/application', async (original) => {
  const actual = await original<typeof import('@householdr/application')>();
  return { ...actual, connect: vi.fn(actual.connect) };
});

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
  // One that nothing queries on. The error of a connection that breaks in a query goes to whoever
  // asked, here the queue, which logs it as its own, and all the others may be in one just then.
  const { db } = (await vi.mocked(connect).mock.results[0]?.value) as Awaited<
    ReturnType<typeof connect>
  >;
  const unused = await db.$client.connect();
  try {
    await breakConnections(name);
    await lost;
  } finally {
    unused.release(true);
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
  let report: (line: string) => void = () => {};
  const reported = new Promise<string>((resolve) => (report = resolve));
  vi.spyOn(process.stdout, 'write').mockImplementation((line) => {
    // Other parts of the queue report errors as well, without a queue's name.
    if (String(line).includes('Queue: push-tick')) report(String(line));
    return true;
  });
  const query = vi
    .spyOn(context.db.$client, 'query')
    .mockRejectedValue(Object.assign(new Error('The database is away'), { code: '57P01' }));
  try {
    // Has the queue's worker look for jobs now.
    void queue.drain('push-tick');
    expect(await reported).toMatch(/The database is away.*"code":"57P01".*"event":"queue.failed"/);
  } finally {
    query.mockRestore();
    await queue.stop();
    await close();
  }
});
