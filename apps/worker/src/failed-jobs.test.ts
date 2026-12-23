import { createServer, type AddressInfo } from 'node:net';
import { smtpMailer, stdoutLogger } from '@householdr/adapters';
import { jobQueue, logQueueErrors, membership, type Jobs } from '@householdr/application';
import { testSignInContext } from '@householdr/auth/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// What stays of a job that failed, in the database and in the log (SEC-3, SEC-10), on a real queue
// (TEST-11) as the worker sets it up.

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());
afterEach(() => {
  vi.restoreAllMocks();
});

/** Runs a job whose handler does `work`, and returns the job's whole row and what was logged. */
async function run(work: () => Promise<unknown>, options: { retryLimit?: number } = {}) {
  const lines: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((line) => {
    lines.push(String(line));
    return true;
  });
  const queue = await jobQueue(test.context.db, {
    onError: logQueueErrors({ logger: stdoutLogger(), clock: test.context.clock }),
  }).start();
  try {
    await queue.work<Jobs['push-tick']>('push-tick', work);
    const id = await queue.send('push-tick', {}, options);
    await queue.drain('push-tick');
    const { rows } = await test.context.db.$client.query<{
      state: string;
      output: unknown;
      whole: string;
    }>('select state, output, job::text as whole from pgboss.job where id = $1', [id]);
    return { id, row: rows[0], lines };
  } finally {
    await queue.stop({ graceful: false });
  }
}

describe('a failed job (SEC-3, SEC-10)', () => {
  it('keeps only the code of a mail server’s error, and no address reaches the log', async () => {
    const address = 'robin@example.org';
    const refused = Object.assign(
      new Error(`Can't send mail - all recipients were rejected: 550 <${address}>`),
      { code: 'EENVELOPE', response: `550 <${address}>: rejected`, rejected: [address] },
    );
    const { id, row, lines } = await run(() => Promise.reject(refused));
    expect(row).toMatchObject({
      state: 'failed',
      output: { name: 'JobFailed', code: 'EENVELOPE' },
    });
    expect(row?.output).toEqual({ name: 'JobFailed', code: 'EENVELOPE' });
    expect(row?.whole).not.toMatch(/robin|rejected/);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      event: 'job.failed',
      queue: 'push-tick',
      job: id,
      code: 'EENVELOPE',
      message: expect.stringContaining('all recipients were rejected') as string,
    });
    expect(lines[0]).not.toContain(address);
  });

  it('keeps nothing of what a mail server says of a mailbox, nor does the log', async () => {
    // Just enough of SMTP (RFC 5321) to refuse a recipient, one command at a time.
    const server = createServer((socket) => {
      socket.write('220 test.example.org ESMTP\r\n');
      socket.on('error', () => undefined);
      socket.on('data', (command: Buffer) => {
        const refused = command.toString().startsWith('RCPT');
        socket.write(refused ? '550 No such user robin here\r\n' : '250 OK\r\n');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const mailer = smtpMailer({
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      from: 'householdr@example.org',
      requireTls: false,
    });
    const mail = { to: 'robin@example.org', subject: 'Your plan', text: 'Ready.', html: 'Ready.' };
    try {
      const { row, lines } = await run(() => mailer.send(mail));
      expect(row?.output).toEqual({ name: 'JobFailed', code: 'EENVELOPE' });
      expect(row?.whole).not.toMatch(/robin/i);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('The e-mail could not be sent. The server answered 550.');
      expect(lines[0]).not.toMatch(/robin/i);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('keeps only the code of a failed query, whose values stay out of the log too', async () => {
    const { row, lines } = await run(() => membership(test.context, 'Robin', crypto.randomUUID()));
    expect(row?.output).toEqual({ name: 'JobFailed', code: '22P02' });
    expect(row?.whole).not.toMatch(/Robin|select/);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Failed query: ');
    expect(lines[0]).not.toContain('Robin');
  });

  it('keeps no code when there is none, and nothing of what isn’t an error', async () => {
    const thrown = Object.assign(new TypeError('for Robin'), { code: 'for Robin' });
    expect((await run(() => Promise.reject(thrown))).row?.output).toEqual({ name: 'JobFailed' });
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a library may
    const other = await run(() => Promise.reject('Robin'));
    expect(other.row?.output).toEqual({ name: 'JobFailed' });
    expect(other.lines.join('')).not.toContain('Robin');
  });

  it('is tried again as before, and one that succeeds keeps nothing it returned', async () => {
    const again = await run(() => Promise.reject(new Error('unexpected')), { retryLimit: 1 });
    expect(again.row?.state).toBe('failed');
    expect(again.lines).toHaveLength(2);
    const done = await run(() => Promise.resolve({ name: 'Robin' }));
    expect(done.row).toMatchObject({ state: 'completed', output: null });
  });
});
