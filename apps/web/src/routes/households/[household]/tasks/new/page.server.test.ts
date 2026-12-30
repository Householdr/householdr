import { createHousehold, membership } from '@householdr/application';
import { whileThey } from '@householdr/application/testing';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load as list } from '../+page.server';
import { actions, load } from './+page.server';

// The page that adds a task maps who may open it to a status, and its form to its result (TEST-4),
// against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/**
 * A household in Brussels and its founding head, as the guard leaves them in the request (ADR-0017
 * §2): with two factors, as after signing in with a passkey.
 */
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
  return { householdId: result.householdId, member: { ...member, twoFactor: true } };
};

type Membership = Awaited<ReturnType<typeof founded>>;
/** Opens the page, or gives the status it answers with. */
const opened = async (locals: object) => {
  try {
    return await load({ locals } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** The household's tasks, as its list has them. */
const listed = async (membership: Membership) => {
  const url = new URL('https://householdr.example.org/');
  return await list({ locals: { membership }, url } as unknown as Parameters<typeof list>[0]);
};

/** Sends the form that adds a task, with `fields`, those with several values once for each. */
const add = async (locals: object, fields: Record<string, string | string[]>) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const each of [value].flat()) body.append(name, each);
  }
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  try {
    return await actions.add({ locals, request } as unknown as Parameters<typeof actions.add>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

const vacuum = {
  name: 'Vacuum',
  duration: '30',
  frequency: 'weekly',
  start: '2026-10-08',
  onMiss: 'roll over',
};
const asAdult = ({ householdId, member }: Membership) => ({
  householdId,
  member: { ...member, role: 'adult' },
});

describe('the page to add a task (ADR-0049 §1, ADR-0001 §1)', () => {
  it('shows a head the days a new task can start on, and what it can be part of', async () => {
    const membership = await founded();
    // The test clock reads 10:00 on 8 October 2026 in Brussels.
    expect(await opened({ membership })).toEqual({
      household: 'Ash Lane',
      starts: { earliest: '2026-10-08', latest: '2027-10-08' },
      dates: { earliest: '2026-10-08', latest: '2028-10-08' },
      shareable: [],
      areas: [],
    });
  });

  it('adds tasks that roll over or lapse, says so, and lists them (ADR-0002 §2, ADR-0004 §3)', async () => {
    const membership = await founded();
    expect(await add({ membership }, { ...vacuum, name: ' Vacuum ' })).toEqual({
      added: 'Vacuum',
    });
    expect(await add({ membership }, { ...vacuum, name: 'Bins out', onMiss: 'lapse' })).toEqual({
      added: 'Bins out',
    });
    expect(await listed(membership)).toMatchObject({
      tasks: [
        { name: 'Bins out', duration: 30, frequency: 'weekly', onMiss: 'lapse' },
        { name: 'Vacuum', duration: 30, frequency: 'weekly', onMiss: 'roll over' },
      ],
    });
  });

  it('adds a task counted from when it was last done, from a form that sent both kinds of field (ADR-0004 §8)', async () => {
    const membership = await founded();
    // Without scripts, the form sends the interval and what happens if it isn't done alike.
    const oven = {
      ...vacuum,
      name: 'Oven',
      frequency: 'since-last-done',
      everyCount: '6',
      everyUnit: 'weeks',
      start: '2026-10-08',
    };
    expect(await add({ membership }, oven)).toEqual({ added: 'Oven' });
    expect(await listed(membership)).toMatchObject({
      tasks: [
        {
          name: 'Oven',
          frequency: 'since-last-done',
          every: { count: 6, unit: 'weeks' },
          dueness: { daysUntilDue: 0, progress: 1 },
          onMiss: 'roll over',
        },
      ],
    });
    const refused = await add({ membership }, { ...oven, everyCount: '' });
    expect(isActionFailure(refused) && refused.data).toMatchObject({ invalid: ['everyCount'] });
  });

  it('adds a task on an advanced schedule from its editor’s fields, of every kind the form sends (ADR-0004 §3)', async () => {
    const membership = await founded();
    const recycling = {
      ...vacuum,
      name: 'Recycling',
      frequency: 'advanced',
      // A form without scripts sends the fields of every kind; the kind picks.
      'rule-0-kind': 'weekdays-of-month',
      'rule-0-every': '1',
      'rule-0-days': ['1'],
      'rule-0-which': ['2', '4'],
      'rule-0-day': '2',
      'rule-0-start': '2026-10-08',
      'rule-1-kind': 'year',
      'rule-1-every': '',
      'rule-1-day': '1',
      'rule-1-start': '2027-03-03',
      extraDates: ['2026-12-24', ''],
      exceptionDates: [''],
    };
    expect(await add({ membership }, recycling)).toEqual({ added: 'Recycling' });
    expect(await listed(membership)).toMatchObject({
      tasks: [
        {
          name: 'Recycling',
          schedule: {
            rules: [
              { kind: 'weekdays-of-month', every: 1, which: [2, 4], day: 2, start: '2026-10-08' },
              { kind: 'year', start: '2027-03-03' },
            ],
            extraDates: ['2026-12-24'],
            exceptionDates: [],
          },
        },
      ],
    });
  });

  it('adds and removes rows of the advanced editor without saving, keeping what was typed (CODE-10)', async () => {
    const membership = await founded();
    const typed = {
      ...vacuum,
      frequency: 'advanced',
      'rule-0-kind': 'months',
      'rule-0-every': '2',
      'rule-0-start': '2026-10-31',
      extraDates: '2026-12-24',
    };
    const rule = { kind: 'months', every: '2', days: [], which: [], day: '', start: '2026-10-31' };
    const added = { kind: 'weeks', every: '1', days: [], which: [], day: '1', start: '' };
    expect(await add({ membership }, { ...typed, change: 'add-rule' })).toMatchObject({
      values: { name: 'Vacuum', rules: [rule, added], extraDates: ['2026-12-24'] },
    });
    expect(await add({ membership }, { ...typed, change: 'remove-rule-0' })).toMatchObject({
      values: { rules: [], extraDates: ['2026-12-24'] },
    });
    expect(await add({ membership }, { ...typed, change: 'add-exception' })).toMatchObject({
      values: { rules: [rule], exceptionDates: [''] },
    });
    expect(await add({ membership }, { ...typed, change: 'remove-extra-0' })).toMatchObject({
      values: { extraDates: [] },
    });
    expect(await listed(membership)).toMatchObject({ tasks: [] });
  });

  it('adds a task on another task’s dates, which the list says (ADR-0004 §1)', async () => {
    const membership = await founded();
    expect(await add({ membership }, { ...vacuum, name: 'Bins out' })).toEqual({
      added: 'Bins out',
    });
    const page = await opened({ membership });
    if (typeof page === 'number') throw new Error(`No page: ${String(page)}`);
    const [bins] = page.shareable;
    if (!bins) throw new Error('Nothing to share.');
    // A form without scripts sends the fields of the other kinds too.
    const back = {
      ...vacuum,
      name: 'Bins in',
      frequency: 'shared',
      sharedWith: bins.id,
      start: '',
      'rule-0-kind': 'weeks',
      'rule-0-every': '1',
      'rule-0-start': '2026-10-08',
    };
    expect(await add({ membership }, back)).toEqual({ added: 'Bins in' });
    expect(await listed(membership)).toMatchObject({
      tasks: [
        { name: 'Bins in', frequency: 'weekly', sharedWith: ['Bins out'] },
        { name: 'Bins out', frequency: 'weekly', sharedWith: ['Bins in'] },
      ],
    });
  });

  it('starts a task today when no day is sent', async () => {
    const membership = await founded();
    expect(await add({ membership }, { ...vacuum, start: '' })).toEqual({
      added: 'Vacuum',
    });
  });

  it('keeps what was typed in the form, and names the fields that won’t do (UI-10)', async () => {
    const membership = await founded();
    const typed = {
      name: '   ',
      duration: '0',
      frequency: 'hourly',
      start: '2026-10-07',
      onMiss: 'never',
    };
    const refused = await add({ membership }, typed);
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 400,
      data: { invalid: ['name', 'frequency', 'duration', 'start', 'onMiss'], values: typed },
    });
    expect(await listed(membership)).toMatchObject({ tasks: [] });
  });

  it('is forbidden to who can’t change tasks (ADR-0001 §2)', async () => {
    const head = await founded();
    for (const are of [{ role: 'adult' }, { hasAccount: false }] as const) {
      const membership = { ...head, member: { ...head.member, ...are } };
      await whileThey({ ...test.context, ...head }, are, async () => {
        expect(await opened({ membership })).toBe(403);
        expect(await add({ membership }, vacuum)).toBe(403);
      });
    }
    expect(await listed(head)).toMatchObject({ tasks: [] });
  });

  it('is not found outside a household', async () => {
    expect(await opened({ membership: null })).toBe(404);
    expect(await add({ membership: null }, vacuum)).toBe(404);
  });
});
