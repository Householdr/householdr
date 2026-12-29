import { createServer as createHttpServer } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { connect } from '@householdr/application';
import { recordingMailer, settableFlags } from '@householdr/application/testing';
import {
  breakConnections,
  createTestAccount,
  serverDatabase,
  startTestQueue,
  testSignInContext,
  waitingAccountEmail,
} from '@householdr/auth/testing';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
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
  onTestFinished(close);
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
  }
});

it('lets go of its flags as it stops, or its process would never end (ADR-0015 §3)', async () => {
  const { url, close } = await serverDatabase();
  onTestFinished(close);
  let opened = () => {};
  let ended = () => {};
  const streaming = new Promise<void>((resolve) => (opened = resolve));
  const letGo = new Promise<void>((resolve) => (ended = resolve));
  // A Flipt without flags, which keeps the stream of changes open.
  const flipt = createHttpServer((request, response) => {
    if (!request.url?.endsWith('/stream')) {
      const none = JSON.stringify({ namespace: { key: 'default' }, flags: [] });
      response.writeHead(200, { 'content-type': 'application/json' }).end(none);
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders();
    response.on('close', ended);
    opened();
  });
  await new Promise<void>((resolve) => flipt.listen(0, '127.0.0.1', resolve));
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stop = await startWorker({
    DATABASE_URL: url,
    WORKER_HEALTH_PORT: '0',
    ORIGIN: 'https://householdr.example.org',
    SESSION_SECRET: 'a-secret-of-at-least-32-characters',
    SMTP_HOST: 'localhost',
    SMTP_PORT: '25',
    MAIL_FROM: 'householdr@example.org',
    FLIPT_URL: `http://127.0.0.1:${String((flipt.address() as AddressInfo).port)}`,
  });
  try {
    await streaming;
    await stop();
    await letGo;
  } finally {
    flipt.closeAllConnections();
    flipt.close();
  }
});

it.each([
  ['encrypts the connection first', undefined, 'STARTTLS'],
  ['goes on without encryption only where a setting says so', 'false', 'MAIL'],
])('sending an e-mail %s (.env.example)', async (_, requireTls, next) => {
  const { context, url, close } = await testSignInContext();
  onTestFinished(close);
  // A mail server that doesn't offer TLS, and hangs up after the first command that isn't a greeting.
  let asked: (command: string) => void = () => {};
  const command = new Promise<string>((resolve) => (asked = resolve));
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.write('220 test.example.org ESMTP\r\n');
    socket.on('data', (line) => {
      const [verb = ''] = String(line).trim().split(/[ :]/);
      if (verb === 'EHLO') return socket.write('250 test.example.org\r\n');
      asked(verb);
      return socket.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const account = await createTestAccount(context.auth, {
    email: 'robin@example.org',
    password: 'correct horse battery staple',
  });
  const sender = await startTestQueue(context.db);
  await waitingAccountEmail(context.db, account, sender);
  await sender.stop({ graceful: false });
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stop = await startWorker({
    DATABASE_URL: url,
    WORKER_HEALTH_PORT: '0',
    ORIGIN: 'https://householdr.example.org',
    SESSION_SECRET: 'a-secret-of-at-least-32-characters',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String((server.address() as AddressInfo).port),
    SMTP_REQUIRE_TLS: requireTls,
    MAIL_FROM: 'householdr@example.org',
  });
  try {
    expect(await command).toBe(next);
  } finally {
    await stop();
    await new Promise((resolve) => server.close(resolve));
  }
});

it('logs an error of the queue (CODE-3)', async () => {
  const { context, close } = await testSignInContext();
  onTestFinished(close);
  const queue = await workQueues({
    ...context,
    mailer: recordingMailer(),
    push: null,
    origin: 'https://householdr.example.org',
    flags: settableFlags({}),
  });
  // Until the queue's worker has looked once: while it still starts, it can miss that it is asked to.
  await queue.drain('push-tick');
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
  }
});
