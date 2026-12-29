import type { OwnTask } from '@householdr/application';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './+server';

// The API's way to read someone's own tasks (ADR-0025 §1, §4); `own-tasks.test.ts` tests which those
// are, and `access-keys.test.ts` the keys.

let tasks: OwnTask[];
let culture: string;
let key: object;
const read = vi.fn();
vi.mock('@householdr/application', async (original) => ({
  ...(await original<object>()),
  ownTasks: (_context: unknown, holder: unknown) => {
    read(holder);
    return Promise.resolve({ culture, tasks });
  },
}));
vi.mock('@householdr/auth', async (original) => ({
  ...(await original<object>()),
  accessKeyHolder: (_context: unknown, header: string | null) =>
    Promise.resolve(header === 'Bearer the-key' ? key : { ok: false, error: 'unknown' }),
}));
vi.mock('#lib/server/auth.js', () => ({
  authContext: () => Promise.resolve({ db: {}, clock: {} }),
}));

beforeEach(() => {
  tasks = [];
  culture = 'en-BE';
  key = { ok: true, accountId: 'alex', mayMark: false };
  read.mockClear();
});

const get = async ({ authorization = 'Bearer the-key', on = true, dutch = false } = {}) => {
  const request = new Request('https://householdr.example.org/api/v1/tasks', {
    headers: { authorization },
  });
  const flags = { 'access-keys': on, 'choose-language': dutch };
  return GET({ request, locals: { flags } } as unknown as Parameters<typeof GET>[0]);
};

const one = {
  id: 'one',
  household: 'Ash Lane',
  kind: 'days' as const,
  start: Temporal.PlainDate.from('2026-10-12'),
  end: Temporal.PlainDate.from('2026-10-19'),
};

describe('GET /api/v1/tasks', () => {
  it('has the holder’s tasks, on their days or at their times, which nothing keeps', async () => {
    tasks = [
      { ...one, task: { name: 'Dust' } },
      {
        ...{ id: 'two', household: 'Ash Lane', task: { name: 'Cook' }, done: true, kind: 'times' },
        start: Temporal.ZonedDateTime.from('2026-10-14T17:00[Europe/Brussels]'),
        end: Temporal.ZonedDateTime.from('2026-10-14T18:30[Europe/Brussels]'),
      },
    ];
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      tasks: [
        {
          ...{ id: 'one', name: 'Dust', household: 'Ash Lane' },
          ...{ firstDay: '2026-10-12', lastDay: '2026-10-18' },
        },
        {
          ...{ id: 'two', name: 'Cook', household: 'Ash Lane', done: true },
          ...{ start: '2026-10-14T17:00:00+02:00', end: '2026-10-14T18:30:00+02:00' },
        },
      ],
    });
    expect(read).toHaveBeenCalledExactlyOnceWith({ accountId: 'alex', mayMark: false });
  });

  it('names a task from the catalogue in the account’s language, behind its flag', async () => {
    culture = 'nl-BE';
    tasks = [{ ...one, task: { template: 'clean-oven' } }];
    expect(await (await get({ dutch: true })).json()).toMatchObject({
      tasks: [{ name: 'De oven poetsen' }],
    });
  });

  it.each([
    ['no key', { authorization: '' }, 401, 'unknown-key'],
    ['a key that doesn’t work', { authorization: 'Bearer other' }, 401, 'unknown-key'],
    ['the flag off, as if it weren’t there', { on: false }, 404, 'not-found'],
  ])('refuses with %s', async (_, how, status, error) => {
    const response = await get(how);
    expect([response.status, await response.json()]).toEqual([status, { error }]);
    expect(response.headers.get('www-authenticate')).toBe(status === 401 ? 'Bearer' : null);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses a key that made too many requests', async () => {
    key = { ok: false, error: 'limit' };
    const response = await get();
    expect([response.status, await response.json()]).toEqual([429, { error: 'too-many-requests' }]);
    expect(read).not.toHaveBeenCalled();
  });
});
