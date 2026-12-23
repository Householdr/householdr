import {
  addTemplates,
  createHousehold,
  editTask,
  membership,
  taskToEdit,
} from '@householdr/application';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { catalogueAreaNames } from '#lib/template-names.js';
import { inLanguage } from '#lib/testing.js';
import { load } from './+page.server';
import { actions, load as loadTask } from './[task]/+page.server';

// Setup's step 5 maps the tasks that follow an outside calendar, and the days a head sets for one,
// to its pages, a failure or a status (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const on = { flags: { tasks: true, templates: true } };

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

const listed = (locals: object, search = '') => {
  const url = new URL(`https://householdr.example.org/${search}`);
  return outcome(() => load({ locals, url } as unknown as Parameters<typeof load>[0]));
};

const opened = (locals: object, task: string) =>
  outcome(() =>
    loadTask({ locals, params: { task } } as unknown as Parameters<typeof loadTask>[0]),
  );

/** Sends the form of task `task`'s days, with `fields`. */
const sent = (
  locals: { flags: object; membership: { householdId: string } },
  task: string,
  fields: [string, string][],
) => {
  const body = new FormData();
  for (const [name, value] of fields) body.append(name, value);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  const params = { household: locals.membership.householdId, task };
  type Event = Parameters<typeof actions.save>[0];
  return outcome(() => actions.save({ locals, params, request } as unknown as Event));
};

/** Every two weeks on Wednesday, from the first after the test clock's Thursday 8 October 2026. */
const wednesdays: [string, string][] = [
  ['version', '1'],
  ['rule-0-kind', 'weeks'],
  ['rule-0-every', '2'],
  ['rule-0-days', '3'],
  ['rule-0-start', '2026-10-14'],
];

describe('setup’s step 5 (ADR-0007 §2)', () => {
  it('lists the tasks that follow an outside calendar, and what the head just did', async () => {
    const { membership, bin, dinner } = await founded();
    const locals = { ...on, membership };
    expect(await listed(locals, '?added=2')).toMatchObject({
      household: 'Ash Lane',
      tasks: [{ id: bin, name: 'Put out the recycling', frequency: 'biweekly' }],
      added: 2,
      saved: undefined,
    });
    expect(await inLanguage('nl', () => listed(locals))).toMatchObject({
      tasks: [{ name: 'Het PMD buitenzetten' }],
    });
    expect(await listed(locals, `?saved=${bin}`)).toMatchObject({ saved: 'Put out the recycling' });
    // An address nobody's form made.
    expect(await listed(locals, `?saved=${dinner}&added=many`)).toMatchObject({
      added: 0,
      saved: undefined,
    });
  });

  it('shows a task’s simple frequency as a rule, its weekdays and first date still to give', async () => {
    const { membership, bin, dinner } = await founded();
    const locals = { ...on, membership };
    expect(await opened(locals, bin)).toEqual({
      household: 'Ash Lane',
      task: {
        name: 'Put out the recycling',
        duration: 5,
        frequency: 'biweekly',
        every: undefined,
        schedule: undefined,
        start: '2026-10-08',
        onMiss: 'lapse',
        window: { from: { dayOffset: -1, time: '18:00' }, to: { dayOffset: 0, time: '07:00' } },
        sharedWith: [],
      },
      values: {
        rules: [{ kind: 'weeks', every: '2', days: [], which: [], day: '1', start: '' }],
        extraDates: [],
        exceptionDates: [],
        ownDates: '',
        version: 1,
      },
      starts: { earliest: '2026-10-08', latest: '2027-10-08' },
      dates: { earliest: '2026-10-08', latest: '2028-10-08' },
    });
    expect(await opened(locals, dinner)).toBe(404);
  });

  it('saves its days, then leads back to the list', async () => {
    const { membership, bin } = await founded();
    const locals = { ...on, membership };
    expect(await sent(locals, bin, wednesdays)).toBe(
      `/households/${membership.householdId}/tasks/calendar?saved=${bin}`,
    );
    expect(await opened(locals, bin)).toMatchObject({
      values: { rules: [{ every: '2', days: ['3'], start: '2026-10-14' }], version: 2 },
    });
  });

  it('shows the day of the month it is on, which its form asks for again', async () => {
    const { membership, bin } = await founded();
    const locals = { ...on, membership };
    const monthly: [string, string][] = [
      ['version', '1'],
      ['rule-0-kind', 'months'],
      ['rule-0-every', '1'],
      ['rule-0-start', '2026-10-15'],
    ];
    expect(await sent(locals, bin, monthly)).toContain('?saved=');
    // Stored as its simple frequency is, so the two can't be told apart (ADR-0004 §3).
    expect(await opened(locals, bin)).toMatchObject({
      task: { frequency: 'monthly', start: '2026-10-15' },
      values: { rules: [{ kind: 'months', every: '1', start: '' }] },
    });
  });

  it('takes no two-weekly days without the first date, which says which weeks (ADR-0004 §3)', async () => {
    const { membership, bin } = await founded();
    const locals = { ...on, membership };
    const undated = wednesdays.map(([field, value]): [string, string] => [
      field,
      field === 'rule-0-start' ? '' : value,
    ]);
    expect(await sent(locals, bin, undated)).toMatchObject({
      status: 400,
      data: { invalid: ['rules'], values: { rules: [{ days: ['3'], start: '' }] } },
    });
  });

  it('gives a task dates of its own when asked, leaving the task that shared them (ADR-0004 §1)', async () => {
    const { membership, bin, dinner } = await founded();
    const locals = { ...on, membership };
    const context = { db: test.context.db, clock: test.context.clock, ...membership };
    const shared = await editTask(context, {
      ...{ taskId: dinner, version: 1, duration: 45, frequency: 'shared', sharedWith: bin },
      onMiss: 'lapse',
    });
    expect(shared).toEqual({ ok: true });
    expect(await opened(locals, bin)).toMatchObject({ task: { sharedWith: ['Cook dinner'] } });
    // Kept when a row is added first.
    expect(
      await sent(locals, bin, [...wednesdays, ['ownDates', 'on'], ['change', 'add-extra']]),
    ).toMatchObject({ values: { ownDates: 'on' } });
    expect(await sent(locals, bin, [...wednesdays, ['ownDates', 'on']])).toContain('?saved=');
    expect(await opened(locals, bin)).toMatchObject({
      task: { sharedWith: [] },
      values: { rules: [{ days: ['3'] }] },
    });
    const other = await taskToEdit(context, { taskId: dinner });
    expect(other).toMatchObject({ ok: true, task: { frequency: 'biweekly', sharedWith: [] } });
  });

  it('adds a row without saving, and keeps what was sent when it won’t do (UI-10)', async () => {
    const { membership, bin, dinner } = await founded();
    const locals = { ...on, membership };
    expect(await sent(locals, bin, [...wednesdays, ['change', 'add-extra']])).toMatchObject({
      values: { rules: [{ days: ['3'] }], extraDates: [''], version: 1 },
    });
    const noDays = wednesdays.filter(([field]) => field !== 'rule-0-days');
    expect(await sent(locals, bin, noDays)).toMatchObject({
      status: 400,
      data: { invalid: ['rules'], values: { rules: [{ every: '2', days: [] }] } },
    });
    await sent(locals, bin, wednesdays);
    // From the version before it: someone else set other days meanwhile (ADR-0019 §5).
    expect(await sent(locals, bin, [...wednesdays, ['rule-0-days', '5']])).toMatchObject({
      status: 409,
      data: {
        values: { rules: [{ days: ['3', '5'] }], version: 2 },
        conflict: { current: { schedule: { rules: [{ days: [3] }] } } },
      },
    });
    expect(await sent(locals, dinner, wednesdays)).toBe(404);
  });

  it('is there for heads only, and only with its flag and the tasks’', async () => {
    const { membership, bin } = await founded();
    const adult = { ...membership, member: { ...membership.member, role: 'adult' } };
    const refusals = [
      [{ ...on, membership: adult }, 403],
      [{ flags: { tasks: true, templates: false }, membership }, 404],
      [{ flags: { tasks: false, templates: true }, membership }, 404],
    ] as const;
    for (const [locals, status] of refusals) {
      expect(await listed(locals)).toBe(status);
      expect(await opened(locals, bin)).toBe(status);
      expect(await sent(locals, bin, wednesdays)).toBe(status);
    }
  });
});
