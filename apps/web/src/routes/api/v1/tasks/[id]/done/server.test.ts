import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE, PUT } from './+server';

// The API's way to mark one of someone's own tasks done and to undo it (ADR-0025 §1, §4);
// `mark-own-task.test.ts` tests which tasks that is for.

let result: object;
const asked = vi.fn();
const answering = (what: string, holder: unknown, id: unknown) => {
  asked(what, holder, id);
  return Promise.resolve(result);
};
vi.mock('@householdr/application', async (original) => ({
  ...(await original<object>()),
  markOwnTask: (_: unknown, whose: unknown, id: unknown) => answering('mark', whose, id),
  unmarkOwnTask: (_: unknown, whose: unknown, id: unknown) => answering('unmark', whose, id),
}));
const holder = { accountId: 'alex', mayMark: true };
vi.mock('@householdr/auth', async (original) => ({
  ...(await original<object>()),
  accessKeyHolder: (_context: unknown, header: string | null) =>
    Promise.resolve(
      header === 'Bearer the-key' ? { ok: true, ...holder } : { ok: false, error: 'unknown' },
    ),
}));
vi.mock('#lib/server/auth.js', () => ({
  authContext: () => Promise.resolve({ db: {}, clock: {} }),
}));

beforeEach(() => {
  result = { ok: true };
  asked.mockClear();
});

const send = (method: 'PUT' | 'DELETE', authorization = 'Bearer the-key', on = true) => {
  const request = new Request('https://householdr.example.org/api/v1/tasks/one/done', {
    method,
    headers: { authorization },
  });
  const locals = { flags: { 'access-keys': on } };
  const event = { request, locals, params: { id: 'one' } };
  return (method === 'PUT' ? PUT : DELETE)(event as unknown as Parameters<typeof PUT>[0]);
};

describe('/api/v1/tasks/{id}/done', () => {
  it.each([
    ['PUT', 'mark'],
    ['DELETE', 'unmark'],
  ] as const)(
    '%s does it for the holder of the key, and says nothing more',
    async (method, what) => {
      const response = await send(method);
      expect([response.status, await response.text()]).toEqual([204, '']);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(asked).toHaveBeenCalledExactlyOnceWith(what, holder, 'one');
    },
  );

  it.each([
    [403, 'read-only'],
    [404, 'not-found'],
    [409, 'not-this-week'],
    [409, 'not-alone'],
    [409, 'week-over'],
  ])('answers %i for %s', async (status, error) => {
    result = { ok: false, error };
    const response = await send('DELETE');
    expect([response.status, await response.json()]).toEqual([status, { error }]);
  });

  it.each(['PUT', 'DELETE'] as const)(
    '%s does nothing without a key that works, or with the flag off',
    async (method) => {
      const answers = [
        [await send(method, ''), 401, 'unknown-key'],
        [await send(method, 'Bearer other'), 401, 'unknown-key'],
        [await send(method, undefined, false), 404, 'not-found'],
      ] as const;
      for (const [response, status, error] of answers) {
        expect([response.status, await response.json()]).toEqual([status, { error }]);
        expect(response.headers.get('cache-control')).toBe('no-store');
      }
      expect(asked).not.toHaveBeenCalled();
    },
  );
});
