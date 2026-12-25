import { describe, expect, it } from 'vitest';
import { load } from './+layout.server';

const loaded = (locals: object, route: string | null = '/security') =>
  load({ locals, route: { id: route } } as unknown as Parameters<typeof load>[0]);
const flags = { 'sign-in': true };
const session = { id: 'session', accountId: 'account', culture: 'nl-BE', managed: false };

// Every page is in English for now (ADR-0016 §1).
describe('the layout data', () => {
  it('passes the request’s flags to every page (ADR-0015 §3)', async () => {
    expect(await loaded({ flags, session: null })).toEqual({
      flags,
      locale: 'en',
      signOut: false,
    });
  });

  it('writes values in the page’s language with the account’s conventions (ADR-0008 §6)', async () => {
    expect(await loaded({ flags, session })).toMatchObject({ locale: 'en-BE' });
  });

  it('has it only on the security page for a managed account, which says what it takes (§7)', async () => {
    const at = async (route: string) =>
      loaded({ flags, session: { ...session, managed: true } }, route);
    expect(await at('/security')).toMatchObject({ signOut: true });
    for (const route of ['/', '/change-child', '/households/[household]/plan', '/paused'])
      expect(await at(route), route).toMatchObject({ signOut: false });
  });

  it('has a page that needs a session end with a button to sign out (ADR-0010 §6)', async () => {
    const signsOut = async (route: string | null, as: object | null = session) =>
      ((await loaded({ flags, session: as }, route)) as { signOut: boolean }).signOut;
    for (const route of ['/', '/account', '/households/[household]/plan', '/paused']) {
      expect(await signsOut(route), route).toBe(true);
      expect(await signsOut(route, null), route).toBe(false);
    }
    // Pages that anyone may open, one that has its own button, and an address that is no page.
    for (const route of [
      '/sign-in/two-factor',
      '/sign-up/household',
      '/invitation',
      '/signed-in',
      null,
    ])
      expect(await signsOut(route), String(route)).toBe(false);
  });
});
