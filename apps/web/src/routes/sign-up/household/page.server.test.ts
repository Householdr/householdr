import type { HouseholdSignUpContext } from '@householdr/auth';
import { signUpLinkTo, testSignInContext } from '@householdr/auth/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load } from './+page.server';

// The first step of setting up a household knows whether the sign-up link still works (ADR-0010
// §1, clarification), and asks to accept the instance's terms only where it has them (ADR-0007
// §2, clarification), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let terms: HouseholdSignUpContext['terms'] = null;
vi.mock('#lib/server/auth.js', () => ({
  authContext: () => Promise.resolve({ ...test.context, terms, whatsNew: 0 }),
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
