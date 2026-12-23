import { createHmac } from 'node:crypto';
import { inspect } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { currentSession, sessionCookie } from './sessions';
import { testSignInContext } from './testing';

// What the auth library logs, as it reaches the output of the app and the worker (SEC-3).

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());
afterEach(() => {
  vi.restoreAllMocks();
});

/** Everything written from here on, by any way out of the process. */
function output() {
  const written: string[] = [];
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation((text) => {
      written.push(String(text));
      return true;
    });
  }
  for (const method of ['debug', 'info', 'log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      written.push(inspect(args, { depth: 9 }));
    });
  }
  return written;
}

const line = {
  time: expect.any(String) as string,
  event: 'auth-library.reported',
};

describe('the auth library’s log (SEC-3)', () => {
  it('has a failed session query’s cause and code, and neither the token nor other values', async () => {
    const token = 'a-session-token-of-32-characters';
    const signature = createHmac('sha256', test.secret).update(token).digest('base64');
    const headers = new Headers({
      cookie: `${sessionCookie}=${encodeURIComponent(`${token}.${signature}`)}`,
    });
    const failure = Object.assign(new Error('terminating connection of Robin'), {
      name: 'DatabaseError',
      code: '57P01',
      detail: 'Key (name)=(Robin)',
    });
    const query = vi.spyOn(test.context.db.$client, 'query').mockRejectedValue(failure);
    const written = output();
    await expect(currentSession(test.context.auth, headers)).rejects.toThrow();
    expect(inspect(query.mock.calls, { depth: 9 })).toContain(token);
    expect(written.map((text) => JSON.parse(text) as unknown)).toMatchObject([
      {
        ...line,
        level: 'error',
        error: 'Error',
        message: 'The auth library reported an error',
        cause: 'DatabaseError',
        code: '57P01',
      },
    ]);
    expect(written.join()).not.toMatch(/a-session-token|Robin/);
  });

  it('has only the level of what the library reports as text or with other values', async () => {
    const { logger } = await test.context.auth.$context;
    const written = output();
    logger.error('Failed query: select $1\nparams: Robin');
    logger.warn('Invalid value: Robin', { name: 'Robin' });
    logger.info('Signed in: Robin');
    expect(written.map((text) => JSON.parse(text) as unknown)).toEqual([
      { ...line, level: 'error' },
      { ...line, level: 'warn' },
    ]);
  });

  it('has the name of an error the library reports in place of a text', async () => {
    const { logger } = await test.context.auth.$context;
    const written = output();
    logger.error(new TypeError('for Robin') as unknown as string);
    expect(written.map((text) => JSON.parse(text) as unknown)).toMatchObject([
      {
        ...line,
        level: 'error',
        error: 'Error',
        message: 'The auth library reported an error',
        cause: 'TypeError',
      },
    ]);
    expect(written.join()).not.toContain('Robin');
  });
});
