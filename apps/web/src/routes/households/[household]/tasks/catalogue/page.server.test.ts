import { addArea, createHousehold, listAreas, membership } from '@householdr/application';
import { whileThey } from '@householdr/application/testing';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { catalogueAreaNames } from '#lib/template-names.js';
import { inLanguage } from '#lib/testing.js';
import { actions, load } from './+page.server';

// The catalogue page maps what a head can add to the page, or to a status, and its form to the task
// list or to why it won't do (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/** A household in Brussels and its founding head, with two factors, as the guard leaves them. */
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

const opened = async (locals: object, answers = '') => {
  const url = new URL(`https://householdr.example.org/${answers}`);
  try {
    return await load({ locals, url } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** The page's data, which must be there. */
const shown = async (locals: object, answers?: string) => {
  const page = await opened(locals, answers);
  if (typeof page === 'number') throw new Error(`No page: ${String(page)}`);
  return page;
};

/** Sends the form with `fields`, each name once or, for the ticks, any number of times. */
const sent = async (
  locals: { membership: { householdId: string } },
  fields: [string, string][],
) => {
  const body = new FormData();
  for (const [name, value] of fields) body.append(name, value);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  type Event = Parameters<typeof actions.add>[0];
  const params = { household: locals.membership.householdId };
  try {
    return await actions.add({ locals, request, params } as unknown as Event);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return { status: thrown.status, location: thrown.location };
    throw thrown;
  }
};

describe('the catalogue page (ADR-0007 §2 step 4, §6)', () => {
  it('shows a head every template by area, in the reader’s language, with how often and how long', async () => {
    const membership = await founded();
    const locals = { membership };
    const page = await shown(locals);
    // The test clock reads 10:00 on 8 October 2026 in Brussels.
    expect(page).toMatchObject({ household: 'Ash Lane', today: '2026-10-08' });
    expect(page.areas.map(({ area }) => area)).toEqual([
      'kitchen',
      'bathroom',
      'living-spaces',
      'bedrooms',
      'laundry',
      'waste',
      'outdoor',
      'pets',
      'admin',
    ]);
    const [kitchen] = page.areas;
    expect(kitchen?.name).toBe('Kitchen');
    expect(kitchen?.templates[0]).toEqual({
      key: 'cook-dinner',
      name: 'Cook dinner',
      description: expect.any(String) as unknown,
      duration: 45,
      frequency: 'daily',
      listed: true,
      preselected: true,
    });
    expect(kitchen?.templates.find(({ key }) => key === 'clean-oven')).toMatchObject({
      name: 'Clean the oven',
      duration: 45,
      frequency: 'since-last-done',
      every: { count: 3, unit: 'months' },
    });
    const dutch = await inLanguage('nl', () => shown(locals));
    expect(dutch.areas[0]?.name).toBe('Keuken');
    expect(dutch.areas[0]?.templates[0]).toMatchObject({ name: 'Avondeten koken' });
  });

  it('reads the answers about the home from its address (ADR-0007 §2 step 3)', async () => {
    const membership = await founded();
    const locals = { membership };
    const preselected = async (answers?: string) => {
      const page = await shown(locals, answers);
      const offers = page.areas.flatMap(({ templates }) => templates);
      return {
        home: page.home,
        keys: offers.filter((offer) => offer.preselected).map(({ key }) => key),
      };
    };
    const skipped = await preselected();
    expect(skipped.home).toEqual([]);
    expect(skipped.keys).not.toContain('mow-lawn');
    const garden = await preselected('?home=&home=garden');
    expect(garden.home).toEqual(['garden']);
    expect(garden.keys).toContain('mow-lawn');
    // None of them, as answered.
    expect(await preselected('?home=')).toEqual(skipped);
    // An address nobody's form made.
    expect(await opened(locals, '?home=pool')).toBe(400);
    // Whether they were given, which the page's form then sends along.
    expect((await shown(locals)).answered).toBe(false);
    expect((await shown(locals, '?home=')).answered).toBe(true);
  });

  it('adds the ticked templates, then leads to the task list, which no longer lists them here', async () => {
    const membership = await founded();
    const locals = { membership };
    const result = await sent(locals, [
      ['template', 'cook-dinner'],
      ['template', 'clean-oven'],
      ['template', 'dust'],
      ['lastDone-clean-oven', '2026-08-08'],
      // Nobody knows when the dusting was last done.
      ['lastDone-dust', ''],
      // A day next to a template not ticked is left out.
      ['lastDone-clean-fridge', '2026-10-01'],
    ]);
    expect(result).toEqual({
      status: 303,
      location: `/households/${membership.householdId}/tasks?added=3`,
    });
    const page = await shown(locals);
    const listed = page.areas.flatMap(({ templates }) => templates.map(({ key }) => key));
    expect(listed).not.toContain('cook-dinner');
    expect(listed).not.toContain('clean-oven');
    expect(listed).not.toContain('dust');
    expect(listed).toContain('clean-fridge');
  });

  it('leads to step 5 in setup when a task it adds follows an outside calendar (ADR-0007 §2)', async () => {
    const membership = await founded();
    const result = await sent({ membership }, [
      ['template', 'cook-dinner'],
      ['template', 'bin-paper'],
    ]);
    expect(result).toEqual({
      status: 303,
      location: `/households/${membership.householdId}/tasks/calendar?added=2`,
    });
  });

  it('keeps what was ticked and typed, and says why it won’t do (UI-10)', async () => {
    const membership = await founded();
    const locals = { membership };
    const refused = async (fields: [string, string][]) => {
      const result = await sent(locals, fields);
      return isActionFailure(result) ? result.data : result;
    };
    expect(await refused([['lastDone-dust', '2026-10-01']])).toEqual({
      problem: 'none',
      templates: [],
      chosen: [],
      lastDone: { dust: '2026-10-01' },
    });
    expect(
      await refused([
        ['template', 'clean-oven'],
        ['template', 'dust'],
        ['lastDone-clean-oven', '2026-10-09'],
        ['lastDone-dust', '2026-10-08'],
      ]),
    ).toEqual({
      problem: 'after-today',
      templates: ['clean-oven'],
      chosen: ['clean-oven', 'dust'],
      lastDone: { 'clean-oven': '2026-10-09', dust: '2026-10-08' },
    });
    await sent(locals, [['template', 'cook-dinner']]);
    // As when the form is sent twice, or by two heads at once (ADR-0007 §2, clarification).
    expect(
      await refused([
        ['template', 'cook-dinner'],
        ['template', 'mop'],
      ]),
    ).toEqual({
      problem: 'added',
      templates: ['cook-dinner'],
      chosen: ['cook-dinner', 'mop'],
      lastDone: {},
    });
    expect(await refused([['template', 'make-the-bed']])).toMatchObject({ problem: 'invalid' });
    expect(
      await refused([
        ['template', 'mop'],
        ['lastDone-mop', '2026-10-01'],
      ]),
    ).toMatchObject({
      problem: 'invalid',
    });
  });

  it('searches without scripts, and loses nothing ticked or typed (CODE-13, UI-10)', async () => {
    const membership = await founded();
    const body = new FormData();
    for (const [name, value] of [
      ['search', 'oven'],
      ['template', 'cook-dinner'],
      ['template', 'dust'],
      ['lastDone-dust', '2026-10-01'],
      ['lastDone-clean-oven', ''],
    ] as const) {
      body.append(name, value);
    }
    const request = new Request('https://householdr.example.org/', { method: 'POST', body });
    const locals = { membership };
    expect(
      await actions.search({ locals, request } as unknown as Parameters<typeof actions.search>[0]),
    ).toEqual({
      search: 'oven',
      chosen: ['cook-dinner', 'dust'],
      lastDone: { dust: '2026-10-01' },
    });
    // It adds nothing: all of it is still offered.
    const page = await shown(locals);
    const listed = page.areas.flatMap(({ templates }) => templates.map(({ key }) => key));
    expect(listed).toContain('cook-dinner');
  });

  it('matches the catalogue’s areas by the household’s language, not the head’s (ADR-0007 §6, clarification)', async () => {
    const membership = await founded();
    const locals = { membership };
    const context = { db: test.context.db, clock: test.context.clock, ...membership };
    await addArea(context, { name: 'Kitchen', areaNames: catalogueAreaNames() });
    // The household reads the catalogue's kitchen as "Kitchen", whoever adds it.
    const page = await inLanguage('nl', () => shown(locals));
    expect(page.areas[0]).toMatchObject({ area: 'kitchen', name: 'Kitchen' });
    const result = await inLanguage('nl', () => sent(locals, [['template', 'cook-dinner']]));
    expect(result).toMatchObject({ status: 303 });
    const areas = await listAreas(context);
    expect(areas.ok && areas.areas.map(({ name }) => name)).toEqual(['Kitchen']);
  });

  it('is there for heads only', async () => {
    const founding = await founded();
    const adult = { ...founding, member: { ...founding.member, role: 'adult' } };
    await whileThey({ ...test.context, ...founding }, { role: 'adult' }, async () => {
      expect(await opened({ membership: adult })).toBe(403);
      expect(await sent({ membership: adult }, [['template', 'mop']])).toBe(403);
    });
  });

  it('is not found outside a household', async () => {
    expect(await opened({ membership: null })).toBe(404);
  });
});
