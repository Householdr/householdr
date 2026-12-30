import { recordingLogger } from '@householdr/application/testing';
import { sessionCookie, type HouseholdSignUpContext } from '@householdr/auth';
import { signUpLinkTo, testSignInContext, totpCode } from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withoutKeys } from '#lib/testing.js';
import { actions, load } from './+page.server';

// The first step of setting up a household knows whether the sign-up link still works (ADR-0010
// §1, clarification), and asks to accept the instance's terms only where it has them (ADR-0007
// §2, clarification), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let breached = false;
let terms: HouseholdSignUpContext['terms'] = null;
vi.mock('#lib/server/auth.js', () => ({
  authContext: () =>
    Promise.resolve({
      ...test.context,
      terms,
      whatsNew: 0,
      logger: recordingLogger(),
      checkBreach: () => Promise.resolve(breached ? 'breached' : 'not-breached'),
    }),
}));

beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/**
 * Opens the page with `token` in the cookie, signed in with `session` if given, with `flags` on, on a
 * browser where `language` was chosen, if given.
 */
const open = (
  token: string | undefined,
  session: { id: string } | null = null,
  flags: Partial<App.Locals['flags']> = {},
  language?: string,
) =>
  load({
    locals: { session, flags },
    cookies: {
      get: (name: string) =>
        name === '__Host-householdr.sign-up'
          ? token
          : name === '__Host-householdr.language'
            ? language
            : undefined,
    },
  } as unknown as Parameters<typeof load>[0]);

describe('setting up a household, from a sign-up link (ADR-0007 §2)', () => {
  it('knows the address the link confirmed, and offers the languages households can have (ADR-0016 §1)', async () => {
    const token = await signUpLinkTo(test.context, 'new@example.org');
    expect(await open(token)).toEqual({
      email: 'new@example.org',
      languages: ['en'],
      chosenLanguage: null,
      terms: null,
      privacy: null,
      setup: {
        qr: expect.anything() as unknown,
        key: expect.any(String) as string,
        sealed: expect.any(String) as string,
      },
    });
  });

  it('offers Dutch too, once a language can be chosen (ADR-0016 §1, CODE-20)', async () => {
    const token = await signUpLinkTo(test.context, 'dutch@example.org');
    expect(await open(token, null, { 'choose-language': true })).toMatchObject({
      languages: ['en', 'nl'],
    });
    expect(await open(token, null, { 'choose-language': false })).toMatchObject({
      languages: ['en'],
    });
  });

  it('starts with the language chosen on this browser, once one can be (ADR-0016 §2, CODE-20)', async () => {
    const token = await signUpLinkTo(test.context, 'chose@example.org');
    const on = { 'choose-language': true };
    expect(await open(token, null, on, 'nl')).toMatchObject({ chosenLanguage: 'nl' });
    // Without a choice, or one the app doesn't have, the form follows the browser.
    expect(await open(token, null, on)).toMatchObject({ chosenLanguage: null });
    expect(await open(token, null, on, 'fr')).toMatchObject({ chosenLanguage: null });
    expect(await open(token, null, { 'choose-language': false }, 'nl')).toMatchObject({
      chosenLanguage: null,
    });
  });

  it('says when there is no link, or one that doesn’t work', async () => {
    expect(await open(undefined)).toMatchObject({ email: null });
    expect(await open('made-up')).toMatchObject({ email: null });
  });

  it('leads someone signed in without a link that works on to the start page', async () => {
    const session = { id: 'session' };
    for (const token of [undefined, 'made-up'])
      await expect(open(token, session)).rejects.toMatchObject({
        status: 303,
        location: '/',
      });
    const token = await signUpLinkTo(test.context, 'signed-in@example.org');
    expect(await open(token, session)).toMatchObject({ email: 'signed-in@example.org' });
  });

  it('links to the instance’s terms, where it has them (ADR-0021 §5, clarification)', async () => {
    terms = { url: 'https://householdr.example.org/terms', version: '2026-10-01' };
    const token = await signUpLinkTo(test.context, 'terms@example.org');
    expect(await open(token)).toMatchObject({ terms: 'https://householdr.example.org/terms' });
    terms = null;
    expect(await open(token)).toMatchObject({ terms: null });
  });

  it('links to the instance’s privacy policy, where it has one (ADR-0021 §5, clarification)', async () => {
    vi.stubEnv('PRIVACY_URL', 'https://householdr.example.org/privacy');
    const token = await signUpLinkTo(test.context, 'privacy@example.org');
    expect(await open(token)).toMatchObject({ privacy: 'https://householdr.example.org/privacy' });
    vi.unstubAllEnvs();
  });
});

describe('starting it with a password and two-factor there (ADR-0007 §2, ADR-0010 §3)', () => {
  const password = 'six wet geese cross slowly';
  /** A link that works, and the app's setup as its page shows it. */
  const opened = async (email: string) => {
    const token = await signUpLinkTo(test.context, email);
    const { setup } = (await open(token)) as { setup: { key: string; sealed: string } };
    return { token, setup, code: totpCode(setup.key, test.context.clock.now()) };
  };
  const send = async (
    token: string | undefined,
    entered: Record<string, string>,
    flags: Partial<App.Locals['flags']> = {},
  ) => {
    const body = new FormData();
    const household = { name: 'Ash Lane', country: 'BE', timeZone: 'Europe/Brussels' };
    const head = { headName: 'Robin', headLanguage: 'en', adult: 'on', terms: 'on' };
    const fields = {
      ...household,
      language: 'en',
      weekStartDay: '1',
      ...head,
      password,
      ...entered,
    };
    for (const [name, value] of Object.entries(fields)) body.set(name, value);
    const [set, deleted] = [vi.fn(), vi.fn()];
    const event = {
      locals: { flags, session: null },
      request: new Request('https://householdr.example.org/sign-up/household', {
        ...{ method: 'POST', body },
      }),
      cookies: {
        get: (name: string) => (name === '__Host-householdr.sign-up' ? token : undefined),
        ...{ set, delete: deleted },
      },
      getClientAddress: () => '192.0.2.1',
    };
    try {
      const result = await actions.create(event as unknown as Parameters<typeof actions.create>[0]);
      return { result, set, deleted };
    } catch (thrown) {
      if (isHttpError(thrown)) return { result: thrown.status, set, deleted };
      throw thrown;
    }
  };

  it('offers the app’s setup only where two-factor is (ADR-0021 §5)', async () => {
    const token = await signUpLinkTo(test.context, 'offered@example.org');
    expect(await withoutKeys(test, () => open(token))).toMatchObject({ setup: null });
    expect(await open('made-up')).toMatchObject({ setup: null });
    const { setup } = (await open(token)) as { setup: Record<string, unknown> };
    expect(Object.keys(setup).sort()).toEqual(['key', 'qr', 'sealed']);
    expect((await withoutKeys(test, () => send(token, {}))).result).toBe(404);
  });

  it('signs the new head in, shows the codes and forgets the link', async () => {
    const { token, setup, code } = await opened('founder@example.org');
    const { result, set, deleted } = await send(token, { sealed: setup.sealed, code });
    expect((result as { recoveryCodes: string[] }).recoveryCodes).toHaveLength(10);
    expect(set).toHaveBeenCalledWith(
      sessionCookie,
      expect.anything(),
      expect.objectContaining({ httpOnly: true, secure: true }),
    );
    expect(deleted).toHaveBeenCalledWith('__Host-householdr.sign-up', expect.anything());
  });

  it('creates one in Dutch, once a language can be chosen (ADR-0016 §1, §2, CODE-20)', async () => {
    const { token, setup, code } = await opened('huis@example.org');
    const inDutch = { sealed: setup.sealed, code, language: 'nl', headLanguage: 'nl' };
    const early = (await send(token, inDutch)).result;
    expect(isActionFailure(early) && early).toMatchObject({
      status: 400,
      data: { refused: { fields: ['language', 'headLanguage'] } },
    });
    const { result } = await send(token, inDutch, { 'choose-language': true });
    expect(result).toMatchObject({ recoveryCodes: expect.any(Array) as unknown });
  });

  it('keeps what was entered and the app’s setup, not the password or the code', async () => {
    const { token, setup } = await opened('again@example.org');
    const typed = { name: ' ', sealed: setup.sealed, password: 'too short', code: 'abcdef' };
    const { result } = await send(token, typed);
    expect(isActionFailure(result) && result).toMatchObject({
      status: 400,
      data: {
        refused: {
          ...{ fields: ['name'], password: 'too-short', code: 'incorrect' },
          values: { headName: 'Robin', country: 'BE', adult: true, terms: true },
          setup: { key: setup.key },
        },
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/too short|abcdef/);
  });

  it('says when the link no longer works', async () => {
    const { result } = await send('made-up', {});
    expect(isActionFailure(result) && result).toMatchObject({
      status: 410,
      data: { refused: { error: 'expired' } },
    });
  });

  it('says to try again later after too many tries, with the same setup (ADR-0017 §5)', async () => {
    const { token, setup, code } = await opened('tries@example.org');
    const again = () => send(token, { sealed: setup.sealed, code });
    breached = true;
    for (let tries = 0; tries < 10; tries++) await again();
    breached = false;
    const { result } = await again();
    expect(isActionFailure(result) && result).toMatchObject({
      status: 429,
      data: { refused: { error: 'wait', setup: { key: setup.key }, values: { name: 'Ash Lane' } } },
    });
  });
});
