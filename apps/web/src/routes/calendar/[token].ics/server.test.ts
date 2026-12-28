import type { CalendarEntry } from '@householdr/application';
import { isHttpError } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './+server';

// The route of someone's own calendar (ADR-0041); `own-calendar.test.ts` tests what is in it, and
// `icalendar.test.ts` the format.

const token = 'a-token';
let entries: CalendarEntry[] | null;
let culture: string;
const fetched = vi.fn();
vi.mock('@householdr/application', async (original) => ({
  ...(await original<object>()),
  ownCalendar: (_context: unknown, given: unknown) => {
    fetched(given);
    return Promise.resolve(entries && { culture, entries });
  },
}));
vi.mock('#lib/server/auth.js', () => ({
  authContext: () =>
    Promise.resolve({
      db: {},
      clock: { now: () => Temporal.Instant.from('2026-10-08T08:00:00Z') },
    }),
}));

beforeEach(() => {
  entries = [];
  culture = 'en-BE';
  fetched.mockClear();
});

const get = async (on = true, dutch = false) => {
  const flags = { 'calendar-address': on, 'choose-language': dutch };
  const event = { params: { token }, locals: { flags } };
  try {
    return await GET(event as unknown as Parameters<typeof GET>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown;
    throw thrown;
  }
};

const text = async (dutch = false) => {
  const response = await get(true, dutch);
  if (!(response instanceof Response)) throw new Error('Not found');
  return (await response.text()).replaceAll('\r\n ', '');
};

const week = {
  kind: 'week' as const,
  id: 'member-2026-10-12',
  household: null,
  start: Temporal.PlainDate.from('2026-10-12'),
  end: Temporal.PlainDate.from('2026-10-19'),
};

describe('/calendar/[token].ics', () => {
  it('is a calendar', async () => {
    const response = await get();
    if (!(response instanceof Response)) throw new Error('Not found');
    expect(response.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(fetched).toHaveBeenCalledExactlyOnceWith(token);
  });

  it('isn’t found for an address that doesn’t work, nor while the flag is off', async () => {
    entries = null;
    const gone = await get();
    entries = [];
    const off = await get(false);
    expect(gone).toMatchObject({ status: 404 });
    expect(off).toEqual(gone);
    expect(fetched).toHaveBeenCalledOnce();
  });

  it('counts the tasks for any time that week, and names them', async () => {
    entries = [{ ...week, tasks: [{ name: 'Vacuum' }, { name: 'Dust' }] }];
    const calendar = await text();
    expect(calendar).toContain('UID:member-2026-10-12@householdr\r\n');
    expect(calendar).toContain('SUMMARY:2 tasks for this week\r\n');
    expect(calendar).toContain('DESCRIPTION:Dust\\nVacuum\r\n');
    entries = [{ ...week, tasks: [{ name: 'Dust' }] }];
    expect(await text()).toContain('SUMMARY:1 task for this week\r\n');
  });

  it('is in the account’s language, behind its flag (ADR-0041 §1, ADR-0016 §1)', async () => {
    culture = 'nl-BE';
    entries = [{ ...week, tasks: [{ template: 'clean-oven' }, { name: 'Afwas' }] }];
    const calendar = await text(true);
    expect(calendar).toContain('SUMMARY:2 taken voor deze week\r\n');
    expect(calendar).toContain('DESCRIPTION:Afwas\\nDe oven poetsen\r\n');
    expect(await text()).toContain('SUMMARY:2 tasks for this week\r\n');
  });

  it('names a task from the catalogue, and the household of someone in more than one', async () => {
    entries = [
      {
        kind: 'times',
        id: 'one',
        household: 'Ash Lane',
        task: { template: 'cook-dinner' },
        start: Temporal.ZonedDateTime.from('2026-10-14T17:00[Europe/Brussels]'),
        end: Temporal.ZonedDateTime.from('2026-10-14T18:30[Europe/Brussels]'),
      },
    ];
    const calendar = await text();
    expect(calendar).toMatch(/SUMMARY:Cook.*\(Ash Lane\)\r\n/);
    expect(calendar).toContain('DTSTART:20261014T150000Z\r\nDTEND:20261014T163000Z\r\n');
  });
});
