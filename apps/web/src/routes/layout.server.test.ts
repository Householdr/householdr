import { managedTestAccount } from '@householdr/application/testing';
import { restingCookie } from '@householdr/auth';
import { testSignInContext } from '@householdr/auth/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { inLanguage } from '#lib/testing.js';
import { load } from './+layout.server';

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());
vi.mock('#lib/server/access-keys.js', () => ({
  newAccessKeys: ({ session }: App.Locals) => Promise.resolve(session ? [kitchen] : []),
}));
const kitchen = { id: 'key', name: 'Kitchen screen', mayMark: false };

const loaded = (locals: object, route: string | null = '/security', resting?: string) =>
  load({
    ...{ locals, route: { id: route } },
    cookies: { get: (name: string) => (name === restingCookie ? resting : undefined) },
  } as unknown as Parameters<typeof load>[0]);
const flags = { reminders: true, 'children-accounts': false };
const session = {
  id: 'session',
  accountId: crypto.randomUUID(),
  name: 'Robin Peeters',
  culture: 'nl-BE',
  managed: false,
  approved: false,
  keepsTasks: false,
};

describe('the layout data', () => {
  it('passes the request’s flags to every page (ADR-0015 §3)', async () => {
    expect(await loaded({ flags, session: null })).toEqual({
      flags,
      language: 'en',
      locale: 'en',
      person: null,
      handedOver: false,
      trailFrom: null,
      languageFrom: null,
      languages: ['en'],
      mayChangeChild: false,
      childrenStay: false,
      tasksHere: null,
      newKeys: [],
      ...{ becomesOwn: null, becomesOwnNoMore: false },
    });
  });

  it('says whether this browser keeps the tasks of whoever is signed in (ADR-0050 §1)', async () => {
    const released = { ...flags, 'offline-tasks': true };
    const keeping = { ...session, keepsTasks: true };
    const said = async (of: typeof session | null, on = released, resting?: string) =>
      (await loaded({ flags: on, session: of }, '/', resting)) as unknown;
    const { accountId: account } = session;
    expect(await said(null)).toMatchObject({ tasksHere: { account: null, keeps: false } });
    expect(await said(session)).toMatchObject({ tasksHere: { account, keeps: false } });
    expect(await said(keeping)).toMatchObject({ tasksHere: { account, keeps: true } });
    // Not while it isn't released, nor where several children use the device.
    expect(await said(keeping, { ...flags, 'offline-tasks': false })).toMatchObject({
      tasksHere: null,
    });
    expect(await said(keeping, released, 'children')).toMatchObject({
      tasksHere: { account, keeps: false },
    });
  });

  it('writes values in the page’s language with the account’s conventions (ADR-0008 §6)', async () => {
    expect(await loaded({ flags, session })).toMatchObject({ locale: 'en-BE' });
    const inDutch = await inLanguage('nl', () => Promise.resolve(loaded({ flags, session })));
    expect(inDutch).toMatchObject({ language: 'nl', locale: 'nl-BE' });
  });

  it('says which languages can be chosen (ADR-0016 §2)', async () => {
    const dutch = { ...flags, 'choose-language': true };
    expect(await loaded({ flags: dutch, session })).toMatchObject({ languages: ['en', 'nl'] });
    expect(await loaded({ flags: { ...dutch, french: true }, session })).toMatchObject({
      languages: ['en', 'nl', 'fr'],
    });
  });

  it('has a managed account sign out on the security page itself, which says what it takes (§7)', async () => {
    const at = async (route: string) =>
      loaded({ flags, session: { ...session, managed: true } }, route);
    for (const route of ['/', '/security', '/households/[household]/plan', '/paused'])
      expect(await at(route), route).toMatchObject({
        person: { name: 'Robin Peeters', signsOut: false },
      });
  });

  it('has nothing of the head’s while a child has their device (ADR-0007 §4)', async () => {
    const route = '/households/[household]/members/[member]/comparisons';
    expect(await loaded({ flags, session }, `${route}/play`)).toMatchObject({
      person: null,
      handedOver: true,
      newKeys: [],
    });
    expect(await loaded({ flags, session }, route)).toMatchObject({
      person: { name: 'Robin Peeters', signsOut: true },
      handedOver: false,
    });
  });

  it('lets a child a guardian approved change with another, and nobody else (§7)', async () => {
    const released = { ...flags, 'children-accounts': true };
    const may = async (as: object, on: object = released) =>
      (
        (await loaded({ flags: on, session: { ...session, ...as } })) as object as {
          mayChangeChild: boolean;
        }
      ).mayChangeChild;
    expect(await may({ managed: true, approved: true })).toBe(true);
    // Signed in with a passkey, an adult approved on another device, and not released (CODE-20).
    expect(await may({ managed: true, approved: false })).toBe(false);
    expect(await may({ managed: false, approved: true })).toBe(false);
    expect(await may({ managed: true, approved: true }, flags)).toBe(false);
  });

  it('tells an adult on a device that children use that they stay on it (§7)', async () => {
    const released = { ...flags, 'children-accounts': true };
    const said = async (as: object | null, resting = 'a-session', on: object = released) =>
      (
        (await loaded({ flags: on, session: as }, '/', resting)) as object as {
          childrenStay: boolean;
        }
      ).childrenStay;
    expect(await said(session)).toBe(true);
    expect(await said(session, '')).toBe(false);
    expect(await said({ ...session, managed: true, approved: true })).toBe(false);
    expect(await said(null)).toBe(false);
    expect(await said(session, 'a-session', flags)).toBe(false);
  });

  it('tells of new access keys on every page that needs a session, and on no other (ADR-0025 §2)', async () => {
    const told = async (route: string | null, as: object | null = session) =>
      ((await loaded({ flags, session: as }, route)) as object as { newKeys: object[] }).newKeys;
    for (const route of ['/', '/security', '/households/[household]/plan'])
      expect(await told(route), route).toEqual([kitchen]);
    for (const route of ['/sign-in', '/invitation', null])
      expect(await told(route), String(route)).toEqual([]);
    expect(await told('/', null)).toEqual([]);
  });

  it('tells a child on every page that they take the account over, but where it says more (ADR-0043 §4)', async () => {
    const { db } = test.context;
    const child = await managedTestAccount(db);
    const taking = { ...session, accountId: child, managed: true };
    const said = async (route: string, as: object = taking) =>
      ((await loaded({ flags, session: as }, route)) as object as { becomesOwn: object | null })
        .becomesOwn;
    expect(await said('/')).toBeNull();
    await db.$client.query(
      `insert into auth.take_overs (account_id, email, started_at)
       values ($1, 'mia@example.org', '2026-10-08T10:00:00Z')`,
      [child],
    );
    for (const route of ['/', '/households/[household]/plan', '/paused'])
      expect(await said(route), route).toEqual({ day: '2026-10-15', state: 'open' });
    expect(await said('/security')).toBeNull();
    // Only the child themselves, whatever the flags say, as the worker goes on with it too.
    expect(await said('/', session)).toBeNull();
    expect(await said('/', { ...session, managed: true })).toBeNull();
    // Then that it ended, until they have seen it.
    await db.$client.query('delete from auth.take_overs where account_id = $1', [child]);
    await db.$client.query('update auth.accounts set take_over_ended = true where id = $1', [
      child,
    ]);
    const ended = async (route: string, as: object = taking) =>
      ((await loaded({ flags, session: as }, route)) as object as { becomesOwnNoMore: boolean })
        .becomesOwnNoMore;
    for (const route of ['/', '/paused']) expect(await ended(route), route).toBe(true);
    expect(await ended('/security')).toBe(false);
    expect(await ended('/', { ...session, managed: true })).toBe(false);
    expect(await ended('/', { ...taking, managed: false })).toBe(false);
  });

  it('says who is signed in, and signs them out, on every page that needs a session (ADR-0048 §2)', async () => {
    const personOn = async (route: string | null, as: object | null = session) =>
      ((await loaded({ flags, session: as }, route)) as object as { person: object | null }).person;
    for (const route of [
      '/',
      '/account',
      '/households/[household]/plan',
      '/paused',
      '/change-child',
    ]) {
      expect(await personOn(route), route).toEqual({ name: 'Robin Peeters', signsOut: true });
      expect(await personOn(route, null), route).toBeNull();
    }
    // Pages that anyone may open, one that has its own button, and an address that is no page.
    for (const route of [
      '/sign-in',
      '/sign-in/two-factor',
      '/stop-take-over',
      '/sign-up/household',
      '/invitation',
      '/signed-in',
      null,
    ])
      expect(await personOn(route), String(route)).toBeNull();
  });

  it('offers another language on the pages anyone may open, once it is released (ADR-0016 §2)', async () => {
    const released = { ...flags, 'choose-language': true };
    const from = async (route: string | null, on: object = released, as: object | null = null) =>
      (
        (await loaded({ flags: on, session: as }, route)) as object as {
          languageFrom: string | null;
        }
      ).languageFrom;
    expect(await from('/sign-in')).toBe('/sign-in');
    expect(await from('/sign-up/household')).toBe('/sign-up/household');
    // One with a token in its address isn't somewhere to come back to.
    expect(await from('/sign-up/[token]')).toBe('/sign-in');
    for (const route of ['/account', null]) expect(await from(route), String(route)).toBeNull();
    expect(await from('/sign-in', flags)).toBeNull();
    // Signed in, the account's language goes first, so a choice here would do nothing.
    for (const route of ['/sign-in', '/change-child', '/stop-take-over', '/unsubscribe'])
      expect(await from(route, released, session), route).toBeNull();
  });
});
