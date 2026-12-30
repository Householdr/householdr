import { addTask, createHousehold, membership } from '@householdr/application';
import { followTemplate, whileThey } from '@householdr/application/testing';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newRule } from '#lib/task-schedule.js';
import { inLanguage } from '#lib/testing.js';
import { actions, load } from './+page.server';

// A task's page maps the task and the changes to it to the page, a failure or a status (TEST-4),
// against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const vacuum = {
  name: 'Vacuum',
  duration: '30',
  burden: '1',
  frequency: 'weekly',
  start: '2026-10-12',
  onMiss: 'roll over',
};

/**
 * A household in Brussels, its founding head with two factors as the guard leaves them in the
 * request (ADR-0017 §2), and a task of theirs.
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
  const membershipOf = { householdId: result.householdId, member: { ...member, twoFactor: true } };
  const task = await addTask(
    { db: test.context.db, clock: test.context.clock, ...membershipOf },
    { ...vacuum, duration: 30 },
  );
  if (!task.ok) throw new Error(`No task: ${task.error}`);
  return { membership: membershipOf, taskId: task.taskId };
};

const opened = async (locals: object, task: string, search = '') => {
  try {
    return await load({
      locals,
      params: { task },
      url: new URL(`https://householdr.example.org/${search}`),
    } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** Sends the form that saves task `task`, with `fields`, those with several values once for each. */
const saved = async (locals: object, task: string, fields: Record<string, string | string[]>) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const each of [value].flat()) body.append(name, each);
  }
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  try {
    return await actions.save({
      locals,
      params: { task },
      request,
    } as unknown as Parameters<typeof actions.save>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

describe('a task’s page (ADR-0001 §2)', () => {
  it('shows a head the task, its version and the days its first time can be', async () => {
    const { membership, taskId } = await founded();
    // The test clock reads 10:00 on 8 October 2026 in Brussels.
    expect(await opened({ membership }, taskId)).toEqual({
      household: 'Ash Lane',
      datesSaved: false,
      task: {
        ...vacuum,
        id: taskId,
        duration: 30,
        burden: 1,
        everyCount: '',
        everyUnit: 'weeks',
        // Any time that week; set times would start on the day itself, 08:00 to 20:00.
        when: 'week',
        fromDay: '0',
        fromTime: '08:00',
        toDay: '0',
        toTime: '20:00',
        version: 1,
        sharedWith: [],
        constraints: [],
        // One rule from today, should it turn to an advanced schedule (ADR-0004 §3).
        rules: [newRule('2026-10-08')],
        extraDates: [],
        exceptionDates: [],
      },
      starts: { earliest: '2026-10-08', latest: '2027-10-08' },
      dates: { earliest: '2026-10-08', latest: '2028-10-08' },
      today: '2026-10-08',
      shareable: [],
      members: [{ id: membership.member.id, name: 'Robin', child: false }],
      linkable: [],
      areas: [],
      who: { minimumAge: '', linkedTo: '', constraints: {} },
    });
  });

  it('turns a task to an advanced schedule, without a first time of its own, and shows its fields (ADR-0004 §3)', async () => {
    const { membership, taskId } = await founded();
    const advanced = {
      ...vacuum,
      version: '1',
      frequency: 'advanced',
      // Disabled with scripts, so not sent.
      start: '',
      'rule-0-kind': 'weeks',
      'rule-0-every': '2',
      'rule-0-days': ['1', '4'],
      'rule-0-start': '2026-10-12',
    };
    expect(await saved({ membership }, taskId, { ...advanced, change: 'add-extra' })).toMatchObject(
      { values: { extraDates: [''], version: 1 } },
    );
    expect(await saved({ membership }, taskId, advanced)).toEqual({ saved: true });
    expect(await opened({ membership }, taskId)).toMatchObject({
      task: {
        frequency: 'advanced',
        schedule: {
          rules: [{ kind: 'weeks', every: 2, days: [1, 4], start: '2026-10-12' }],
          extraDates: [],
          exceptionDates: [],
        },
        rules: [{ kind: 'weeks', every: '2', days: ['1', '4'], start: '2026-10-12' }],
      },
    });
  });

  it('saves who does it, and shows it again (ADR-0001 §3)', async () => {
    const { membership, taskId } = await founded();
    const robin = membership.member.id;
    const who = { ...vacuum, version: '1', minimumAge: '12', [`constraint-${robin}`]: 'bound' };
    expect(await saved({ membership }, taskId, who)).toEqual({ saved: true });
    expect(await opened({ membership }, taskId)).toMatchObject({
      who: { minimumAge: '12', constraints: { [robin]: 'bound' } },
    });
    const refused = await saved({ membership }, taskId, {
      ...who,
      version: '2',
      minimumAge: '18',
    });
    expect(isActionFailure(refused) && refused.data).toMatchObject({
      invalid: ['minimumAge'],
      values: { minimumAge: '18', constraints: { [robin]: 'bound' } },
    });
  });

  it('refuses an age that isn’t a whole number, never reading it as no age (ADR-0049 §10)', async () => {
    const { membership, taskId } = await founded();
    for (const minimumAge of ['twelve', '12,5', '0']) {
      const refused = await saved({ membership }, taskId, { ...vacuum, version: '1', minimumAge });
      expect(isActionFailure(refused) && refused).toMatchObject({
        status: 400,
        data: { invalid: ['minimumAge'], values: { minimumAge } },
      });
    }
  });

  it('saves set times, shows them, and goes back to any time that week (ADR-0004 §4)', async () => {
    const { membership, taskId } = await founded();
    const set = {
      ...vacuum,
      version: '1',
      when: 'set',
      fromDay: '-1',
      fromTime: '18:00',
      toDay: '0',
      toTime: '07:00',
    };
    expect(await saved({ membership }, taskId, set)).toEqual({ saved: true });
    const window = { from: { dayOffset: -1, time: '18:00' }, to: { dayOffset: 0, time: '07:00' } };
    expect(await opened({ membership }, taskId)).toMatchObject({
      task: { when: 'set', fromDay: '-1', fromTime: '18:00', toDay: '0', toTime: '07:00', window },
    });
    const backwards = await saved({ membership }, taskId, {
      ...set,
      version: '2',
      fromDay: '1',
    });
    expect(isActionFailure(backwards) && backwards.data).toMatchObject({ invalid: ['window'] });
    // A form without scripts sends the window too; any time that week leaves it out.
    expect(await saved({ membership }, taskId, { ...set, version: '2', when: 'week' })).toEqual({
      saved: true,
    });
    expect(await opened({ membership }, taskId)).toMatchObject({
      task: { when: 'week', window: undefined, version: 3 },
    });
  });

  it('says that the dates from a calendar file are saved, on the way back from it (ADR-0042 §1)', async () => {
    const { membership, taskId } = await founded();
    expect(await opened({ membership }, taskId)).toMatchObject({ datesSaved: false });
    expect(await opened({ membership }, taskId, '?saved=dates')).toMatchObject({
      datesSaved: true,
    });
  });

  it('saves a change, and says so', async () => {
    const { membership, taskId } = await founded();
    const changed = { ...vacuum, name: 'Hoover', frequency: 'monthly', version: '1' };
    expect(await saved({ membership }, taskId, changed)).toEqual({ saved: true });
    expect(await opened({ membership }, taskId)).toMatchObject({
      task: { name: 'Hoover', frequency: 'monthly', version: 2 },
    });
  });

  it('keeps a template’s copy following it until its name is changed (ADR-0016 §6)', async () => {
    const { membership, taskId } = await founded();
    await followTemplate({ db: test.context.db, ...membership }, taskId, 'clean-oven');
    const nameIn = async (locale: 'en' | 'nl') => {
      const shown = await inLanguage(locale, () => opened({ membership }, taskId));
      return typeof shown === 'number' ? shown : shown.task.name;
    };
    expect(await nameIn('en')).toBe('Clean the oven');
    // Saved with the name it showed, it still follows its template, in every language.
    const unchanged = { ...vacuum, name: 'Clean the oven', 'shown-name': 'Clean the oven' };
    const asShown = { ...unchanged, duration: '45', version: '1' };
    expect(await saved({ membership }, taskId, asShown)).toEqual({ saved: true });
    expect(await nameIn('nl')).toBe('De oven poetsen');
    // Any change, even of case, makes it the household's own name.
    const renamed = { ...unchanged, name: 'clean the oven', version: '2' };
    expect(await saved({ membership }, taskId, renamed)).toEqual({ saved: true });
    expect(await nameIn('nl')).toBe('clean the oven');
  });

  it('saves a task as counted from when it was last done, and shows its interval (ADR-0004 §8)', async () => {
    const { membership, taskId } = await founded();
    const counted = {
      ...vacuum,
      frequency: 'since-last-done',
      everyCount: '6',
      everyUnit: 'weeks',
      version: '1',
    };
    expect(await saved({ membership }, taskId, counted)).toEqual({ saved: true });
    expect(await opened({ membership }, taskId)).toMatchObject({
      task: {
        frequency: 'since-last-done',
        every: { count: 6, unit: 'weeks' },
        everyCount: '6',
        everyUnit: 'weeks',
        onMiss: 'roll over',
        version: 2,
      },
    });
  });

  it('keeps what was typed in the form, and names the fields that won’t do (UI-10)', async () => {
    const { membership, taskId } = await founded();
    const typed = { ...vacuum, name: ' ', duration: '0', start: '2026-10-07' };
    const refused = await saved({ membership }, taskId, { ...typed, version: '1' });
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 400,
      data: { values: { ...typed, version: 1 }, invalid: ['name', 'duration', 'start'] },
    });
  });

  it('keeps what was typed on a conflict, at the current version, with the task now (ADR-0019 §5)', async () => {
    const { membership, taskId } = await founded();
    await saved({ membership }, taskId, { ...vacuum, name: 'Hoover', version: '1' });
    const late = await saved({ membership }, taskId, {
      ...vacuum,
      duration: '45',
      version: '1',
    });
    expect(isActionFailure(late) && late).toMatchObject({
      status: 409,
      data: {
        values: { ...vacuum, duration: '45', version: 2 },
        conflict: {
          current: { ...vacuum, id: taskId, name: 'Hoover', duration: 30, burden: 1, version: 2 },
        },
      },
    });
  });

  it('is told of a new name when saved unchanged after another head renamed the task (ADR-0019 §5)', async () => {
    const own = await founded();
    const copy = await founded();
    await followTemplate({ db: test.context.db, ...copy.membership }, copy.taskId, 'clean-oven');
    for (const { membership, taskId, form } of [
      { ...own, form: vacuum },
      { ...copy, form: { ...vacuum, name: 'Clean the oven', 'shown-name': 'Clean the oven' } },
    ]) {
      const locals = { membership };
      const renamed = await saved(locals, taskId, { ...form, name: 'Hoover', version: '1' });
      expect(renamed).toEqual({ saved: true });
      const late = await saved(locals, taskId, { ...form, version: '1' });
      expect(isActionFailure(late) && late).toMatchObject({
        status: 409,
        data: {
          values: { name: form.name, version: 2 },
          conflict: { current: { name: 'Hoover' } },
        },
      });
      expect(await opened(locals, taskId)).toMatchObject({ task: { name: 'Hoover', version: 2 } });
    }
  });

  it('is not found for a task the household doesn’t have (TEST-4)', async () => {
    const { membership } = await founded();
    const theirs = await founded();
    for (const task of [theirs.taskId, crypto.randomUUID(), 'vacuum']) {
      expect(await opened({ membership }, task)).toBe(404);
      expect(await saved({ membership }, task, { ...vacuum, version: '1' })).toBe(404);
    }
  });

  it('is forbidden to anyone but a head with two factors (ADR-0001 §2)', async () => {
    const { membership, taskId } = await founded();
    const adult = { ...membership, member: { ...membership.member, role: 'adult' } };
    await whileThey({ ...test.context, ...membership }, { role: 'adult' }, async () => {
      expect(await opened({ membership: adult }, taskId)).toBe(403);
      expect(await saved({ membership: adult }, taskId, { ...vacuum, version: '1' })).toBe(403);
    });
  });

  it('is not found outside a household', async () => {
    const { taskId } = await founded();
    expect(await opened({ membership: null }, taskId)).toBe(404);
  });
});

describe('how hard a task is for the household, on its page (ADR-0003 §3c)', () => {
  it('shows a head the household’s number, and saves what they make of it', async () => {
    const { membership, taskId } = await founded();
    const locals = { membership };
    expect(await opened(locals, taskId)).toMatchObject({ task: { burden: 1 } });
    expect(await saved(locals, taskId, { ...vacuum, version: '1', burden: '1.5' })).toEqual({
      saved: true,
    });
    expect(await opened(locals, taskId)).toMatchObject({ task: { burden: 1.5, version: 2 } });
    for (const burden of ['', 'abc', '1,1,1']) {
      const refused = await saved(locals, taskId, { ...vacuum, version: '2', burden });
      expect(isActionFailure(refused) && refused).toMatchObject({
        status: 400,
        data: { invalid: ['burden'], values: { burden } },
      });
    }
    const late = await saved(locals, taskId, { ...vacuum, version: '1', burden: '3' });
    expect(isActionFailure(late) && late).toMatchObject({
      status: 409,
      data: { conflict: { current: { burden: 1.5 } }, values: { burden: '3' } },
    });
  });

  it('takes a comma too, as the reader may write it', async () => {
    const { membership, taskId } = await founded();
    const locals = { membership };
    expect(await saved(locals, taskId, { ...vacuum, version: '1', burden: '1,1' })).toEqual({
      saved: true,
    });
    expect(await opened(locals, taskId)).toMatchObject({ task: { burden: 1.1 } });
  });
});
