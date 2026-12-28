import {
  addTemplates,
  createHousehold,
  editTask,
  membership,
  taskToEdit,
} from '@householdr/application';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { calendarFile } from '@householdr/domain';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { catalogueAreaNames } from '#lib/template-names.js';
import { actions, load } from './+page.server';

// The page where a head takes a task's dates from a calendar file maps what they send to titles, a
// failure or a status (ADR-0042 §1; TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/** A household in Brussels, its founding head with two factors, and their recycling to put out. */
const founded = async () => {
  const accountId = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const result = await createHousehold(
    {
      db: test.context.db,
      actor: { account: accountId, twoFactor: true },
      account: { id: accountId, managed: false, guardians: [] },
    },
    {
      name: 'Ash Lane',
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!result.ok) throw new Error(`No household: ${result.error}`);
  const member = await membership(test.context, accountId, result.householdId);
  if (!member) throw new Error('Not a member');
  const membershipOf = { householdId: result.householdId, member: { ...member, twoFactor: true } };
  const added = await addTemplates(
    { db: test.context.db, clock: test.context.clock, ...membershipOf },
    {
      templates: [{ template: 'bin-recycling' }, { template: 'cook-dinner' }],
      areaNames: catalogueAreaNames(),
    },
  );
  const [bin, dinner] = added.ok ? added.taskIds : [];
  if (!bin || !dinner) throw new Error('No tasks');
  return { membership: membershipOf, bin, dinner };
};

/** What `run` gives, or the status or the address it throws. */
const outcome = async <T>(run: () => T | Promise<T>) => {
  try {
    return await run();
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return thrown.location;
    throw thrown;
  }
};

type Founded = Awaited<ReturnType<typeof founded>>;

/** What the page of the recycling answers `call`, with the flag and as a head unless told otherwise. */
const event = (h: Founded, { task = h.bin, search = '', flag = true, role = 'head' } = {}) => ({
  locals: {
    flags: { 'dates-from-file': flag },
    membership: { ...h.membership, member: { ...h.membership.member, role } },
  },
  params: { household: h.membership.householdId, task },
  url: new URL(`https://householdr.example.org/${search}`),
});

const opened = (h: Founded, options?: Parameters<typeof event>[1]) =>
  outcome(() => load(event(h, options) as unknown as Parameters<typeof load>[0]));

/** Sends `body` to `action`. */
const sent = (
  h: Founded,
  action: 'read' | 'save',
  body: FormData | string,
  options?: Parameters<typeof event>[1],
) => {
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  const call = { ...event(h, options), request };
  return action === 'read'
    ? outcome(() => actions.read(call as unknown as Parameters<typeof actions.read>[0]))
    : outcome(() => actions.save(call as unknown as Parameters<typeof actions.save>[0]));
};

const withFile = (text: string) => {
  const body = new FormData();
  body.append('file', new File([text], 'calendar.ics', { type: 'text/calendar' }));
  return body;
};

const calendar = (...entries: string[][]) =>
  [
    'BEGIN:VCALENDAR',
    ...entries.flatMap((lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT']),
    'END:VCALENDAR',
  ].join('\r\n');
const on = (day: string, title: string) => [`DTSTART;VALUE=DATE:${day}`, `SUMMARY:${title}`];

const pmd = { name: 'PMD', dates: ['2026-10-13', '2026-10-27'] };
const paper = { name: 'Papier', dates: ['2026-10-20'] };

/** The form that sends the titles back, with those at `picked` ticked. */
const picking = (picked: number[], fields: Record<string, string> = {}) => {
  const body = new FormData();
  const all = { titles: JSON.stringify([paper, pmd]), version: '1', ...fields };
  for (const [name, value] of Object.entries(all)) body.append(name, value);
  for (const place of picked) body.append('pick', String(place));
  return body;
};

const taskOf = async (h: Founded) => {
  const { db, clock } = test.context;
  const result = await taskToEdit({ db, clock, ...h.membership }, { taskId: h.bin });
  if (!result.ok) throw new Error('No task');
  return result.task;
};

describe('the dates of a calendar file (ADR-0042 §1)', () => {
  it('is there with the flag, for heads, and for a task of the household', async () => {
    const h = await founded();
    expect(await opened(h)).toEqual({
      household: 'Ash Lane',
      task: { name: 'Put out the recycling', sharedWith: [], version: 1 },
      setup: false,
    });
    expect(await opened(h, { search: '?from=setup' })).toMatchObject({ setup: true });
    const refused = [
      [{ flag: false }, 404],
      [{ role: 'adult' }, 403],
      [{ task: crypto.randomUUID() }, 404],
      [{ task: (await founded()).bin }, 404],
    ] as const;
    for (const [options, status] of refused) {
      expect(await opened(h, options)).toBe(status);
      const text = calendar(on('20261013', 'PMD'));
      expect(await sent(h, 'read', withFile(text), options)).toBe(status);
      expect(await sent(h, 'save', picking([1]), options)).toBe(status);
    }
  });

  it('shows the titles in a file by name, and what it left out', async () => {
    const h = await founded();
    const text = calendar(
      ...[on('20261027', 'PMD'), on('20261013', 'PMD'), on('20261020', 'Papier')],
      ...[[...on('20261014', 'Restafval'), 'RRULE:FREQ=WEEKLY'], ['SUMMARY:Glas']],
    );
    expect(await sent(h, 'read', withFile(text))).toEqual({
      found: {
        titles: [paper, pmd],
        ...{ picked: [], ownDates: false, version: 1, repeating: 1, unreadable: 1 },
      },
    });
    // Nothing is saved yet.
    expect(await taskOf(h)).toMatchObject({ frequency: 'biweekly', version: 1 });
  });

  it('says why it can’t read a file', async () => {
    const h = await founded();
    const refusals = [
      [new FormData(), 'missing'],
      [withFile(''), 'missing'],
      [withFile('x'.repeat(calendarFile.bytes + 1)), 'too-large'],
      // As when the server stopped reading a request that is too large.
      ['not a form', 'too-large'],
      [withFile('<html></html>'), 'unreadable'],
      [withFile(calendar(on('20260105', 'PMD'))), 'no-dates'],
    ] as const;
    for (const [body, refused] of refusals) {
      expect(await sent(h, 'read', body)).toMatchObject({ status: 400, data: { refused } });
    }
    const repeating = calendar([...on('20261014', 'Restafval'), 'RRULE:FREQ=WEEKLY']);
    expect(await sent(h, 'read', withFile(repeating))).toMatchObject({
      data: { refused: 'no-dates', leftOut: { repeating: 1, unreadable: 0 } },
    });
  });

  it('puts the task on the dates of the ticked titles, and leads back', async () => {
    const h = await founded();
    const tasks = `/households/${h.membership.householdId}/tasks`;
    expect(await sent(h, 'save', picking([1]))).toBe(`${tasks}/${h.bin}?saved=dates`);
    expect((await taskOf(h)).schedule?.extraDates.map(String)).toEqual(pmd.dates);
    const both = picking([0, 1], { version: '2' });
    expect(await sent(h, 'save', both, { search: '?from=setup' })).toBe(
      `${tasks}/calendar?saved=${h.bin}`,
    );
    expect((await taskOf(h)).schedule?.extraDates.map(String)).toEqual([
      ...['2026-10-13', '2026-10-20', '2026-10-27'],
    ]);
  });

  it('keeps what was ticked when it refuses it', async () => {
    const h = await founded();
    expect(await sent(h, 'save', picking([]))).toMatchObject({
      status: 400,
      data: { found: { titles: [paper, pmd], picked: [] }, tooMany: 0 },
    });
    const first = Temporal.PlainDate.from('2026-10-08');
    const many = Array.from({ length: 121 }, (_, i) => first.add({ days: i }).toString());
    const titles = JSON.stringify([{ name: 'All', dates: many }]);
    expect(await sent(h, 'save', picking([0], { titles, repeating: '3' }))).toMatchObject({
      status: 400,
      data: { found: { picked: [0], repeating: 3, unreadable: 0 }, tooMany: 121 },
    });

    const { db, clock } = test.context;
    const renamed = await editTask(
      { db, clock, ...h.membership },
      {
        ...{ taskId: h.bin, version: 1, name: 'PMD', duration: 5, onMiss: 'lapse' },
        ...{ frequency: 'weekly', start: '2026-10-14' },
      },
    );
    expect(renamed).toEqual({ ok: true });
    expect(await sent(h, 'save', picking([1], { ownDates: 'on' }))).toMatchObject({
      status: 409,
      data: {
        found: { picked: [1], ownDates: true, version: 2 },
        conflict: { current: { name: 'PMD', frequency: 'weekly' } },
      },
    });
    expect(await taskOf(h)).toMatchObject({ frequency: 'weekly' });
  });

  it('takes nothing but titles and dates as it sent them along', async () => {
    const h = await founded();
    const titles = ['', '{}', '[{"name":"PMD"}]', JSON.stringify([{ ...pmd, dates: ['soon'] }])];
    for (const value of titles) {
      expect(await sent(h, 'save', picking([0], { titles: value }))).toBe(400);
    }
    expect(await sent(h, 'save', 'not a form')).toBe(400);
    // A date that can't be, or that passed, isn't taken because it says it is from the page.
    for (const dates of [['2026-02-30'], ['2020-01-01'], ['2099-01-01']]) {
      const forged = JSON.stringify([{ ...pmd, dates }]);
      expect(await sent(h, 'save', picking([0], { titles: forged }))).toMatchObject({
        status: 400,
      });
    }
    expect(await taskOf(h)).toMatchObject({ version: 1 });
  });
});
