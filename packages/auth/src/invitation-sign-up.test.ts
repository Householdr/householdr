import {
  addAdult,
  addChild,
  createHousehold,
  invite,
  membership,
  revokeInvitation,
  type Flags,
} from '@householdr/application';
import { recordingLogger, settableFlags } from '@householdr/application/testing';
import {
  accounts,
  credentials,
  inHousehold,
  members,
  passkeys,
  recoveryCodes,
  securityRecords,
  sessions,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Cookie } from './cookies';
import {
  invitationPasskeyOptions,
  joinWithPasskey,
  joinWithPassword,
  type InvitationSignUpContext,
} from './invitation-sign-up';
import { currentSession, sessionCookie } from './sessions';
import { signInWithPassword } from './sign-in';
import { hashPassword, slowHash } from './slow-hash';
import { signUpLinkAddress } from './sign-up';
import {
  createTestAccount,
  signUpLinkTo,
  startTestQueue,
  testAuthenticator,
  testSignInContext,
  type TestAuthenticator,
} from './testing';

// Joining a household through an invitation with a new account and its passkey (ADR-0010 §1, §5,
// clarifications), on a real database (TEST-11).

// The real hashes, counted.
vi.mock('./slow-hash', async (original) => {
  const actual = await original<typeof import('./slow-hash')>();
  return {
    ...actual,
    hashPassword: vi.fn(actual.hashPassword),
    slowHash: vi.fn(actual.slowHash),
  };
});

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: Awaited<ReturnType<typeof startTestQueue>>;
let context: InvitationSignUpContext;
const terms = { url: 'https://householdr.example.org/terms', version: '2026-10-01' };

beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, terms, whatsNew: 3, queue };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const site = 'https://householdr.example.org';
const firefoxOnLinux = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';
const client = { address: '192.0.2.1', userAgent: firefoxOnLinux };
let next = 0;
const newAddress = () => `sam-${String(++next)}@example.org`;
const fields = { name: 'Sam', language: 'en', terms: true };

/** Request headers carrying `cookies`, as Firefox on Linux sends them back. */
const headersWith = (...cookies: Cookie[]) =>
  new Headers({
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
    'user-agent': firefoxOnLinux,
  });

/** Ash Lane, with Kim's profile, and the head's context to manage it. */
const household = async () => {
  const head = await createTestAccount(test.context.auth, {
    email: newAddress(),
    password: 'correct horse battery staple',
  });
  const created = await createHousehold(
    {
      db: test.context.db,
      actor: { account: head, twoFactor: true },
      account: { id: head, managed: false, guardians: [] },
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
  if (!created.ok) throw new Error('No household');
  const member = await membership(test.context, head, created.householdId);
  if (!member) throw new Error('Not a member');
  const heads = {
    ...test.context,
    householdId: created.householdId,
    member: { ...member, twoFactor: true },
  };
  const kim = await addAdult(heads, { name: 'Kim' });
  if (!kim.ok) throw new Error('No profile');
  const link = await invite(heads, { member: kim.memberId });
  if (!link.ok) throw new Error('No link');
  return { heads, kim: kim.memberId, invitation: link.token };
};

type CreationOptions = Parameters<TestAuthenticator['register']>[0];

/** The two calls the invitation page makes, with `input`. */
const join = async (
  signUpToken: string | undefined,
  invitationToken: string | undefined,
  input: Record<string, unknown> = fields,
  {
    flags,
    between,
    authenticator = testAuthenticator(),
  }: {
    flags?: Flags;
    between?: () => Promise<unknown>;
    authenticator?: TestAuthenticator;
  } = {},
) => {
  const joining = { ...context, ...(flags && { flags }) };
  const started = await invitationPasskeyOptions(joining, signUpToken, invitationToken, input);
  if (!started.ok) return started;
  const response = authenticator.register(started.options as CreationOptions, site);
  await between?.();
  return joinWithPasskey(
    joining,
    signUpToken,
    invitationToken,
    headersWith(...started.cookies),
    { ...input, response },
    client,
  );
};

const accountAt = async (email: string) => {
  const [account] = await test.context.db.select().from(accounts).where(eq(accounts.email, email));
  return account ?? null;
};

describe('joining with a new account (ADR-0010 §1, §5)', () => {
  it('creates the account, its passkey and session, and links it to the profile, together', async () => {
    const { heads, kim, invitation } = await household();
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    const joined = await join(token, invitation);
    if (!joined.ok) throw new Error(`Not joined: ${joined.error}`);
    expect(joined.householdId).toBe(heads.householdId);

    const account = await accountAt(email);
    expect(account).toMatchObject({
      name: 'Sam',
      emailVerified: true,
      // Their language and the household's country (ADR-0016 §2).
      culture: 'en-BE',
      // The terms they accepted, and when, as the founding head's account keeps them (ADR-0010
      // §1, clarification of 2026-10-09).
      termsVersion: '2026-10-01',
      termsAcceptedAt: new Date('2026-10-08T08:00:00Z'),
      // The entries of What's new so far aren't new to them (ADR-0032).
      whatsNewSeen: 3,
    });
    if (!account) throw new Error('No account');
    const [profile] = await inHousehold(test.context.db, heads.householdId, (tx) =>
      tx.select().from(members).where(eq(members.id, kim)),
    );
    // The profile keeps its name (ADR-0010 §1, clarification).
    expect(profile).toMatchObject({ name: 'Kim', role: 'adult', accountId: account.id });
    expect(
      await test.context.db.select().from(passkeys).where(eq(passkeys.userId, account.id)),
    ).toEqual([expect.objectContaining({ browser: 'Firefox', system: 'Linux' })]);

    const cookie = joined.cookies.find(({ name }) => name === sessionCookie);
    if (!cookie) throw new Error('No session cookie');
    const { session } = await currentSession(
      test.context.auth,
      new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` }),
    );
    expect(session).toMatchObject({ accountId: account.id });
    // Both links are used up.
    expect(await signUpLinkAddress(context, token)).toBeNull();
    expect(await join(await signUpLinkTo(context, newAddress()), invitation)).toEqual({
      ok: false,
      error: 'invitation',
    });
  });

  it('gives a child an account with the profile’s birth date (ADR-0010 §1, §5)', async () => {
    const { heads } = await household();
    const consentText = { text: 'I agree.', language: 'en' };
    const added = await addChild(
      { ...heads, consentText },
      { name: 'Mia', birthDate: '2013-10-08', consent: true },
    );
    if (!added.ok) throw new Error('No profile');
    const [mia] = await inHousehold(test.context.db, heads.householdId, (tx) =>
      tx.select().from(members).where(eq(members.role, 'child')),
    );
    const link = await invite({ ...heads, children: true }, { member: mia?.id });
    if (!link.ok) throw new Error('No link');
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    // Not while children's accounts aren't released (CODE-20).
    expect(await join(token, link.token)).toEqual({ ok: false, error: 'invitation' });
    context = { ...context, children: true };
    try {
      expect(await join(token, link.token)).toMatchObject({ ok: true });
    } finally {
      context = { ...context, children: false };
    }
    expect(await accountAt(email)).toMatchObject({
      ...{ managed: false, birthDate: '2013-10-08', termsVersion: '2026-10-01' },
    });
  });

  it('gives the account the language they chose, once it is offered (ADR-0016 §1, §2)', async () => {
    const { invitation } = await household();
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    const inDutch = { ...fields, language: 'nl' };
    // Not while its flag is off (CODE-20).
    expect(await join(token, invitation, inDutch)).toMatchObject({ fields: ['language'] });
    const flags = settableFlags({ 'choose-language': true });
    expect(await join(token, invitation, inDutch, { flags })).toMatchObject({ ok: true });
    expect(await accountAt(email)).toMatchObject({ culture: 'nl-BE' });
  });

  it('says what isn’t valid before a passkey is made', async () => {
    const { invitation } = await household();
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    expect(await join(token, invitation, { name: ' ', language: 'xx', terms: false })).toEqual({
      ok: false,
      error: 'invalid',
      fields: ['name', 'language', 'terms'],
    });
    expect(await accountAt(email)).toBeNull();
  });

  it('creates nothing unless the terms are accepted, where the instance has them (ADR-0010 §1, clarification)', async () => {
    const { invitation } = await household();
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    const refused = { ok: false, error: 'invalid', fields: ['terms'] };
    for (const terms of [undefined, false, 'yes']) {
      const input = { name: 'Sam', language: 'en', terms };
      // At both steps: the second checks again, since a client can skip the first.
      expect(await invitationPasskeyOptions(context, token, invitation, input)).toEqual(refused);
      expect(
        await joinWithPasskey(context, token, invitation, headersWith(), input, client),
      ).toEqual(refused);
    }
    expect(await accountAt(email)).toBeNull();
    // Both links still work, for an attempt that accepts them.
    expect(await signUpLinkAddress(context, token)).toBe(email);
    expect(await join(token, invitation)).toMatchObject({ ok: true });
    expect(await accountAt(email)).toMatchObject({ termsVersion: '2026-10-01' });
  });

  it('asks nothing about terms on an instance without them (ADR-0010 §1, ADR-0021 §5, clarifications)', async () => {
    const { invitation } = await household();
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    const withoutTerms = { ...context, terms: null };
    const input = { name: 'Sam', language: 'en' };
    const started = await invitationPasskeyOptions(withoutTerms, token, invitation, input);
    if (!started.ok) throw new Error(`No options: ${started.error}`);
    const response = testAuthenticator().register(started.options as CreationOptions, site);
    const joined = await joinWithPasskey(
      withoutTerms,
      token,
      invitation,
      headersWith(...started.cookies),
      { ...input, response },
      client,
    );
    expect(joined).toMatchObject({ ok: true });
    expect(await accountAt(email)).toMatchObject({ termsVersion: null, termsAcceptedAt: null });
  });

  it('turns away a sign-up link that no longer works, or an invitation that doesn’t', async () => {
    const { invitation } = await household();
    expect(await join('not-a-link', invitation)).toEqual({ ok: false, error: 'expired' });
    const token = await signUpLinkTo(context, newAddress());
    expect(await join(token, 'x'.repeat(43))).toEqual({ ok: false, error: 'invitation' });
  });

  it('creates nothing when the invitation stops working meanwhile, and keeps the sign-up link', async () => {
    const { heads, kim, invitation } = await household();
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    const revoked = await join(token, invitation, fields, {
      between: () => revokeInvitation(heads, { member: kim }),
    });
    expect(revoked).toEqual({ ok: false, error: 'invitation' });
    expect(await accountAt(email)).toBeNull();
    expect(await signUpLinkAddress(context, token)).toBe(email);
  });

  it('creates nothing when the invitation is used up inside the transaction', async () => {
    const { invitation } = await household();
    const first = newAddress();
    const second = newAddress();
    const [one, two] = [await signUpLinkTo(context, first), await signUpLinkTo(context, second)];
    const results = await Promise.all([join(one, invitation), join(two, invitation)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, error: 'invitation' }]);
    const created = [await accountAt(first), await accountAt(second)].filter(Boolean);
    expect(created).toHaveLength(1);
    const ids = created.map((account) => account?.id ?? '');
    expect(
      (await test.context.db.select().from(sessions)).filter((row) => ids.includes(row.userId)),
    ).toHaveLength(1);
  });

  it('refuses a passkey that didn’t verify the person, and creates nothing (ADR-0010 §2, clarification)', async () => {
    const { invitation } = await household();
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    const authenticator = testAuthenticator();
    authenticator.verifies = false;
    expect(await join(token, invitation, fields, { authenticator })).toEqual({
      ok: false,
      error: 'failed',
    });
    expect(await accountAt(email)).toBeNull();
  });

  it('refuses a passkey made for another challenge', async () => {
    const { invitation } = await household();
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    const started = await invitationPasskeyOptions(context, token, invitation, fields);
    if (!started.ok) throw new Error('No options');
    const other = await invitationPasskeyOptions(context, token, invitation, fields);
    if (!other.ok) throw new Error('No options');
    const response = testAuthenticator().register(other.options as CreationOptions, site);
    expect(
      await joinWithPasskey(
        context,
        token,
        invitation,
        headersWith(...started.cookies),
        { ...fields, response },
        client,
      ),
    ).toEqual({ ok: false, error: 'failed' });
    expect(await accountAt(email)).toBeNull();
  });
});

describe('joining with a password instead (ADR-0010 §1, §2)', () => {
  const password = 'six wet geese cross slowly';
  const logger = recordingLogger();
  const joinWith = (
    signUpToken: string | undefined,
    invitationToken: string | undefined,
    input: Record<string, unknown> = {},
    changed: Partial<Parameters<typeof joinWithPassword>[0]> = {},
  ) =>
    joinWithPassword(
      { ...context, logger, ...changed },
      signUpToken,
      invitationToken,
      { ...fields, password, ...input },
      { ...client, browser: 'sams-browser' },
    );

  it('creates the account, its password, codes and session, and links it to the profile', async () => {
    const { heads, kim, invitation } = await household();
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    const joined = await joinWith(token, invitation);
    if (!joined.ok) throw new Error(`Not joined: ${joined.error}`);
    expect(joined.householdId).toBe(heads.householdId);
    expect(new Set(joined.recoveryCodes).size).toBe(10);
    const account = await accountAt(email);
    expect(account).toMatchObject({
      ...{ name: 'Sam', emailVerified: true, culture: 'en-BE', whatsNewSeen: 3 },
      ...{ termsVersion: '2026-10-01', termsAcceptedAt: new Date('2026-10-08T08:00:00Z') },
    });
    const id = account?.id ?? '';
    const { db } = test.context;
    const [profile] = await inHousehold(db, heads.householdId, (tx) =>
      tx.select().from(members).where(eq(members.id, kim)),
    );
    expect(profile).toMatchObject({ name: 'Kim', accountId: id });
    expect(await db.$count(recoveryCodes, eq(recoveryCodes.accountId, id))).toBe(10);
    expect(await db.$count(passkeys, eq(passkeys.userId, id))).toBe(0);
    const [stored] = await db.select().from(credentials).where(eq(credentials.userId, id));
    expect(stored?.password).not.toContain(password);

    // Signed in, on a device named like any other, and recorded once.
    const cookie = joined.cookies.find(({ name }) => name === sessionCookie);
    if (!cookie) throw new Error('No session cookie');
    const { session } = await currentSession(test.context.auth, headersWith(cookie));
    expect(session).toMatchObject({ accountId: id, managed: false, approved: false });
    expect(await db.select().from(sessions).where(eq(sessions.userId, id))).toEqual([
      expect.objectContaining({ browser: 'Firefox', system: 'Linux', ipAddress: null }),
    ]);
    expect(await db.$count(securityRecords, eq(securityRecords.accountId, id))).toBe(1);
    // The password signs in from then on.
    const again = { ...test.context, queue };
    expect(await signInWithPassword(again, { email, password }, client)).toMatchObject({
      ok: true,
    });
  });

  it('gives a child an account of their own, which may have a password (ADR-0010 §5, §7)', async () => {
    const { heads } = await household();
    const consentText = { text: 'I agree.', language: 'en' };
    await addChild(
      { ...heads, consentText },
      { name: 'Mia', birthDate: '2010-10-08', consent: true },
    );
    const [mia] = await inHousehold(test.context.db, heads.householdId, (tx) =>
      tx.select().from(members).where(eq(members.role, 'child')),
    );
    const link = await invite({ ...heads, children: true }, { member: mia?.id });
    if (!link.ok) throw new Error('No link');
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    expect(await joinWith(token, link.token)).toEqual({ ok: false, error: 'invitation' });
    expect(await joinWith(token, link.token, {}, { children: true })).toMatchObject({ ok: true });
    expect(await accountAt(email)).toMatchObject({ managed: false, birthDate: '2010-10-08' });
  });

  it('says everything that isn’t valid at once, and creates nothing', async () => {
    const { invitation } = await household();
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    const invalid = { ok: false, error: 'invalid' };
    expect(
      await joinWith(token, invitation, { name: ' ', terms: false, password: 'short' }),
    ).toEqual({ ...invalid, fields: ['name', 'terms'], password: 'too-short' });
    expect(await joinWith(token, invitation, { password: 'x'.repeat(129) })).toEqual({
      ...{ ...invalid, fields: [], password: 'too-long' },
    });
    // The list that comes with the app, then the one of known breaches (§2, clarifications).
    expect(await joinWith(token, invitation, { password: 'password1234' })).toEqual({
      ...{ ...invalid, fields: [], password: 'breached' },
    });
    const checkBreach = () => Promise.resolve('breached' as const);
    expect(await joinWith(token, invitation, {}, { checkBreach })).toEqual({
      ...{ ...invalid, fields: [], password: 'breached' },
    });
    expect(await accountAt(email)).toBeNull();
    expect(await signUpLinkAddress(context, token)).toBe(email);
    // An outage never blocks signing up, and is noted.
    const outage = { checkBreach: () => Promise.resolve('unknown' as const) };
    expect(await joinWith(token, invitation, {}, outage)).toMatchObject({ ok: true });
    expect(logger.lines).toHaveLength(1);
  });

  it('has no password checked for someone without both links', async () => {
    const { invitation } = await household();
    const checked: string[] = [];
    const checkBreach = (typed: string) => {
      checked.push(typed);
      return Promise.resolve('not-breached' as const);
    };
    const token = await signUpLinkTo(context, newAddress());
    const expired = { ok: false, error: 'expired' };
    expect(await joinWith(undefined, invitation, {}, { checkBreach })).toEqual(expired);
    expect(await joinWith('not-a-link', invitation, {}, { checkBreach })).toEqual(expired);
    expect(await joinWith(token, 'x'.repeat(43), {}, { checkBreach })).toEqual({
      ok: false,
      error: 'invitation',
    });
    expect(checked).toEqual([]);
  });

  it('answers an address that got an account since as a link that no longer works', async () => {
    const { invitation } = await household();
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    await createTestAccount(test.context.auth, { email, password });
    expect(await joinWith(token, invitation)).toEqual({ ok: false, error: 'expired' });
  });

  it('uses each link once, also in two tabs at the same moment', async () => {
    const first = await household();
    const email = newAddress();
    const token = await signUpLinkTo(context, email);
    const same = await Promise.all([
      joinWith(token, first.invitation),
      joinWith(token, first.invitation),
    ]);
    expect(same.filter(({ ok }) => ok)).toHaveLength(1);
    const id = (await accountAt(email))?.id ?? '';
    expect(await test.context.db.$count(sessions, eq(sessions.userId, id))).toBe(1);

    const { invitation } = await household();
    const addresses = [newAddress(), newAddress()];
    const tokens = await Promise.all(addresses.map((to) => signUpLinkTo(context, to)));
    const two = await Promise.all(tokens.map((each) => joinWith(each, invitation)));
    expect(two.filter(({ ok }) => !ok)).toEqual([{ ok: false, error: 'invitation' }]);
    const made = await Promise.all(addresses.map(accountAt));
    expect(made.filter(Boolean)).toHaveLength(1);
    // Whoever came second can still use their own confirmed address.
    const unused = tokens[two.findIndex(({ ok }) => !ok)];
    expect(await signUpLinkAddress(context, unused)).not.toBeNull();
  });

  it('takes ten tries an hour from one link, and hashes nothing after that (ADR-0017 §5)', async () => {
    const { invitation } = await household();
    const token = await signUpLinkTo(context, newAddress());
    const checkBreach = vi.fn(() => Promise.resolve('breached' as const));
    const breached = { ok: false, error: 'invalid', fields: [], password: 'breached' };
    // What isn't valid at first sight isn't a try.
    for (const typed of ['short', 'password1234']) {
      await joinWith(token, invitation, { password: typed });
    }
    // Two at the same moment are two.
    const two = [joinWith(token, invitation, {}, { checkBreach })];
    two.push(joinWith(token, invitation, {}, { checkBreach }));
    expect(await Promise.all(two)).toEqual([breached, breached]);
    for (let tries = 2; tries < 10; tries++) {
      expect(await joinWith(token, invitation, {}, { checkBreach })).toEqual(breached);
    }
    expect(checkBreach).toHaveBeenCalledTimes(10);
    vi.mocked(hashPassword).mockClear();
    vi.mocked(slowHash).mockClear();
    const wait = { ok: false, error: 'wait' };
    expect(await joinWith(token, invitation, {}, { checkBreach })).toEqual(wait);
    expect(await joinWith(token, invitation)).toEqual(wait);
    expect(checkBreach).toHaveBeenCalledTimes(10);
    expect(hashPassword).not.toHaveBeenCalled();
    expect(slowHash).not.toHaveBeenCalled();
    // Another link has its own.
    const other = await signUpLinkTo(context, newAddress());
    expect(await joinWith(other, invitation)).toMatchObject({ ok: true });
    expect(hashPassword).toHaveBeenCalledTimes(1);
    expect(slowHash).toHaveBeenCalledTimes(10);
  });

  it('still takes a good password after a refused one', async () => {
    const { invitation } = await household();
    const token = await signUpLinkTo(context, newAddress());
    const checkBreach = () => Promise.resolve('breached' as const);
    expect(await joinWith(token, invitation, {}, { checkBreach })).toMatchObject({ ok: false });
    expect(await joinWith(token, invitation)).toMatchObject({ ok: true });
  });

  describe('hashing for one account at a time', () => {
    const passwords = ['six wet geese cross slowly', 'two dry ducks wait quietly'];
    /** Two links to a new address each, with an invitation each. */
    const links = async () => {
      const invitations = [await household(), await household()].map(
        ({ invitation }) => invitation,
      );
      const tokens = [
        await signUpLinkTo(context, newAddress()),
        await signUpLinkTo(context, newAddress()),
      ];
      return { invitations, tokens };
    };

    it('starts with the next once the one before is done', async () => {
      const { invitations, tokens } = await links();
      const { hashPassword: password, slowHash: code } =
        await vi.importActual<typeof import('./slow-hash')>('./slow-hash');
      const done: string[] = [];
      vi.mocked(hashPassword).mockImplementation((typed) => {
        done.push(typed);
        return password(typed);
      });
      vi.mocked(slowHash).mockImplementation(async (typed, salt) => {
        done.push('code');
        const hash = await code(typed, salt);
        done.push('hashed');
        return hash;
      });
      await Promise.all(
        passwords.map(async (typed, person) => {
          const joined = await joinWith(tokens[person], invitations[person], { password: typed });
          expect(joined).toMatchObject({ ok: true });
          done.push('joined');
        }),
      );
      const codes = Array.from({ length: 10 }, () => ['code', 'hashed']).flat();
      const [first, second] = done[0] === passwords[0] ? passwords : passwords.toReversed();
      expect(done).toEqual([first, ...codes, 'joined', second, ...codes, 'joined']);
    });

    it('goes on after one that fails', async () => {
      const { invitations, tokens } = await links();
      vi.mocked(hashPassword).mockRejectedValueOnce(new Error('Out of memory.'));
      const both = await Promise.allSettled(
        tokens.map((token, person) => joinWith(token, invitations[person])),
      );
      expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(both.find(({ status }) => status === 'fulfilled')).toMatchObject({
        value: { ok: true },
      });
    });

    it('doesn’t hash for a link that was used meanwhile', async () => {
      const { invitations, tokens } = await links();
      vi.mocked(hashPassword).mockClear();
      vi.mocked(slowHash).mockClear();
      const both = await Promise.all([1, 2].map(() => joinWith(tokens[0], invitations[0])));
      expect(both.filter(({ ok }) => !ok)).toEqual([{ ok: false, error: 'expired' }]);
      expect(hashPassword).toHaveBeenCalledTimes(1);
      expect(slowHash).toHaveBeenCalledTimes(10);
    });
  });
});
