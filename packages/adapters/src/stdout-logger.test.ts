import { describe, expect, it } from 'vitest';
import { scrub, stdoutLogger } from './stdout-logger';

const at = new Date('2026-10-08T07:40:00.000Z');

/** Where an error of this file was thrown: files and lines only. */
const frames = expect.arrayContaining([
  expect.stringMatching(/^\S*stdout-logger\.test\.ts:\d+$/),
]) as string[];

function logged() {
  const lines: unknown[] = [];
  const logger = stdoutLogger(
    (line) => lines.push(JSON.parse(line)),
    () => at,
  );
  return { lines, logger };
}

describe('scrub (ADR-0017 §7, SEC-3)', () => {
  it.each([
    'password',
    'newPassword',
    'token',
    'sessionId',
    'resetCode',
    'email',
    'eMail',
    'secret',
  ])('redacts a field named %s', (key) => {
    expect(scrub({ [key]: 'value' })).toEqual({ [key]: '[redacted]' });
  });

  it('replaces e-mail addresses inside other values', () => {
    expect(scrub({ detail: 'Key (email)=(robin@example.org) already exists' })).toEqual({
      detail: 'Key (email)=([e-mail]) already exists',
    });
  });

  it('keeps ids, numbers and flags as they are', () => {
    const fields = { account: '0b8e8a64-2f4e-4c1a-9a51-3c6f1c0d2a11', status: 503, retried: true };
    expect(scrub(fields)).toEqual(fields);
  });
});

describe('stdoutLogger (ADR-0008 §13)', () => {
  it('writes one JSON object per line, with the time, level and event', () => {
    const { lines, logger } = logged();
    logger.warn('breach-check-unknown', { status: 503 });
    expect(lines).toEqual([
      {
        time: '2026-10-08T07:40:00.000Z',
        level: 'warn',
        event: 'breach-check-unknown',
        status: 503,
      },
    ]);
  });

  it('scrubs the fields', () => {
    const { lines, logger } = logged();
    logger.info('signed-in', { email: 'robin@example.org', note: 'for kim@example.org' });
    expect(lines[0]).toMatchObject({ email: '[redacted]', note: 'for [e-mail]' });
  });

  it('logs an error by its name and its message, without e-mail addresses', () => {
    const { lines, logger } = logged();
    logger.error('send-failed', {}, new TypeError('No mailbox for robin@example.org'));
    expect(lines[0]).toEqual({
      time: '2026-10-08T07:40:00.000Z',
      level: 'error',
      event: 'send-failed',
      error: 'TypeError',
      message: 'No mailbox for [e-mail]',
      stack: frames,
    });
  });

  /** As Drizzle reports a query that failed. */
  const failedQuery = (cause: Error) =>
    new Error(
      'Failed query: select "id" from "members" where "name" = $1\nparams: Robin\nparams: x',
      { cause },
    );
  /** As the PostgreSQL client reports the database's own error. */
  const databaseError = (code: string) =>
    Object.assign(new Error('duplicate key'), {
      name: 'error',
      code,
      detail: 'Key (name)=(Robin) already exists.',
    });
  const query = 'Failed query: select "id" from "members" where "name" = $1';

  it('logs a failed query without its parameters, with its cause’s name and PostgreSQL code only', () => {
    const { lines, logger } = logged();
    logger.error('job.failed', {}, failedQuery(databaseError('23505')));
    expect(lines).toEqual([
      {
        time: '2026-10-08T07:40:00.000Z',
        level: 'error',
        event: 'job.failed',
        error: 'Error',
        message: query,
        cause: 'error',
        code: '23505',
        stack: frames,
      },
    ]);
  });

  it('logs the first cause of an error with nested causes', () => {
    const { lines, logger } = logged();
    const failed = failedQuery(databaseError('40P01'));
    logger.error('job.failed', {}, new Error(`No plan: ${failed.message}`, { cause: failed }));
    expect(lines[0]).toMatchObject({ message: `No plan: ${query}`, cause: 'error', code: '40P01' });
  });

  it('keeps the whole message of an error that isn’t from a query, and only its cause’s name', () => {
    const { lines, logger } = logged();
    const cause = Object.assign(new TypeError('for Robin'), { code: 'ERR_INVALID_URL' });
    logger.error('job.failed', {}, new RangeError('Not sent\nparams: none', { cause }));
    expect(lines[0]).toEqual({
      time: '2026-10-08T07:40:00.000Z',
      level: 'error',
      event: 'job.failed',
      error: 'RangeError',
      message: 'Not sent\nparams: none',
      cause: 'TypeError',
      stack: frames,
    });
  });

  it('logs the files and lines of the stack, and nothing of a message that looks like it', () => {
    const { lines, logger } = logged();
    const message = 'Robin\n    at Robin (/home/robin.ts:1:2)\n    at /home/robin.ts:3:4';
    logger.error('job.failed', {}, new Error(message));
    const { stack } = lines[0] as { stack: string[] };
    expect(stack).toEqual(frames);
    for (const frame of stack) expect(frame).toMatch(/^\S+:\d+$/);
    expect(stack.join()).not.toMatch(/robin/i);
  });

  it('logs no stack when it can’t tell the message from it', () => {
    const { lines, logger } = logged();
    const changed = new Error('Robin\n    at Robin (/home/robin.ts:1:2)');
    // Reading the stack settles its text.
    expect(changed.stack).toContain('Robin');
    changed.message = 'changed';
    logger.error('job.failed', {}, changed);
    expect(lines[0]).toMatchObject({ message: 'changed', stack: [] });
  });

  it('logs the system’s code of an error, and of each of those it gathers', () => {
    const { lines, logger } = logged();
    const refused = (code: string) => Object.assign(new Error('to Robin'), { code });
    logger.error('job.failed', {}, refused('ECONNREFUSED'));
    const gathered = new AggregateError([
      refused('ECONNREFUSED'),
      refused('ECONNREFUSED'),
      refused('ENETUNREACH'),
      refused('for Robin'),
    ]);
    logger.error('job.failed', {}, gathered);
    logger.error('job.failed', {}, new Error('Not connected', { cause: gathered }));
    expect(lines).toMatchObject([
      { code: 'ECONNREFUSED' },
      { error: 'AggregateError', message: '', code: 'ECONNREFUSED, ENETUNREACH' },
      { cause: 'AggregateError', code: 'ECONNREFUSED, ENETUNREACH' },
    ]);
  });

  it('logs an error whose message isn’t a text without it', () => {
    const { lines, logger } = logged();
    for (const message of [undefined, null, 7n, { name: 'Robin' }]) {
      logger.error('job.failed', {}, Object.assign(new Error('x'), { message }));
    }
    expect(lines).toHaveLength(4);
    for (const line of lines) expect(line).toMatchObject({ error: 'Error', message: '' });
  });

  it('does not let a field stand in for the time, level or event', () => {
    const { lines, logger } = logged();
    logger.info('real', { event: 'forged', level: 'error', time: 'never' });
    expect(lines[0]).toMatchObject({ event: 'real', level: 'info', time: at.toISOString() });
  });
});
