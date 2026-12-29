import { recordingLogger } from '@householdr/application/testing';
import { sessionCookie, type HouseholdSignUpContext } from '@householdr/auth';
import { signUpLinkTo, testSignInContext, totpCode } from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
 * Opens the page with `token` in the cookie, the flag on unless said otherwise, on a browser where
 * `language` was chosen, if given.
 */
const open = (
  token: string | undefined,
  flags: Partial<App.Locals['flags']> = { onboarding: true },
  session: { id: string } | null = null,
  language?: string,
) =>
  load({
    locals: { flags, session },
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
  it('isn’t there while its flag is off (CODE-20)', async () => {
    await expect(open('a-token', { onboarding: false })).rejects.toMatchObject({ status: 404 });
  });

  it('knows the address the link confirmed, and offers the languages households can have (ADR-0016 §1)', async () => {
    const token = await signUpLinkTo(test.context, 'new@example.org');
    expect(await open(token)).toEqual({
      email: 'new@example.org',
      languages: ['en'],
      chosenLanguage: null,
      terms: null,
      privacy: null,
      setup: null,
    });
  });

  it('starts with the language chosen on this browser, once one can be (ADR-0016 §2, CODE-20)', async () => {
    const token = await signUpLinkTo(test.context, 'chose@example.org');
    const on = { onboarding: true, 'choose-language': true };
    expect(await open(token, on, null, 'nl')).toMatchObject({ chosenLanguage: 'nl' });
    // Without a choice, or one the app doesn't have, the form follows the browser.
    expect(await open(token, on)).toMatchObject({ chosenLanguage: null });
    expect(await open(token, on, null, 'fr')).toMatchObject({ chosenLanguage: null });
    expect(await open(token, { ...on, 'choose-language': false }, null, 'nl')).toMatchObject({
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
      await expect(open(token, undefined, session)).rejects.toMatchObject({
        status: 303,
        location: '/',
      });
    const token = await signUpLinkTo(test.context, 'signed-in@example.org');
    expect(await open(token, undefined, session)).toMatchObject({ email: 'signed-in@example.org' });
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
  const on = { onboarding: true, 'two-factor': true };
  /** A link that works, and the app's setup as its page shows it. */
  const opened = async (email: string) => {
    const token = await signUpLinkTo(test.context, email);
    const { setup } = (await open(token, on)) as { setup: { key: string; sealed: string } };
    return { token, setup, code: totpCode(setup.key, test.context.clock.now()) };
  };
  const send = async (
    token: string | undefined,
    entered: Record<string, string>,
    flags: Partial<App.Locals['flags']> = on,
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

  it('offers the app’s setup only where two-factor is (CODE-20, ADR-0021 §5)', async () => {
    const token = await signUpLinkTo(test.context, 'offered@example.org');
    expect(await open(token, { onboarding: true })).toMatchObject({ setup: null });
    expect(await open('made-up', on)).toMatchObject({ setup: null });
    const { setup } = (await open(token, on)) as { setup: Record<string, unknown> };
    expect(Object.keys(setup).sort()).toEqual(['key', 'qr', 'sealed']);
    expect((await send(token, {}, { onboarding: true })).result).toBe(404);
    expect((await send(token, {}, { 'two-factor': true })).result).toBe(404);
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
