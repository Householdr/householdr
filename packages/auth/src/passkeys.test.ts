import { createHousehold } from '@householdr/application';
import { recordingLogger } from '@householdr/application/testing';
import { accountEmails, passkeys, sessions, verifications, type JobQueue } from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Cookie } from './cookies';
import {
  accountPasskeys,
  addPasskey,
  confirmAddingPasskey,
  confirmWithPassword,
  passkeyOptions,
  removePasskey,
  signedInRecently,
  type PasskeysContext,
} from './passkeys';
import { currentSession, type Session } from './sessions';
import { signInWithPassword } from './sign-in';
import { householdPasskeyOptions } from './household-sign-up';
import {
  addTestPush,
  testPushes,
  addTestPasskey,
  createTestAccount,
  meetingMidway,
  signUpLinkTo,
  testAuthenticator,
  testPasskeyFactor,
  giveTestRecoveryCodes,
  testCodeFactor,
  testPasswordFactor,
  testSignInContext,
  turnOnTestTwoFactor,
  startTestQueue,
} from './testing';

// Adding and removing passkeys on the security page (ADR-0010 §2, §6), on a real database
// (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasskeysContext;

beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue, logger: recordingLogger() };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const origin = 'https://householdr.example.org';
const password = 'correct horse battery staple';
const firefoxOnLinux = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';
const client = { address: '192.0.2.1', userAgent: firefoxOnLinux };
/** The password the accounts have, as the form sends it to show it's their holder (ADR-0028 §3). */
const factor = testPasswordFactor(password);
/** Nothing but the request: no password, no passkey (ADR-0028 §3). */
const none = { headers: new Headers(), client };
let next = 0;

/** Request headers carrying `cookies`, as the browser sends them back, from Firefox on Linux. */
const headersWith = (...cookies: Cookie[]) =>
  new Headers({
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
    'user-agent': firefoxOnLinux,
  });

/** A new account, signed in: its session, and the cookie that carries it. */
const signedIn = async () => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  return signedInAgain(email);
};

/** A session of the account of `email`, as signing in on another device starts one. */
const signedInAgain = async (email: string) => {
  const result = await signInWithPassword(test.context, { email, password }, client);
  if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
  const [cookie] = result.cookies;
  if (!cookie) throw new Error('No cookie');
  const { session } = await currentSession(test.context.auth, headersWith(cookie));
  if (!session) throw new Error('No session');
  return { session, cookie, email };
};

/** Makes the account of `session` the founding head of a household (ADR-0007 §2). */
const headOfAHousehold = async (session: Session) => {
  const created = await createHousehold(
    {
      db: test.context.db,
      actor: { account: session.accountId, twoFactor: true },
      account: { id: session.accountId, managed: false, guardians: [] },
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
  if (!created.ok) throw new Error(`No household: ${created.error}`);
};

/** The token of each session's last confirmation, as its browser keeps it. */
const tokens = new Map<string, string>();
const tokenOf = ({ id }: Session) => tokens.get(id);

/** The account's password, with a new recovery code, which it needs once it has a passkey. */
const codeFactor = ({ session }: { session: Session }) =>
  testCodeFactor(context, session.accountId, password);

/** Confirms adding a passkey with the account's password, as the security page does first. */
const confirmed = async (person: { session: Session }) => {
  const { session } = person;
  const result = await confirmAddingPasskey(context, session, await codeFactor(person));
  if (!result.ok) throw new Error(`Not confirmed: ${result.error}`);
  tokens.set(session.id, result.token);
};

/** The session's confirmation to add a passkey, as the library's table has it. */
const confirmation = async (session: Session) => {
  const internal = await context.auth.$context;
  const row = await internal.internalAdapter.findVerificationValue(`add-passkey:${session.id}`);
  if (!row) throw new Error('No confirmation');
  return row;
};

/** Makes the session's confirmation run out in `milliseconds`, or that long ago. */
const expiresIn = async (session: Session, milliseconds: number) => {
  const { id } = await confirmation(session);
  await test.context.db
    .update(verifications)
    .set({ expiresAt: new Date(Date.now() + milliseconds) })
    .where(eq(verifications.id, id));
};

/** A passkey the browser made for a new challenge of the session, not added yet. */
const madeFor = async ({ session, cookie }: { session: Session; cookie: Cookie }) => {
  const options = await passkeyOptions(context, session, tokenOf(session), headersWith(cookie));
  if (!options.ok) throw new Error(`No options: ${options.error}`);
  const response = testAuthenticator().register(
    options.options as Parameters<ReturnType<typeof testAuthenticator>['register']>[0],
    origin,
  );
  return { response, cookies: options.cookies };
};

/** Sends a passkey from `madeFor`, as the page does. */
const add = (
  { session, cookie }: { session: Session; cookie: Cookie },
  { response, cookies }: Awaited<ReturnType<typeof madeFor>>,
) =>
  addPasskey(
    context,
    session,
    tokenOf(session),
    headersWith(cookie, ...cookies),
    { response },
    client,
  );

/** Adds a passkey made by a test authenticator, as the security page's endpoints would. */
const added = async (person: { session: Session; cookie: Cookie }) =>
  addTestPasskey(context, person.session, person.cookie, client, await codeFactor(person));

/** Makes the session's sign-in 11 minutes old, by the library's clock and the context's. */
const signedInLongAgo = async (sessionId: string) => {
  const real = Temporal.Now.instant();
  const clock = context.clock.now();
  const earlier = Temporal.Instant.compare(real, clock) < 0 ? real : clock;
  const at = new Date(earlier.subtract({ minutes: 11 }).epochMilliseconds);
  await test.context.db.update(sessions).set({ createdAt: at }).where(eq(sessions.id, sessionId));
};

/** The kinds of the account e-mails waiting for `accountId`. */
const waiting = async (accountId: string) =>
  (
    await test.context.db
      .select({ kind: accountEmails.kind })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, accountId))
  ).map((row) => row.kind);

describe('adding a passkey (ADR-0010 §2)', () => {
  it('names it after its device, and e-mails the member', async () => {
    const person = await signedIn();
    expect(await added(person)).toEqual({ ok: true });
    expect(await accountPasskeys(context, person.session)).toEqual([
      {
        id: expect.any(String) as string,
        browser: 'Firefox',
        system: 'Linux',
        addedAt: expect.any(Temporal.Instant) as Temporal.Instant,
      },
    ]);
    expect(await waiting(person.session.accountId)).toEqual(['passkey-added']);
  });

  it('shows the passkey under the account’s e-mail address in a password manager', async () => {
    const person = await signedIn();
    await confirmed(person);
    const options = await passkeyOptions(
      context,
      person.session,
      tokenOf(person.session),
      headersWith(person.cookie),
    );
    expect(options.ok && options.options).toMatchObject({
      rp: { id: 'householdr.example.org', name: 'Householdr' },
      user: { name: person.email },
    });
  });

  it('refuses a passkey made for another challenge, or without one', async () => {
    const person = await signedIn();
    await confirmed(person);
    const options = await passkeyOptions(
      context,
      person.session,
      tokenOf(person.session),
      headersWith(person.cookie),
    );
    if (!options.ok) throw new Error('No options');
    const forged = testAuthenticator().register(
      { challenge: 'not-the-challenge', rp: { id: 'householdr.example.org' } },
      origin,
    );
    expect(
      await addPasskey(
        context,
        person.session,
        tokenOf(person.session),
        headersWith(person.cookie, ...options.cookies),
        { response: forged },
        client,
      ),
    ).toEqual({ ok: false, error: 'failed' });
    // That used the confirmation up.
    expect(
      await addPasskey(
        context,
        person.session,
        tokenOf(person.session),
        headersWith(person.cookie, ...options.cookies),
        { response: forged },
        client,
      ),
    ).toEqual({ ok: false, error: 'factor' });
    await confirmed(person);
    // Without the cookie that keeps the challenge.
    const made = testAuthenticator().register(
      options.options as Parameters<ReturnType<typeof testAuthenticator>['register']>[0],
      origin,
    );
    expect(
      await addPasskey(
        context,
        person.session,
        tokenOf(person.session),
        headersWith(person.cookie),
        { response: made },
        client,
      ),
    ).toEqual({ ok: false, error: 'failed' });
    expect(
      await addPasskey(
        context,
        person.session,
        tokenOf(person.session),
        headersWith(person.cookie),
        {},
        client,
      ),
    ).toEqual({ ok: false, error: 'failed' });
    expect(await accountPasskeys(context, person.session)).toEqual([]);
    expect(await waiting(person.session.accountId)).toEqual([]);
  });

  it('asks for a passkey that verifies the person, and refuses one made without (§2, clarification)', async () => {
    const person = await signedIn();
    await confirmed(person);
    const options = await passkeyOptions(
      context,
      person.session,
      tokenOf(person.session),
      headersWith(person.cookie),
    );
    expect(options.ok && options.options).toMatchObject({
      authenticatorSelection: { userVerification: 'required' },
    });
    const authenticator = testAuthenticator();
    const factor = testPasswordFactor(password);
    const adding = () =>
      addTestPasskey(context, person.session, person.cookie, client, factor, authenticator);
    authenticator.verifies = false;
    expect(await adding()).toEqual({ ok: false, error: 'failed' });
    expect(await accountPasskeys(context, person.session)).toEqual([]);
    expect(await waiting(person.session.accountId)).toEqual([]);
    authenticator.verifies = true;
    expect(await adding()).toEqual({ ok: true });
  });

  it('checks it against the site’s own address, not the one the request names', async () => {
    const person = await signedIn();
    await confirmed(person);
    const options = await passkeyOptions(
      context,
      person.session,
      tokenOf(person.session),
      headersWith(person.cookie),
    );
    if (!options.ok) throw new Error('No options');
    const fromElsewhere = 'https://elsewhere.example.org';
    const response = testAuthenticator().register(
      options.options as Parameters<ReturnType<typeof testAuthenticator>['register']>[0],
      fromElsewhere,
    );
    const headers = headersWith(person.cookie, ...options.cookies);
    headers.set('origin', fromElsewhere);
    expect(
      await addPasskey(
        context,
        person.session,
        tokenOf(person.session),
        headers,
        { response },
        client,
      ),
    ).toEqual({
      ok: false,
      error: 'failed',
    });
  });

  it('asks for a factor first, however recent the sign-in (ADR-0028 §3)', async () => {
    const person = await signedIn();
    const headers = headersWith(person.cookie);
    expect(await passkeyOptions(context, person.session, tokenOf(person.session), headers)).toEqual(
      {
        ok: false,
        error: 'factor',
      },
    );
    expect(await confirmAddingPasskey(context, person.session, none)).toEqual({
      ok: false,
      error: 'factor',
    });
    expect(
      await confirmAddingPasskey(context, person.session, testPasswordFactor('wrong')),
    ).toEqual({ ok: false, error: 'incorrect' });
    expect(await passkeyOptions(context, person.session, tokenOf(person.session), headers)).toEqual(
      {
        ok: false,
        error: 'factor',
      },
    );
  });

  it('adds one passkey for a confirmation, in this session and within five minutes', async () => {
    const person = await signedIn();
    const other = await signedInAgain(person.email);
    await confirmed(person);
    // Not in another session of the account.
    expect(
      await passkeyOptions(
        context,
        other.session,
        tokenOf(other.session),
        headersWith(other.cookie),
      ),
    ).toEqual({
      ok: false,
      error: 'factor',
    });
    // A passkey the browser didn't make can be tried again.
    expect(
      await passkeyOptions(
        context,
        person.session,
        tokenOf(person.session),
        headersWith(person.cookie),
      ),
    ).toMatchObject({ ok: true });
    expect(await added(person)).toEqual({ ok: true });
    expect(
      await passkeyOptions(
        context,
        person.session,
        tokenOf(person.session),
        headersWith(person.cookie),
      ),
    ).toEqual({
      ok: false,
      error: 'factor',
    });
    // Five minutes after it was given, a confirmation no longer starts one.
    await confirmed(person);
    await expiresIn(person.session, 5 * 60_000 - 1000);
    expect(
      await passkeyOptions(
        context,
        person.session,
        tokenOf(person.session),
        headersWith(person.cookie),
      ),
    ).toEqual({
      ok: false,
      error: 'factor',
    });
    expect(await accountPasskeys(context, person.session)).toHaveLength(1);
  });

  it('is only for the browser that gave the factor, whose confirmation stays (ADR-0028 §3)', async () => {
    const person = await signedIn();
    await confirmed(person);
    const headers = headersWith(person.cookie);
    const made = await madeFor(person);
    const sent = headersWith(person.cookie, ...made.cookies);
    const refused = { ok: false, error: 'factor' };
    for (const token of [undefined, '', 'another-token', 'x'.repeat(257)]) {
      expect(await passkeyOptions(context, person.session, token, headers)).toEqual(refused);
      expect(
        await addPasskey(context, person.session, token, sent, { response: made.response }, client),
      ).toEqual(refused);
    }
    expect(await accountPasskeys(context, person.session)).toEqual([]);
    // Nor with the token of one that a newer one replaced.
    const older = tokenOf(person.session);
    await confirmed(person);
    expect(await passkeyOptions(context, person.session, older, headers)).toEqual(refused);
    expect(await add(person, made)).toEqual({ ok: true });
  });

  it('keeps the confirmation’s token only as a hash (SEC-7)', async () => {
    const person = await signedIn();
    await confirmed(person);
    const token = tokenOf(person.session) ?? '';
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(JSON.stringify(await confirmation(person.session))).not.toContain(token);
  });

  it('counts both of its limits from the factor, and takes a passkey started in time', async () => {
    const person = await signedIn();
    const before = Date.now();
    await confirmed(person);
    const minute = 60_000;
    const expiresAt = (await confirmation(person.session)).expiresAt.getTime();
    // Five minutes to start, and five more for the browser to make it.
    expect(expiresAt).toBeGreaterThanOrEqual(before + 10 * minute);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 10 * minute);
    const made = await madeFor(person);
    // Asking for a challenge extends nothing.
    expect((await confirmation(person.session)).expiresAt.getTime()).toBe(expiresAt);
    // Over five minutes later: too late to start, and in time to finish.
    await expiresIn(person.session, 5 * minute - 1000);
    expect(
      await passkeyOptions(
        context,
        person.session,
        tokenOf(person.session),
        headersWith(person.cookie),
      ),
    ).toEqual({
      ok: false,
      error: 'factor',
    });
    expect(await add(person, made)).toEqual({ ok: true });
  });

  it('adds nothing with a confirmation that ran out, or of another session', async () => {
    const person = await signedIn();
    await confirmed(person);
    const made = await madeFor(person);
    await expiresIn(person.session, -1000);
    expect(await add(person, made)).toEqual({ ok: false, error: 'factor' });
    const other = await signedInAgain(person.email);
    await confirmed(other);
    expect(await add(person, made)).toEqual({ ok: false, error: 'factor' });
    expect(await accountPasskeys(context, person.session)).toEqual([]);
    // The other session's own still works there.
    expect(await add(other, await madeFor(other))).toEqual({ ok: true });
  });

  it('adds one of two passkeys sent at once for a confirmation', async () => {
    const person = await signedIn();
    await confirmed(person);
    const [first, second] = [await madeFor(person), await madeFor(person)];
    const results = await Promise.all([add(person, first), add(person, second)]);
    expect(results).toContainEqual({ ok: true });
    expect(results).toContainEqual({ ok: false, error: 'factor' });
    expect(await accountPasskeys(context, person.session)).toHaveLength(1);
  });

  it('takes a passkey of the account as the factor, for this change only', async () => {
    const person = await signedIn();
    const { session, cookie } = person;
    const authenticator = testAuthenticator();
    const factor = testPasswordFactor(password);
    expect(await addTestPasskey(context, session, cookie, client, factor, authenticator)).toEqual({
      ok: true,
    });
    const otherChange = await testPasskeyFactor(
      context,
      session,
      cookie,
      'remove-passkey',
      authenticator,
    );
    expect(await confirmAddingPasskey(context, session, otherChange)).toEqual({
      ok: false,
      error: 'passkey',
    });
    const right = await testPasskeyFactor(context, session, cookie, 'add-passkey', authenticator);
    const confirmation = await confirmAddingPasskey(context, session, right);
    if (!confirmation.ok) throw new Error(`Not confirmed: ${confirmation.error}`);
    tokens.set(session.id, confirmation.token);
    expect(
      await passkeyOptions(context, session, tokenOf(session), headersWith(cookie)),
    ).toMatchObject({ ok: true });
  });

  it('is only for the account signed in, outside signing up (ADR-0010 §1, §2)', async () => {
    // Without a session, the library makes no challenge.
    await expect(
      context.auth.api.generatePasskeyRegistrationOptions({ headers: new Headers() }),
    ).rejects.toMatchObject({ status: 'UNAUTHORIZED' });
    // A challenge made for signing up adds nothing outside it: not without a session...
    const token = await signUpLinkTo(test.context, `person-${String(++next)}@example.org`);
    const fields = {
      name: 'Ash Lane',
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      headLanguage: 'en',
      weekStartDay: 1,
      adult: true,
    };
    const forSignUp = await householdPasskeyOptions(
      { ...context, terms: null, whatsNew: 0 },
      token,
      fields,
    );
    if (!forSignUp.ok) throw new Error('No options');
    const options = forSignUp.options as Parameters<
      ReturnType<typeof testAuthenticator>['register']
    >[0];
    const before = await test.context.db
      .select({ id: passkeys.id })
      .from(passkeys)
      .orderBy(passkeys.id);
    await expect(
      context.auth.api.verifyPasskeyRegistration({
        headers: headersWith(...forSignUp.cookies),
        body: { response: testAuthenticator().register(options, origin) },
      }),
    ).rejects.toMatchObject({ status: 'UNAUTHORIZED' });
    // ...nor to the account signed in.
    const person = await signedIn();
    await confirmed(person);
    const headers = headersWith(person.cookie, ...forSignUp.cookies);
    const response = testAuthenticator().register(options, origin);
    expect(
      await addPasskey(
        context,
        person.session,
        tokenOf(person.session),
        headers,
        { response },
        client,
      ),
    ).toEqual({
      ok: false,
      error: 'failed',
    });
    expect(
      await test.context.db.select({ id: passkeys.id }).from(passkeys).orderBy(passkeys.id),
    ).toEqual(before);
  });
});

describe('removing a passkey (ADR-0010 §2, ADR-0028 §3)', () => {
  it('removes it, and e-mails the member in the same change', async () => {
    const person = await signedIn();
    await added(person);
    const [passkey] = await accountPasskeys(context, person.session);
    const factor = await codeFactor(person);
    expect(await removePasskey(context, person.session, { passkey: passkey?.id }, factor)).toEqual({
      ok: true,
    });
    expect(await accountPasskeys(context, person.session)).toEqual([]);
    expect(await waiting(person.session.accountId)).toEqual(['passkey-added', 'passkey-removed']);
  });

  it('never removes another account’s passkey', async () => {
    const owner = await signedIn();
    await added(owner);
    const [passkey] = await accountPasskeys(context, owner.session);
    const other = await signedIn();
    expect(await removePasskey(context, other.session, { passkey: passkey?.id }, factor)).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(
      await removePasskey(context, other.session, { passkey: 'not-a-passkey' }, factor),
    ).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(await accountPasskeys(context, owner.session)).toHaveLength(1);
    expect(await waiting(other.session.accountId)).toEqual([]);
  });

  it('asks for the password or a passkey however recent the sign-in (ADR-0028 §3)', async () => {
    const person = await signedIn();
    await added(person);
    const [passkey] = await accountPasskeys(context, person.session);
    expect(await removePasskey(context, person.session, { passkey: passkey?.id }, none)).toEqual({
      ok: false,
      error: 'factor',
    });
    const passwordOnly = testPasswordFactor(password);
    expect(
      await removePasskey(context, person.session, { passkey: passkey?.id }, passwordOnly),
    ).toEqual({ ok: false, error: 'incorrect-code' });
    const wrong = { ...(await codeFactor(person)), password: 'not the password' };
    expect(await removePasskey(context, person.session, { passkey: passkey?.id }, wrong)).toEqual({
      ok: false,
      error: 'incorrect',
    });
    expect(await accountPasskeys(context, person.session)).toHaveLength(1);
  });

  it('takes the passkey being removed as the factor (ADR-0028 §3)', async () => {
    const person = await signedIn();
    const authenticator = testAuthenticator();
    await addTestPasskey(
      context,
      person.session,
      person.cookie,
      client,
      testPasswordFactor(password),
      authenticator,
    );
    const [passkey] = await accountPasskeys(context, person.session);
    const { session, cookie } = person;
    const itself = await testPasskeyFactor(
      context,
      session,
      cookie,
      'remove-passkey',
      authenticator,
    );
    expect(await removePasskey(context, session, { passkey: passkey?.id }, itself)).toEqual({
      ok: true,
    });
    expect(await accountPasskeys(context, session)).toEqual([]);
  });
});

describe('removing a head’s passkey (ADR-0010 §3, clarification)', () => {
  it('refuses the last one without a password with TOTP, and says why', async () => {
    const person = await signedIn();
    await added(person);
    await headOfAHousehold(person.session);
    const [passkey] = await accountPasskeys(context, person.session);
    const factor = await codeFactor(person);
    expect(await removePasskey(context, person.session, { passkey: passkey?.id }, factor)).toEqual({
      ok: false,
      error: 'head',
    });
    expect(await accountPasskeys(context, person.session)).toHaveLength(1);
    expect(await waiting(person.session.accountId)).toEqual(['passkey-added']);
  });

  it('removes one while another is left, but not the one left', async () => {
    const person = await signedIn();
    await added(person);
    await added(person);
    await headOfAHousehold(person.session);
    const [newest, oldest] = await accountPasskeys(context, person.session);
    const first = await codeFactor(person);
    expect(await removePasskey(context, person.session, { passkey: oldest?.id }, first)).toEqual({
      ok: true,
    });
    const second = await codeFactor(person);
    expect(await removePasskey(context, person.session, { passkey: newest?.id }, second)).toEqual({
      ok: false,
      error: 'head',
    });
    expect(await accountPasskeys(context, person.session)).toHaveLength(1);
  });

  it('removes the last one of a head whose password has TOTP on', async () => {
    const person = await signedIn();
    await added(person);
    await headOfAHousehold(person.session);
    const turnedOn = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      await codeFactor(person),
    );
    const { session, recoveryCodes } = turnedOn;
    const [passkey] = await accountPasskeys(context, session);
    const withCode = testPasswordFactor(password, recoveryCodes[0]);
    expect(await removePasskey(context, session, { passkey: passkey?.id }, withCode)).toEqual({
      ok: true,
    });
  });

  it('still says a passkey that isn’t the account’s isn’t there', async () => {
    const owner = await signedIn();
    await added(owner);
    const [passkey] = await accountPasskeys(context, owner.session);
    const head = await signedIn();
    await added(head);
    await headOfAHousehold(head.session);
    const factor = await codeFactor(head);
    expect(await removePasskey(context, head.session, { passkey: passkey?.id }, factor)).toEqual({
      ok: false,
      error: 'not-found',
    });
  });
});

describe('confirming it is you (ADR-0010 §6)', () => {
  it('signs in again with the password, in place of the old session', async () => {
    const person = await signedIn();
    await signedInLongAgo(person.session.id);
    expect(
      await confirmWithPassword(context, person.session, { password: 'not the password' }, client),
    ).toEqual({ ok: false, error: 'incorrect' });
    const other = await signedInAgain(person.email);
    await addTestPush(test.context.db, person.session, 'https://push.example.org/a-here');
    await addTestPush(test.context.db, other.session, 'https://push.example.org/b-other');
    const confirmed = await confirmWithPassword(context, person.session, { password }, client);
    if (!confirmed.ok) throw new Error(`Not confirmed: ${confirmed.error}`);
    const [cookie] = confirmed.cookies;
    if (!cookie) throw new Error('No cookie');
    const { session } = await currentSession(test.context.auth, headersWith(cookie));
    if (!session) throw new Error('No session');
    expect(session.id).not.toBe(person.session.id);
    expect(session.accountId).toBe(person.session.accountId);
    expect(await signedInRecently(context, session)).toBe(true);
    expect(
      await test.context.db.select().from(sessions).where(eq(sessions.id, person.session.id)),
    ).toEqual([]);
    // Push stays on on this device, for the new session (ADR-0014 §7, clarification).
    expect(await testPushes(test.context.db, session)).toEqual([
      { session: session.id, endpoint: 'https://push.example.org/a-here' },
      { session: other.session.id, endpoint: 'https://push.example.org/b-other' },
    ]);
    expect(await added({ session, cookie })).toEqual({ ok: true });
  });
});

describe('the passkeys table', () => {
  it('never keeps the library’s own name for a passkey', async () => {
    const person = await signedIn();
    await added(person);
    await expect(
      test.context.db
        .update(passkeys)
        .set({ name: 'Robin’s phone' })
        .where(eq(passkeys.userId, person.session.accountId)),
    ).rejects.toThrow();
  });
});

describe('adding a passkey and removing another at the same moment', () => {
  it('adds the one, and then removes the other', async () => {
    const person = await signedIn();
    const { session } = person;
    await added(person);
    const [first] = await accountPasskeys(context, session);
    const [adding, removing] = await giveTestRecoveryCodes(context, session.accountId);
    const withCode = (code?: string) => testPasswordFactor(password, code);
    expect(
      await meetingMidway(
        test.context.db,
        () => addTestPasskey(context, session, person.cookie, client, withCode(adding)),
        () => removePasskey(context, session, { passkey: first?.id }, withCode(removing)),
      ),
    ).toEqual([
      { status: 'fulfilled', value: { ok: true } },
      { status: 'fulfilled', value: { ok: true } },
    ]);
    const left = await accountPasskeys(context, session);
    expect(left).toHaveLength(1);
    expect(left[0]?.id).not.toBe(first?.id);
  });
});
