import { addOneOff, addTask, createHousehold, membership } from '@householdr/application';
import { followTemplate } from '@householdr/application/testing';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { inLanguage } from '#lib/testing.js';
import { load } from './+page.server';

// A household's tasks page maps what its members see to the page, or to a status (TEST-4), against a
// real database (TEST-11).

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
const opened = async (locals: object, url = new URL('https://householdr.example.org/')) => {
  try {
    return await load({
      locals: { flags: { 'task-list-import': false }, ...locals },
      url,
    } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** Adds a task to the household, as its page does. */
const add = async (membership: Membership, input: object) => {
  const { db, clock } = test.context;
  expect(await addTask({ db, clock, ...membership }, input)).toMatchObject({ ok: true });
};

const shelf = {
  name: 'Fix the shelf',
  duration: 30,
  date: '2026-10-14',
  onMiss: 'roll over',
};

const vacuum = {
  name: 'Vacuum',
  duration: 30,
  frequency: 'weekly',
  start: '2026-10-08',
  onMiss: 'roll over',
};
const asAdult = ({ householdId, member }: Membership) => ({
  householdId,
  member: { ...member, role: 'adult' as const },
});

describe('a household’s tasks page (ADR-0001 §1)', () => {
  it('shows a head the tasks, and what they may add', async () => {
    const membership = await founded();
    expect(await opened({ membership })).toEqual({
      household: 'Ash Lane',
      tasks: [],
      oneOffs: [],
      mayAddOneOffs: true,
      mayChangeTasks: true,
      offersList: false,
      areas: [],
      removed: false,
      added: 0,
    });
  });

  it('shows a template’s copy in each reader’s language, in order among the household’s own (ADR-0016 §6)', async () => {
    const membership = await founded();
    for (const name of ['Collect parcels', 'Oven', 'Dishes']) {
      await add(membership, { ...vacuum, name });
    }
    const listed = await opened({ membership });
    if (typeof listed === 'number') throw new Error('Not shown');
    const oven = listed.tasks.find((task) => task.name === 'Oven');
    if (!oven) throw new Error('No oven');
    await followTemplate({ db: test.context.db, ...membership }, oven.id, 'clean-oven');
    const names = async (locale: 'en' | 'nl') => {
      const shown = await inLanguage(locale, () => opened({ membership }));
      return typeof shown === 'number' ? shown : shown.tasks.map((task) => task.name);
    };
    expect(await names('en')).toEqual(['Clean the oven', 'Collect parcels', 'Dishes']);
    expect(await names('nl')).toEqual(['Collect parcels', 'De oven poetsen', 'Dishes']);
  });

  it('says a task is removed when the task’s own page leads back after removing it', async () => {
    const membership = await founded();
    const back = new URL('https://householdr.example.org/?task=removed');
    expect(await opened({ membership }, back)).toMatchObject({ removed: true });
  });

  it('says how many tasks the catalogue added when its page leads here, and nothing for anything else (ADR-0007 §2)', async () => {
    const membership = await founded();
    const count = async (query: string) => {
      const shown = await opened(
        { membership },
        new URL(`https://householdr.example.org/?${query}`),
      );
      return typeof shown === 'number' ? shown : shown.added;
    };
    expect(await count('added=3')).toBe(3);
    for (const query of [
      'added=0',
      'added=-2',
      'added=1.5',
      'added=lots',
      'added=',
      'task=added',
    ]) {
      expect(await count(query)).toBe(0);
    }
  });

  it('lists a task on an advanced schedule with its rules and days as page data (ADR-0004 §3)', async () => {
    const membership = await founded();
    const { db, clock } = test.context;
    const added = await addTask(
      { db, clock, ...membership },
      {
        ...vacuum,
        duration: 30,
        frequency: 'advanced',
        rules: [{ kind: 'weeks', every: 2, days: [1, 4], start: '2026-10-08' }],
        extraDates: ['2026-12-24'],
        exceptionDates: [],
      },
    );
    expect(added).toMatchObject({ ok: true });
    expect(await opened({ membership })).toMatchObject({
      tasks: [
        {
          name: 'Vacuum',
          frequency: 'advanced',
          schedule: {
            rules: [{ kind: 'weeks', every: 2, days: [1, 4], start: '2026-10-08' }],
            extraDates: ['2026-12-24'],
            exceptionDates: [],
          },
        },
      ],
    });
  });

  it('shows other members the tasks, and that they can’t change them (ADR-0001 §2)', async () => {
    const head = await founded();
    await add(head, vacuum);
    const adult = asAdult(head);
    expect(await opened({ membership: adult })).toMatchObject({
      tasks: [{ name: 'Vacuum' }],
      mayChangeTasks: false,
    });
  });

  it('offers a head to bring in a list, once that is released (ADR-0051 §1, CODE-20)', async () => {
    const membership = await founded();
    const flags = { 'task-list-import': true };
    expect(await opened({ membership, flags })).toMatchObject({ offersList: true });
    const adult = asAdult(membership);
    expect(await opened({ membership: adult, flags })).toMatchObject({ offersList: false });
  });

  it('has what is searched for, when the address does (ADR-0049 §4)', async () => {
    const membership = await founded();
    expect(await opened({ membership })).toMatchObject({ search: undefined });
    expect(
      await opened({ membership }, new URL('https://householdr.example.org/?search=oven')),
    ).toMatchObject({ search: 'oven' });
  });

  it('is forbidden to a member who can’t view it', async () => {
    const { householdId, member } = await founded();
    const profile = { householdId, member: { ...member, hasAccount: false } };
    expect(await opened({ membership: profile })).toBe(403);
  });

  it('is not found outside a household', async () => {
    expect(await opened({ membership: null })).toBe(404);
  });
});

describe('one-off tasks on the tasks page (ADR-0004 §4, ADR-0006 §3)', () => {
  it('lists them by date, and lets every member with an account add one', async () => {
    const head = await founded();
    const adult = asAdult(head);
    const { db, clock } = test.context;
    for (const [membership, input] of [
      [adult, shelf],
      [head, { ...shelf, name: 'Post the parcel', date: '2026-10-09', deadline: '2026-10-16' }],
    ] as const) {
      expect(await addOneOff({ db, clock, ...membership }, input)).toMatchObject({ ok: true });
    }
    expect(await opened({ membership: adult })).toMatchObject({
      oneOffs: [
        {
          name: 'Post the parcel',
          date: '2026-10-09',
          deadline: '2026-10-16',
          done: false,
          // Robin's own, as the head or as an adult (ADR-0006 §3, clarification).
          mayChange: true,
        },
        { name: 'Fix the shelf', date: '2026-10-14', deadline: undefined, mayChange: true },
      ],
      mayAddOneOffs: true,
    });
  });
});
