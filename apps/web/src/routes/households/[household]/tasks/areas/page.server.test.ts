import { createHousehold, membership } from '@householdr/application';
import { catalogueArea, whileThey } from '@householdr/application/testing';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { inLanguage } from '#lib/testing.js';
import { actions, load } from './+page.server';

// A household's areas page maps what its members see to the page, or to a status, and its forms to
// their results (TEST-4), against a real database (TEST-11).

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

const opened = async (locals: object) => {
  try {
    return await load({ locals } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** Sends the form of `action` with `fields`. */
const sent = async (
  action: keyof typeof actions,
  locals: object,
  fields: Record<string, string>,
) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  type Event = Parameters<(typeof actions)[typeof action]>[0];
  try {
    return await actions[action]({ locals, request } as unknown as Event);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** The area the page shows as `name`. */
const areaOf = async (locals: object, name: string) => {
  const page = await opened(locals);
  const area = typeof page === 'number' ? undefined : page.areas.find((a) => a.name === name);
  if (!area) throw new Error(`No area ${name}`);
  return area;
};

describe('a household’s areas page (ADR-0001 §1, clarification)', () => {
  it('adds, renames and removes areas, and shows them', async () => {
    const membership = await founded();
    const locals = { membership };
    expect(await opened(locals)).toEqual({ household: 'Ash Lane', areas: [], mayChange: true });
    expect(await sent('add', locals, { name: 'Kitchen' })).toEqual({ added: 'Kitchen' });
    const page = await opened(locals);
    if (typeof page === 'number') throw new Error(`No page: ${String(page)}`);
    const [kitchen] = page.areas;
    if (!kitchen) throw new Error('No area');
    expect(await sent('rename', locals, { areaId: kitchen.id, name: 'Galley' })).toEqual({
      renamed: 'Galley',
    });
    expect(await sent('remove', locals, { areaId: kitchen.id })).toEqual({ removed: 'Galley' });
    expect(await sent('remove', locals, { areaId: kitchen.id })).toBe(404);
  });

  it('keeps what was typed, and says why it won’t do (UI-10)', async () => {
    const membership = await founded();
    const locals = { membership };
    await sent('add', locals, { name: 'Kitchen' });
    const kitchen = await areaOf(locals, 'Kitchen');
    const taken = await sent('add', locals, { name: 'kitchen' });
    expect(isActionFailure(taken) && taken.data).toEqual({
      problem: 'taken',
      areaId: undefined,
      name: 'kitchen',
      takenBy: kitchen.id,
    });
    const empty = await sent('add', locals, { name: ' ' });
    expect(isActionFailure(empty) && empty.data).toMatchObject({
      problem: 'invalid',
      takenBy: undefined,
    });
    // A name emptied is refused, from a form that sends the name it showed or not.
    const forms: Record<string, string>[] = [{}, { 'shown-name': 'Kitchen' }];
    for (const shown of forms) {
      const emptied = await sent('rename', locals, { areaId: kitchen.id, name: ' ', ...shown });
      expect(isActionFailure(emptied) && emptied.data).toMatchObject({ problem: 'invalid' });
    }
  });

  it('keeps a catalogue area following the reader until it is renamed (ADR-0007 §6)', async () => {
    const membership = await founded();
    const locals = { membership };
    const areaId = await catalogueArea({ db: test.context.db, ...membership }, 'kitchen');
    const nameIn = async (locale: 'en' | 'nl') => {
      const shown = await inLanguage(locale, () => opened(locals));
      return typeof shown === 'number' ? shown : shown.areas.map(({ name }) => name);
    };
    expect(await nameIn('nl')).toEqual(['Keuken']);
    const asShown = { areaId, name: 'Kitchen', 'shown-name': 'Kitchen' };
    expect(await inLanguage('en', () => sent('rename', locals, asShown))).toEqual({
      renamed: 'Kitchen',
    });
    expect(await nameIn('nl')).toEqual(['Keuken']);
    const renamed = { ...asShown, name: 'Kookhoek' };
    expect(await sent('rename', locals, renamed)).toEqual({ renamed: 'Kookhoek' });
    expect(await nameIn('en')).toEqual(['Kookhoek']);
  });

  it('never puts an old name back when saved unchanged after another head renamed it', async () => {
    const membership = await founded();
    const locals = { membership };
    await sent('add', locals, { name: 'Shed' });
    const kitchen = await catalogueArea({ db: test.context.db, ...membership }, 'kitchen');
    for (const [areaId, was, now] of [
      [(await areaOf(locals, 'Shed')).id, 'Shed', 'Garage'],
      [kitchen, 'Kitchen', 'Galley'],
    ] as const) {
      const form = { areaId, name: was, 'shown-name': was };
      expect(await sent('rename', locals, { ...form, name: now })).toEqual({ renamed: now });
      // Areas have no version: the page says what it is called now.
      expect(await sent('rename', locals, form)).toEqual({ renamed: now });
      expect((await areaOf(locals, now)).id).toBe(areaId);
    }
  });

  it('keeps names apart from the catalogue areas as the household reads them, not the head (ADR-0007 §6, clarification)', async () => {
    const membership = await founded();
    const locals = { membership };
    const kitchen = await catalogueArea({ db: test.context.db, ...membership }, 'kitchen');
    // A head reading in Dutch, in a household in English, who reads that area as "Keuken".
    const taken = await inLanguage('nl', () => sent('add', locals, { name: 'kitchen' }));
    expect(isActionFailure(taken) && taken.data).toMatchObject({
      problem: 'taken',
      takenBy: kitchen,
    });
    expect(await inLanguage('nl', () => sent('add', locals, { name: 'Keuken' }))).toEqual({
      added: 'Keuken',
    });
    const page = await opened(locals);
    const keuken =
      typeof page === 'number' ? undefined : page.areas.find((a) => a.name === 'Keuken');
    if (!keuken) throw new Error('No area');
    const renamed = await inLanguage('nl', () =>
      sent('rename', locals, { areaId: keuken.id, name: 'KITCHEN', 'shown-name': 'Keuken' }),
    );
    expect(isActionFailure(renamed) && renamed.data).toMatchObject({ problem: 'taken' });
  });

  it('shows other members the areas but changes none of theirs', async () => {
    const founding = await founded();
    const adult = { ...founding, member: { ...founding.member, role: 'adult' } };
    await whileThey({ ...test.context, ...founding }, { role: 'adult' }, async () => {
      expect(await opened({ membership: adult })).toMatchObject({ mayChange: false });
      expect(await sent('add', { membership: adult }, { name: 'Garden' })).toBe(403);
    });
  });

  it('is not found outside a household', async () => {
    expect(await opened({ membership: null })).toBe(404);
    expect(await sent('add', { membership: null }, { name: 'Garden' })).toBe(404);
  });
});
