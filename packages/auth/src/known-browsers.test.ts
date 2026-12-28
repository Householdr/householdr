import { recordingLogger } from '@householdr/application/testing';
import { accountEmails, accounts, knownBrowsers, type JobQueue } from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Cookie } from './cookies';
import {
  approveDevice,
  askedToSignIn,
  askToSignIn,
  collectSession,
  findAskingDevice,
} from './device-sign-in';
import { createHouseholdWithPasskey, householdPasskeyOptions } from './household-sign-up';
import { forgetOldBrowsers } from './known-browsers';
import { recoverWithPasskey, recoveryPasskeyOptions } from './passkey-recovery';
import { passkeyChallenge, signInWithPasskey } from './passkey-sign-in';
import { requestPasswordReset, setNewPassword } from './password-reset';
import { prepareAccountEmail } from './account-emails';
import { currentSession, sessionCookie } from './sessions';
import { signInWithPassword } from './sign-in';
import {
  addTestPasskey,
  createTestAccount,
  giveTestRecoveryCodes,
  signUpLinkTo,
  startTestQueue,
  testAuthenticator,
  testPasswordFactor,
  testSignInContext,
  totpCode,
  turnOnTestTwoFactor,
} from './testing';
import { signInWithCode } from './two-factor-sign-in';
import type { TwoFactorContext } from './two-factor';

// The e-mail about a sign-in from a browser that is new to the account (ADR-0010 §2, clarification),
// on a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: TwoFactorContext;

beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue, logger: recordingLogger() };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const site = 'https://householdr.example.org';
const password = 'correct horse battery staple';
let next = 0;

/** A browser with a cookie of its own. */
const browser = () => ({
  address: '192.0.2.1',
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0',
  browser: `browser-${String(++next)}`,
});

const headersWith = (...cookies: Cookie[]) =>
  new Headers({
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
  });

/** An account with a password, that signed in on `client` once. */
const signedIn = async (client = browser()) => {
  const email = `person-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password });
  const cookies = await signIn(email, client);
  const { session } = await currentSession(context.auth, headersWith(...cookies));
  if (!session) throw new Error('No session.');
  await context.db.delete(accountEmails).where(eq(accountEmails.accountId, id));
  const cookie = cookies.find(({ name }) => name === sessionCookie);
  if (!cookie) throw new Error('No cookie.');
  return { id, email, client, session, cookie };
};

const signIn = async (email: string, client: ReturnType<typeof browser>, secret = password) => {
  const result = await signInWithPassword(context, { email, password: secret }, client);
  if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
  return result.cookies;
};

/** How many e-mails about a new browser wait for the account. */
const notices = async (id: string) =>
  (
    await context.db
      .select()
      .from(accountEmails)
      .where(and(eq(accountEmails.accountId, id), eq(accountEmails.kind, 'new-browser')))
  ).length;

/** The token of the reset link the account asks for. */
const resetLinkFor = async (id: string, email: string) => {
  await requestPasswordReset(context, { email });
  const [row] = await context.db
    .select()
    .from(accountEmails)
    .where(and(eq(accountEmails.accountId, id), eq(accountEmails.kind, 'password-reset')));
  const mail = await prepareAccountEmail(context, row?.id ?? '');
  return mail?.kind === 'password-reset' ? mail.link.split('/').at(-1) : undefined;
};

describe('signing in from a browser that is new to the account (ADR-0010 §2)', () => {
  it('e-mails the holder once for each browser, with a password', async () => {
    const { id, email, client } = await signedIn();
    await signIn(email, client);
    expect(await notices(id)).toBe(0);
    const other = browser();
    await signIn(email, other);
    expect(await notices(id)).toBe(1);
    await signIn(email, other);
    expect(await notices(id)).toBe(1);
    const [row] = await context.db
      .select()
      .from(accountEmails)
      .where(eq(accountEmails.accountId, id));
    expect(await prepareAccountEmail(context, row?.id ?? '')).toEqual({
      kind: 'new-browser',
      culture: 'en-BE',
      to: email,
    });
  });

  it('does with a password and a code, once both are right', async () => {
    const { id, email, session, cookie } = await signedIn();
    const factor = testPasswordFactor(password);
    const { key } = await turnOnTestTwoFactor(context, session, cookie, factor);
    const client = browser();
    const step = await signInWithPassword(context, { email, password }, client);
    if (step.ok || step.error !== 'needs-code') throw new Error('No code asked.');
    expect(await notices(id)).toBe(0);
    const code = { code: totpCode(key) };
    expect((await signInWithCode(context, headersWith(...step.cookies), code, client)).ok).toBe(
      true,
    );
    expect(await notices(id)).toBe(1);
  });

  it('does with a passkey', async () => {
    const { id, client, session, cookie } = await signedIn();
    const device = testAuthenticator();
    const factor = testPasswordFactor(password);
    await addTestPasskey(context, session, cookie, client, factor, device);
    const { options, cookies } = await passkeyChallenge(context, new Headers());
    const response = device.authenticate(options as never, site);
    const result = await signInWithPasskey(
      context,
      headersWith(...cookies),
      { response },
      browser(),
    );
    expect(result.ok).toBe(true);
    expect(await notices(id)).toBe(1);
  });

  it('sends nothing for a wrong password, which makes no browser known', async () => {
    const { id, email } = await signedIn();
    const client = browser();
    await signInWithPassword(context, { email, password: 'wrong wrong wrong' }, client);
    expect(await notices(id)).toBe(0);
    await signIn(email, client);
    expect(await notices(id)).toBe(1);
  });

  it('sends nothing if the sign-in can’t be recorded, and tells about the next one', async () => {
    const { id, email } = await signedIn();
    const client = browser();
    const failing = vi.spyOn(queue, 'send').mockRejectedValueOnce(new Error('No queue'));
    try {
      await expect(signIn(email, client)).rejects.toThrow('No queue');
    } finally {
      failing.mockRestore();
    }
    await signIn(email, client);
    expect(await notices(id)).toBe(1);
  });
});

describe('two people who share a browser (ADR-0012 §2, clarification)', () => {
  it('are each told about their own account only, and stored without a link between them', async () => {
    const shared = browser();
    const [one, two] = [await signedIn(shared), await signedIn()];
    await signIn(two.email, shared);
    expect([await notices(one.id), await notices(two.id)]).toEqual([0, 1]);
    const rows = await context.db.select().from(knownBrowsers);
    const hashes = rows
      .filter(({ accountId }) => [one.id, two.id].includes(accountId))
      .map(({ browserHash }) => browserHash);
    expect(hashes).toHaveLength(3);
    expect(new Set(hashes).size).toBe(3);
    expect(JSON.stringify(rows)).not.toContain(shared.browser);
  });
});

describe('a sign-in another e-mail told about (ADR-0010 §2, clarification)', () => {
  it('sends nothing for the one that comes with creating the account', async () => {
    const email = `person-${String(++next)}@example.org`;
    const token = await signUpLinkTo(context, email);
    const fields = {
      ...{ name: 'Ash Lane', headName: 'Robin', country: 'BE', timeZone: 'Europe/Brussels' },
      ...{ language: 'en', headLanguage: 'en', weekStartDay: 1, adult: true, terms: true },
    };
    const signUp = { ...context, terms: null, whatsNew: 0 };
    const started = await householdPasskeyOptions(signUp, token, fields);
    if (!started.ok) throw new Error('Not started.');
    const device = testAuthenticator();
    const response = device.register(started.options as never, site);
    const client = browser();
    const headers = headersWith(...started.cookies);
    const input = { ...fields, response };
    expect((await createHouseholdWithPasskey(signUp, token, headers, input, client)).ok).toBe(true);
    const [account] = await context.db.select().from(accounts).where(eq(accounts.email, email));
    const id = account?.id ?? '';
    expect(await notices(id)).toBe(0);
    // That browser is known from then on.
    const { options, cookies } = await passkeyChallenge(context, new Headers());
    const signed = { response: device.authenticate(options as never, site) };
    expect((await signInWithPasskey(context, headersWith(...cookies), signed, client)).ok).toBe(
      true,
    );
    expect(await notices(id)).toBe(0);
  });

  it('sends nothing for an approved device, then or later', async () => {
    const { id, email, session } = await signedIn();
    const client = browser();
    const asked = await askToSignIn(context, undefined, client);
    const secret = asked.ok ? asked.cookie.value : undefined;
    const shown = await askedToSignIn(context, secret);
    const found = await findAskingDevice(context, session, shown?.code);
    if (!found.ok) throw new Error('Not found.');
    await approveDevice(context, session, { device: found.device.id, account: 'own' }, client);
    expect((await collectSession(context, secret, client)).ok).toBe(true);
    await signIn(email, client);
    expect(await notices(id)).toBe(0);
  });

  it('sends nothing for the browser that just chose a new password with a link, and knows no other', async () => {
    const { id, email, client: before } = await signedIn();
    const token = await resetLinkFor(id, email);
    const client = browser();
    const renewed = `${password} 2`;
    expect(await setNewPassword(context, { token, password: renewed }, client)).toEqual({
      ok: true,
    });
    await signIn(email, client, renewed);
    expect(await notices(id)).toBe(0);
    await signIn(email, browser(), renewed);
    expect(await notices(id)).toBe(1);
    // The one it knew from before is new again.
    await signIn(email, before, renewed);
    expect(await notices(id)).toBe(2);
  });

  it('sends nothing for the browser that just registered a new passkey with a link, and knows no other', async () => {
    const { id, client: before, session, cookie } = await signedIn();
    const factor = testPasswordFactor(password);
    await addTestPasskey(context, session, cookie, before, factor, testAuthenticator());
    const [account] = await context.db.select().from(accounts).where(eq(accounts.id, id));
    const token = await resetLinkFor(id, account?.email ?? '');
    const [code] = await giveTestRecoveryCodes(context, id);
    const started = await recoveryPasskeyOptions(context, token, { code });
    if (!started.ok) throw new Error(`Not started: ${started.error}`);
    const device = testAuthenticator();
    const response = device.register(started.options as never, site);
    const client = browser();
    const headers = headersWith(...started.cookies);
    expect(await recoverWithPasskey(context, token, headers, { response }, client)).toEqual({
      ok: true,
    });
    for (const [at, count] of [
      [client, 0],
      [before, 1],
    ] as const) {
      const { options, cookies } = await passkeyChallenge(context, new Headers());
      const signed = { response: device.authenticate(options as never, site) };
      expect((await signInWithPasskey(context, headersWith(...cookies), signed, at)).ok).toBe(true);
      expect(await notices(id)).toBe(count);
    }
  });
});

describe('how long a browser is known (ADR-0012 §2, clarification)', () => {
  it('is a year from its last sign-in, or as long as the account', async () => {
    const { id, email, client } = await signedIn();
    const known = async () =>
      (await context.db.select().from(knownBrowsers).where(eq(knownBrowsers.accountId, id))).length;
    test.context.clock.advance({ hours: 364 * 24 });
    await signIn(email, client);
    test.context.clock.advance({ hours: 365 * 24 - 1 });
    await forgetOldBrowsers(context);
    expect(await known()).toBe(1);
    test.context.clock.advance({ hours: 1 });
    await forgetOldBrowsers(context);
    expect(await known()).toBe(0);
    await signIn(email, client);
    await context.db.delete(accounts).where(eq(accounts.id, id));
    expect(await known()).toBe(0);
  });
});
