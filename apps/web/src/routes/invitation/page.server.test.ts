import {
  addAdult,
  addChild,
  createHousehold,
  invite,
  membership,
  viewHousehold,
} from '@householdr/application';
import { recordingLogger, settableFlags } from '@householdr/application/testing';
import { sessionCookie, type InvitationSignUpContext } from '@householdr/auth';
import {
  createTestAccount,
  signUpLinkTo,
  startTestQueue,
  testSignInContext,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withoutKeys } from '#lib/testing.js';
import { actions, load } from './+page.server';

// The page an invitation link leads to maps the invitation to the page, a redirect or a status
// (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: Awaited<ReturnType<typeof startTestQueue>>;
let breached = false;
let terms: InvitationSignUpContext['terms'] = null;
vi.mock('#lib/server/auth.js', () => ({
  authContext: () =>
    Promise.resolve({
      ...test.context,
      terms,
      queue,
      whatsNew: 0,
      logger: recordingLogger(),
      checkBreach: () => Promise.resolve(breached ? 'breached' : 'not-breached'),
    }),
}));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const newAccount = () =>
  createTestAccount(test.context.auth, {
    email: `sam-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });

const added = {
  adult: async (context: Parameters<typeof addAdult>[0]) => {
    const kim = await addAdult(context, { name: 'Kim' });
    if (!kim.ok) throw new Error('No profile');
    return kim.memberId;
  },
  child: async (context: Parameters<typeof addAdult>[0]) => {
    const consentText = { text: 'I agree.', language: 'en' };
    await addChild(
      { ...context, consentText },
      { name: 'Mia', birthDate: '2013-10-08', consent: true },
    );
    const viewed = await viewHousehold(context);
    const mia = viewed.ok && viewed.members.find(({ role }) => role === 'child');
    if (!mia) throw new Error('No profile');
    return mia.id;
  },
};

/** Ash Lane, its head's account, and a link for Kim's profile there, or for the child Mia's. */
const invited = async (who: 'adult' | 'child' = 'adult', language = 'en') => {
  const head = await newAccount();
  const created = await createHousehold(
    {
      db: test.context.db,
      actor: { account: head, twoFactor: true },
      account: { id: head, managed: false, guardians: [] },
      flags: settableFlags({ 'choose-language': true }),
    },
    {
      name: 'Ash Lane',
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language,
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!created.ok) throw new Error('No household');
  const member = await membership(test.context, head, created.householdId);
  if (!member) throw new Error('Not a member');
  const context = {
    ...test.context,
    householdId: created.householdId,
    member: { ...member, twoFactor: true },
  };
  const link = await invite({ ...context, children: true }, { member: await added[who](context) });
  if (!link.ok) throw new Error('No link');
  return { head, householdId: created.householdId, token: link.token };
};

/**
 * A request with `token` in the invitation cookie, signed in as `accountId` if given, with
 * `signUpToken` in the sign-up link's cookie if given, from a browser where `language` was chosen, if
 * given.
 */
const request = (
  token: string | undefined,
  accountId?: string,
  signUpToken?: string,
  language?: string,
) => {
  const deleted = vi.fn();
  const event = {
    locals: {
      flags: {},
      session: accountId ? { id: crypto.randomUUID(), accountId } : null,
    },
    cookies: {
      get: (name: string) =>
        name === '__Host-householdr.invitation'
          ? token
          : name === '__Host-householdr.sign-up'
            ? signUpToken
            : name === '__Host-householdr.language'
              ? language
              : undefined,
      delete: deleted,
    },
  };
  return { event, deleted };
};

const run = async <T>(call: () => Promise<T>) => {
  try {
    return await call();
  } catch (thrown) {
    if (isRedirect(thrown)) return `→ ${thrown.location}`;
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};
const opened = (event: object) => run(() => load(event as Parameters<typeof load>[0]));
const accepted = (event: object) =>
  run(() => actions.accept(event as Parameters<typeof actions.accept>[0]));

describe('the invitation page (ADR-0010 §5)', () => {
  it('shows what the link invites to, and whether someone is signed in to accept it', async () => {
    const { token } = await invited();
    expect(await opened(request(token).event)).toEqual({
      invitation: { household: 'Ash Lane', profile: 'Kim' },
      signedIn: false,
      signUp: null,
    });
    expect(await opened(request(token, await newAccount()).event)).toMatchObject({
      signedIn: true,
    });
  });

  it('asks someone signed out with a confirmed address to create their account (ADR-0010 §1)', async () => {
    const { token } = await invited();
    const signUpToken = await signUpLinkTo(test.context, 'sam@example.org');
    expect(await opened(request(token, undefined, signUpToken).event)).toMatchObject({
      signUp: { email: 'sam@example.org', languages: ['en'], terms: null, privacy: null },
    });
    // A head with a password has to know when the server has no two-factor (ADR-0037 §1).
    const offering = () => opened(request(token, undefined, signUpToken).event);
    expect(await offering()).toMatchObject({ signUp: { twoFactorOffered: true } });
    expect(await withoutKeys(test, offering)).toMatchObject({
      signUp: { twoFactorOffered: false },
    });
    // Signed in, the account accepts as it is.
    const signedIn = request(token, await newAccount(), signUpToken);
    expect(await opened(signedIn.event)).toMatchObject({ signUp: null });
  });

  it('starts the account with the household’s language, once it is offered (ADR-0016 §1, §2)', async () => {
    const { token } = await invited('adult', 'nl');
    const signUpToken = await signUpLinkTo(test.context, 'dutch@example.org');
    const { event } = request(token, undefined, signUpToken);
    expect(await opened(event)).toMatchObject({ signUp: { languages: ['en'], language: 'en' } });
    const flags = { 'choose-language': true };
    const offered = { ...event, locals: { ...event.locals, flags } };
    expect(await opened(offered)).toMatchObject({
      signUp: { languages: ['en', 'nl'], language: 'nl' },
    });
  });

  it('starts it with the language chosen on this browser instead, if one is (ADR-0016 §2, CODE-20)', async () => {
    const { token } = await invited('adult', 'nl');
    const signUpToken = await signUpLinkTo(test.context, 'sam@example.org');
    const { event } = request(token, undefined, signUpToken, 'en');
    const flags = { ...event.locals.flags, 'choose-language': true };
    expect(await opened({ ...event, locals: { ...event.locals, flags } })).toMatchObject({
      signUp: { languages: ['en', 'nl'], language: 'en' },
    });
  });

  it('links to the instance’s terms for the new account to accept, where it has them (ADR-0010 §1, clarification)', async () => {
    const { token } = await invited();
    const signUpToken = await signUpLinkTo(test.context, 'terms@example.org');
    terms = { url: 'https://householdr.example.org/terms', version: '2026-10-01' };
    expect(await opened(request(token, undefined, signUpToken).event)).toMatchObject({
      signUp: { terms: 'https://householdr.example.org/terms' },
    });
    terms = null;
    expect(await opened(request(token, undefined, signUpToken).event)).toMatchObject({
      signUp: { terms: null },
    });
  });

  it('links to the instance’s privacy policy, where it has one (ADR-0021 §5, clarification)', async () => {
    const { token } = await invited();
    const signUpToken = await signUpLinkTo(test.context, 'privacy@example.org');
    vi.stubEnv('PRIVACY_URL', 'https://householdr.example.org/privacy');
    expect(await opened(request(token, undefined, signUpToken).event)).toMatchObject({
      signUp: { privacy: 'https://householdr.example.org/privacy' },
    });
    vi.unstubAllEnvs();
  });

  it('forgets a link that doesn’t work', async () => {
    for (const token of [undefined, 'not-a-link']) {
      const { event, deleted } = request(token);
      expect(await opened(event)).toEqual({ invitation: null, signedIn: false, signUp: null });
      expect(deleted).toHaveBeenCalledWith('__Host-householdr.invitation', expect.anything());
    }
  });

  it('leads someone signed in without a link on to the start page', async () => {
    const accountId = await newAccount();
    expect(await opened(request(undefined, accountId).event)).toBe('→ /');
    // A link that doesn't work says so, whoever opens it.
    expect(await opened(request('not-a-link', accountId).event)).toMatchObject({
      invitation: null,
      signedIn: true,
    });
  });

  it('sends someone signed out to sign in, and back here afterwards', async () => {
    const { token } = await invited();
    expect(await accepted(request(token).event)).toBe('→ /sign-in?next=invitation');
  });

  it('joins the household and goes there, forgetting the link', async () => {
    const { token, householdId } = await invited();
    const { event, deleted } = request(token, await newAccount());
    expect(await accepted(event)).toBe(`→ /households/${householdId}`);
    expect(deleted).toHaveBeenCalledWith('__Host-householdr.invitation', expect.anything());
  });

  it('is a child’s only while children’s accounts are released, and for no adult’s account (§5)', async () => {
    const { token } = await invited('child');
    const reader = await newAccount();
    const off = request(token, reader);
    expect(await opened(off.event)).toMatchObject({ invitation: null });
    const on = () => {
      const { event } = request(token, reader);
      const flags = { ...event.locals.flags, 'children-accounts': true };
      return { ...event, locals: { ...event.locals, flags } };
    };
    expect(await opened(on())).toMatchObject({
      invitation: { household: 'Ash Lane', profile: 'Mia' },
    });
    const refused = await accepted(on());
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 409,
      data: { error: 'for-a-child' },
    });
    // The link still works, for the child.
    expect(await opened(on())).toMatchObject({ invitation: { profile: 'Mia' } });
  });

  it('says when the account is already a member, or the link no longer works', async () => {
    const { token, head } = await invited();
    const already = await accepted(request(token, head).event);
    expect(isActionFailure(already) && already).toMatchObject({
      status: 409,
      data: { error: 'member' },
    });
    const gone = await accepted(request('x'.repeat(43), await newAccount()).event);
    expect(isActionFailure(gone) && gone).toMatchObject({
      status: 410,
      data: { error: 'expired' },
    });
  });
});

describe('creating the account with a password there (ADR-0010 §1, §5)', () => {
  const password = 'six wet geese cross slowly';
  const send = async (
    { event, deleted }: ReturnType<typeof request>,
    entered: Record<string, string> = {},
  ) => {
    const body = new FormData();
    const fields = { name: 'Sam', language: 'en', terms: 'on', password, ...entered };
    for (const [name, value] of Object.entries(fields)) body.set(name, value);
    const set = vi.fn();
    const posted = {
      ...event,
      request: new Request('https://householdr.example.org/invitation', { method: 'POST', body }),
      cookies: { ...event.cookies, set },
      getClientAddress: () => '192.0.2.1',
    };
    const result = await run(() =>
      actions.create(posted as unknown as Parameters<typeof actions.create>[0]),
    );
    return { result, set, deleted, locals: posted.locals };
  };

  it('joins, signed in, shows the codes and forgets both links', async () => {
    const { token, householdId } = await invited();
    const signUpToken = await signUpLinkTo(test.context, 'geese@example.org');
    const other = await newAccount();
    const joined = await send(request(token, other, signUpToken));
    expect(joined.result).toMatchObject({ joined: { household: householdId } });
    const { recoveryCodes } = (joined.result as { joined: { recoveryCodes: string[] } }).joined;
    expect(recoveryCodes).toHaveLength(10);
    expect(joined.set).toHaveBeenCalledWith(
      sessionCookie,
      expect.anything(),
      expect.objectContaining({ httpOnly: true, secure: true }),
    );
    for (const cookie of ['__Host-householdr.sign-up', '__Host-householdr.invitation']) {
      expect(joined.deleted).toHaveBeenCalledWith(cookie, expect.anything());
    }
    // Nor does the page lead on past the codes for whoever was signed in here until then.
    expect(joined.locals.session).toBeNull();
  });

  it('joins in Dutch, once a language can be chosen (ADR-0016 §1, §2, CODE-20)', async () => {
    const { token, householdId } = await invited('adult', 'nl');
    const signUpToken = await signUpLinkTo(test.context, 'ganzen@example.org');
    const { event, deleted } = request(token, undefined, signUpToken);
    const flags = { 'choose-language': true };
    const inDutch = { event: { ...event, locals: { ...event.locals, flags } }, deleted };
    const { result } = await send(inDutch, { language: 'nl' });
    expect(result).toMatchObject({ joined: { household: householdId } });
  });

  it('keeps what was entered, except the password', async () => {
    const { token } = await invited();
    const signUpToken = await signUpLinkTo(test.context, 'kept@example.org');
    const { result, set } = await send(request(token, undefined, signUpToken), {
      name: ' ',
      password: 'too short',
    });
    expect(isActionFailure(result) && result).toMatchObject({
      status: 400,
      data: {
        refused: {
          ...{ error: 'invalid', fields: ['name'], password: 'too-short' },
          values: { name: ' ', language: 'en', terms: true },
        },
      },
    });
    expect(JSON.stringify(result)).not.toContain('too short');
    expect(set).not.toHaveBeenCalled();
  });

  it('says which link no longer works', async () => {
    const { token } = await invited();
    const expired = await send(request(token));
    expect(isActionFailure(expired.result) && expired.result).toMatchObject({
      status: 410,
      data: { refused: { error: 'expired' } },
    });
    const signUpToken = await signUpLinkTo(test.context, 'gone@example.org');
    const gone = await send(request('x'.repeat(43), undefined, signUpToken));
    expect(isActionFailure(gone.result) && gone.result).toMatchObject({
      status: 410,
      data: { refused: { error: 'invitation' } },
    });
  });

  it('says to try again later after too many tries (ADR-0017 §5)', async () => {
    const { token } = await invited();
    const signUpToken = await signUpLinkTo(test.context, 'tries@example.org');
    breached = true;
    const again = () => send(request(token, undefined, signUpToken));
    for (let tries = 0; tries < 10; tries++) await again();
    breached = false;
    const { result } = await again();
    expect(isActionFailure(result) && result).toMatchObject({
      status: 429,
      data: { refused: { error: 'wait', values: { name: 'Sam' } } },
    });
  });
});
