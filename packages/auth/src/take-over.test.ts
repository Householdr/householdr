import {
  accountDeletionOf,
  accountOf,
  askGuardians,
  birthDateToCorrect,
  canForGuarded,
  changeNotificationPreferences,
  childrenToSignIn,
  correctBirthDate,
  createHousehold,
  deleteAccount,
  endGuardianship,
  guardianRequestsFor,
  managedChildrenOf,
  notificationPreferencesOf,
  sawTakeOverEnd,
  takeOverEnded,
  type SavedPreferences,
} from '@householdr/application';
import { lockWaits, managedTestAccount, recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accountPushes,
  accountGuardians,
  accounts,
  guardianRequests,
  householdPaused,
  inHousehold,
  members,
  parentalConsents,
  passkeys,
  profileGuardians,
  rateLimits,
  recoveryCodes,
  sessions,
  suspensions,
  takeOvers,
  verifications,
  type JobQueue,
} from '@householdr/db';
import { and, eq, ne } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accountPasskeys } from './passkeys';
import { holdForDeletion } from './account-deletion';
import { passToGuardians, prepareAccountEmail, queueAccountEmail } from './account-emails';
import { deletionByGuardian } from './guarded-children';
import { answerRequest } from './guardian-requests';
import type { Cookie } from './cookies';
import {
  approveDevice,
  askedToSignIn,
  askToSignIn,
  collectSession,
  findAskingDevice,
} from './device-sign-in';
import { confirmEmailChange, emailChangeAddress } from './email-change';
import {
  makesFirstWayIn,
  recoverWithPasskey,
  recoversPasskey,
  recoveryPasskeyOptions,
} from './passkey-recovery';
import { setNewPassword } from './password-reset';
import type { Session } from './sessions';
import { signInWithPassword } from './sign-in';
import { suspendAccount } from './suspension';
import {
  finishTakeOvers,
  requestTakeOver,
  stopLinkWorks,
  stopTakeOver,
  stopTakeOverByLink,
  takeOver,
} from './take-over';
import {
  addTestPasskey,
  createTestAccount,
  giveTestCalendar,
  passkeyInsteadOfPassword,
  startTestQueue,
  testAuthenticator,
  testPasskeyFactor,
  testSessionOf,
  testSignInContext,
} from './testing';
import type { TwoFactorContext } from './two-factor';

// A child takes over their managed account from the consent age (ADR-0010 §7), after 7 days
// (ADR-0043), on a real database (TEST-11). The tests' clock says 8 October 2026.

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: TwoFactorContext & { terms: null; logger: ReturnType<typeof recordingLogger> };
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue, logger: recordingLogger(), terms: null };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});
beforeEach(async () => {
  await context.db.delete(rateLimits);
});

const client = { address: '192.0.2.1', userAgent: null };
const noFactor = { headers: new Headers(), client };
const password = 'correct horse battery staple';
const notAllowed = { ok: false, error: 'not-allowed' };
const expired = { ok: false, error: 'expired' };
/** The ten recovery codes that come with the first way in (ADR-0030 §1). */
const tenCodes = expect.toSatisfy((codes: string[]) => new Set(codes).size === 10) as string[];
let next = 0;
const newAddress = () => `mia-${String(++next)}@example.org`;

/** An adult with two factors. */
const adult = async () => {
  const email = `person-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password });
  await passkeyInsteadOfPassword(context, id);
  return { id, email };
};

const zones: Record<string, string> = { BE: 'Europe/Brussels', FR: 'Europe/Paris' };

/** Puts the child's account in a household of `head` in `country`, whose profile `head` guards. */
const joinHousehold = async (
  head: string,
  child: string,
  { country, birthDate }: { country: string; birthDate: string },
) => {
  const { db } = context;
  const created = await createHousehold(
    { db, actor: { account: head, twoFactor: true }, account: await accountOf(db, head) },
    {
      ...{ name: 'Ash Lane', headName: 'Robin', country, timeZone: zones[country] },
      ...{ language: 'en', weekStartDay: 1, adult: true },
    },
  );
  if (!created.ok) throw new Error('No household');
  const { householdId } = created;
  await inHousehold(db, householdId, async (tx) => {
    const [profile] = await tx
      .insert(members)
      .values({ householdId, name: 'Mia', role: 'child', birthDate, accountId: child })
      .returning({ id: members.id });
    if (!profile) throw new Error('No profile');
    const memberId = profile.id;
    await tx.insert(profileGuardians).values({ householdId, memberId, accountId: head });
    await tx.insert(parentalConsents).values({
      ...{ householdId, memberId, childAccountId: child, givenBy: head },
      ...{ givenAt: new Date('2025-10-08T08:00:00Z'), text: 'I agree.', language: 'en' },
    });
  });
  return householdId;
};

/**
 * Mia, with a managed account that two adults guard, one a head in each of `countries`, signed in on
 * a device a guardian approved just now.
 */
const mia = async ({ birthDate = '2013-10-08', countries = ['BE'] } = {}) => {
  const robin = await adult();
  const alex = await adult();
  const guardians = [robin.id, alex.id].sort();
  const id = await managedTestAccount(context.db, { birthDate, guardians });
  const households: string[] = [];
  for (const [i, country] of countries.entries()) {
    const head = i === 0 ? robin.id : alex.id;
    households.push(await joinHousehold(head, id, { country, birthDate }));
  }
  const signedIn = await testSessionOf(context.auth, id);
  return { id, robin, guardians, households, ...signedIn };
};
type Mia = Awaited<ReturnType<typeof mia>>;

/** As if a guardian approved the child's device more than 10 minutes ago. */
const approvedBefore = async ({ session }: Mia) => {
  const createdAt = new Date(context.clock.now().subtract({ minutes: 11 }).epochMilliseconds);
  await context.db.update(sessions).set({ createdAt }).where(eq(sessions.id, session.id));
};

/** A session of `account`, which signed in just now itself. */
const signedInNow = async (account: string) => {
  const { session } = await testSessionOf(context.auth, account);
  await context.db
    .update(sessions)
    .set({ approved: false, createdAt: new Date(context.clock.now().epochMilliseconds) })
    .where(eq(sessions.id, session.id));
  return session;
};

/** A device that the child's guardian Robin approved, and that hasn't signed in yet: its secret. */
const approvedDevice = async ({ id, robin }: Mia) => {
  const session = await signedInNow(robin.id);
  const asked = await askToSignIn(context, undefined, client, { forChild: true });
  if (!asked.ok) throw new Error('Not asked');
  const secret = asked.cookie.value;
  const code = (await askedToSignIn(context, secret))?.code;
  const found = await findAskingDevice(context, session, code);
  if (!found.ok) throw new Error('Not found');
  const input = { device: found.device.id, account: `child:${id}` };
  expect(await approveDevice(context, session, input, client)).toEqual({ ok: true });
  return secret;
};

const emailsTo = (account: string) =>
  context.db
    .select({ id: accountEmails.id, kind: accountEmails.kind, email: accountEmails.email })
    .from(accountEmails)
    .where(eq(accountEmails.accountId, account));

/** Asks to take the account over with `email`, and gives the token of the link sent there. */
const linkFor = async (session: Session, email = newAddress()) => {
  expect(await requestTakeOver(context, session, { email }, noFactor)).toEqual({ ok: true, email });
  const [waiting] = (await emailsTo(session.accountId)).filter(
    ({ kind }) => kind === 'email-change',
  );
  if (!waiting) throw new Error('No e-mail');
  // The worker passes the child's other e-mails on to the guardians, but not this one.
  await passToGuardians(context, waiting.id);
  const prepared = await prepareAccountEmail(context, waiting.id);
  if (prepared?.kind !== 'email-change') throw new Error('No link');
  // In the language the child reads the app in (ADR-0014 §6).
  expect(prepared).toMatchObject({ to: email, culture: session.culture });
  return { email, token: prepared.link.split('/').at(-1) ?? '' };
};

/** The context, that much later than the start of the tests. */
const later = (time: Temporal.DurationLike) => ({
  ...context,
  clock: { now: () => context.clock.now().add(time) },
});

/** Confirms the link of a child, which starts the 7 days. */
const started = async ({ session }: Pick<Mia, 'session'>, token: string) => {
  expect(await takeOver(context, session, token)).toEqual({ ok: true, day: '2026-10-15' });
};

/** Lets the 7 days go by, and gives the token of the link that the new address then gets. */
const finished = async (id: string) => {
  await finishTakeOvers(later({ hours: 7 * 24 }));
  const [done] = (await emailsTo(id)).filter(({ kind }) => kind === 'took-over');
  const prepared = done && (await prepareAccountEmail(context, done.id));
  if (prepared?.kind !== 'took-over') throw new Error('Not taken over');
  return prepared.link.split('/').at(-1) ?? '';
};

/** Takes over the account of a child from start to end. */
const takenOver = async (child: Pick<Mia, 'id' | 'session'>, token: string) => {
  await started(child, token);
  return finished(child.id);
};

/** Leaves only `guardian` to guard the child's account. */
const onlyGuardian = ({ id }: Mia, guardian: string) =>
  context.db
    .delete(accountGuardians)
    .where(and(eq(accountGuardians.childId, id), ne(accountGuardians.guardianId, guardian)));

/** What the account and its ways in are now. */
const stateOf = async (id: string) => {
  const { db } = context;
  const [account] = await db
    .select({
      managed: accounts.managed,
      email: accounts.email,
      confirmed: accounts.emailVerified,
      birthDate: accounts.birthDate,
    })
    .from(accounts)
    .where(eq(accounts.id, id));
  return {
    account,
    passkeys: await db.$count(passkeys, eq(passkeys.userId, id)),
    sessions: await db.$count(sessions, eq(sessions.userId, id)),
    guardians: await db.$count(accountGuardians, eq(accountGuardians.childId, id)),
  };
};

/** That confirming with `token` gives `result`, and changes nothing. */
const expectNoChange = async ({ id, session }: Mia, token: string, result: unknown) => {
  const before = await stateOf(id);
  expect(await takeOver(context, session, token)).toEqual(result);
  expect(await stateOf(id)).toEqual(before);
};

/** The channels as they were, with an adult's defaults for what no child gets. */
const ownNow = ({ channels }: SavedPreferences) => ({
  ...channels,
  'plan.drafted': 'push',
  approvals: 'push',
  head: 'push',
  'came-of-age': 'push',
});

describe('a child who takes over their account (ADR-0010 §7)', () => {
  it('gets an own account, without the ways in and the guardians it had', async () => {
    const child = await mia();
    await testSessionOf(context.auth, child.id);
    // As every session ends, so would an address of a calendar (ADR-0041 §2).
    const hasCalendar = await giveTestCalendar(context.db, child.id);
    // One for the guardians that the worker didn't pass on yet.
    await context.db.transaction((tx) => queueAccountEmail(tx, queue, child.id, 'passkey-removed'));
    const { email, token } = await linkFor(child.session);
    expect(await emailChangeAddress(context, child.session, token)).toEqual({ ok: true, email });

    await takenOver(child, token);
    expect(await stateOf(child.id)).toEqual({
      account: { managed: false, email, confirmed: true, birthDate: '2013-10-08' },
      ...{ passkeys: 0, sessions: 0, guardians: 0 },
    });
    expect(await hasCalendar()).toBe(false);
    expect(await emailsTo(child.id)).toMatchObject([{ kind: 'took-over', email: null }]);
    for (const guardian of child.guardians) {
      const mails = (await emailsTo(guardian)).filter(({ kind }) => kind === 'child-took-over');
      expect(mails).toMatchObject([{ kind: 'child-took-over', email: null }]);
      const prepared = await prepareAccountEmail(context, mails[0]?.id ?? '');
      expect(prepared).toMatchObject({ kind: 'child-took-over' });
      expect(JSON.stringify(prepared)).not.toContain(email);
      const pushes = await context.db
        .select({ kind: accountPushes.kind })
        .from(accountPushes)
        .where(eq(accountPushes.accountId, guardian));
      expect(pushes).toEqual([{ kind: 'child-takes-over' }, { kind: 'child-took-over' }]);
    }
  });

  it('is for someone who turned 18 too, whom nobody guards any more, in the same 7 days (ADR-0044)', async () => {
    const child = await mia();
    const { db } = context;
    // What was asked of it lapses with its guardians (ADR-0033).
    const robin = await createTestAccount(context.auth, {
      email: `asks-${child.id}@example.org`,
      password: 'correct horse',
    });
    await db.insert(guardianRequests).values({
      ...{ childId: child.id, askedBy: robin, kind: 'account.delete' },
      expiresAt: new Date('2026-10-15T08:00:00Z'),
    });
    // As the job does at 18.
    await db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, child.id));
    await db.transaction((tx) => endGuardianship(tx, child.id));
    expect(await db.$count(guardianRequests, eq(guardianRequests.childId, child.id))).toBe(0);
    const before = await stateOf(child.id);
    const { email, token } = await linkFor(child.session);
    await started(child, token);
    expect(await stateOf(child.id)).toEqual(before);
    await finished(child.id);
    expect(await stateOf(child.id)).toEqual({
      account: { managed: false, email, confirmed: true, birthDate: null },
      ...{ passkeys: 0, sessions: 0, guardians: 0 },
    });
    for (const guardian of child.guardians) expect(await emailsTo(guardian)).toEqual([]);
  });

  it('lets a household go on that nobody could run, for an adult only (ADR-0018 §8)', async () => {
    const { db, clock } = context;
    for (const role of ['child', 'adult'] as const) {
      const child = await mia();
      const [household = ''] = child.households;
      const { token } = await linkFor(child.session);
      await db.insert(suspensions).values({
        ...{ accountId: child.robin.id, reason: 'taken-over', caseNumber: '2026-1' },
        suspendedAt: new Date(clock.now().epochMilliseconds),
      });
      if (role === 'adult') {
        await db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, child.id));
        await inHousehold(db, household, (tx) =>
          tx.update(members).set({ role, birthDate: null }).where(eq(members.accountId, child.id)),
        );
      }
      const paused = () => inHousehold(db, household, (tx) => householdPaused(tx, household));
      expect(await paused()).toBe(true);
      await started(child, token);
      expect(await paused()).toBe(true);
      await finished(child.id);
      expect(await paused()).toBe(role === 'child');
      const [profile] = await inHousehold(db, household, (tx) =>
        tx.select().from(members).where(eq(members.accountId, child.id)),
      );
      expect(profile?.role).toBe(role === 'child' ? 'child' : 'head');
    }
  });

  it('accepts the instance’s terms, where it has them (§1, clarification)', async () => {
    const child = await mia();
    const { token } = await linkFor(child.session);
    const terms = { url: 'https://householdr.example.org/terms', version: '2026-10-01' };
    const withTerms = { ...context, terms };
    const before = await stateOf(child.id);
    expect(await takeOver(withTerms, child.session, token)).toEqual({ ok: false, error: 'terms' });
    expect(await stateOf(child.id)).toEqual(before);
    // The link still works.
    const taken = await takeOver(withTerms, child.session, token, { terms: true });
    expect(taken).toMatchObject({ ok: true });
    await finished(child.id);
    const [accepted] = await context.db
      .select({ version: accounts.termsVersion, at: accounts.termsAcceptedAt })
      .from(accounts)
      .where(eq(accounts.id, child.id));
    const at = new Date(context.clock.now().epochMilliseconds);
    expect(accepted).toEqual({ version: terms.version, at });
  });

  it('leaves the profile, its guardians and the consents as they were (§9, §10)', async () => {
    const child = await mia();
    const [household = ''] = child.households;
    const kept = () =>
      inHousehold(context.db, household, async (tx) => ({
        members: await tx.select().from(members).orderBy(members.id),
        guardians: await tx.select().from(profileGuardians),
        consents: await tx.select().from(parentalConsents),
      }));
    const before = await kept();
    expect(before.guardians).toHaveLength(1);
    const { token } = await linkFor(child.session);
    await takenOver(child, token);
    expect(await kept()).toEqual(before);
  });

  it('makes a password to sign in with', async () => {
    const child = await mia();
    const { email, token } = await linkFor(child.session);
    const reset = await takenOver(child, token);
    expect(await makesFirstWayIn(context, reset)).toBe(true);
    const made = await setNewPassword(context, { token: reset, password });
    expect(made).toEqual({ ok: true, recoveryCodes: tenCodes });
    expect(await signInWithPassword(context, { email, password }, client)).toMatchObject({
      ok: true,
    });
  });

  it('or makes a passkey (§8, clarification)', async () => {
    const child = await mia();
    const { token } = await linkFor(child.session);
    const reset = await takenOver(child, token);
    expect(await recoversPasskey(context, reset)).toBe(true);
    const started = await recoveryPasskeyOptions(context, reset, {});
    if (!started.ok) throw new Error('Not started');
    type Options = Parameters<ReturnType<typeof testAuthenticator>['register']>[0];
    const response = testAuthenticator().register(
      started.options as Options,
      'https://householdr.example.org',
    );
    const headers = new Headers({
      cookie: started.cookies
        .map(({ name, value }) => `${name}=${encodeURIComponent(value)}`)
        .join('; '),
    });
    const made = await recoverWithPasskey(context, reset, headers, { response }, client);
    expect(made).toEqual({ ok: true, recoveryCodes: tenCodes });
    expect(await stateOf(child.id)).toMatchObject({ passkeys: 1, sessions: 0 });
    expect(await context.db.$count(recoveryCodes, eq(recoveryCodes.accountId, child.id))).toBe(10);
  });

  it('keeps what they get notifications of, and chooses it from then on (ADR-0014 §3)', async () => {
    const { db, clock } = context;
    const child = await mia();
    const asGuardian = { db, clock, account: child.id, guardian: child.robin.id };
    const before = await notificationPreferencesOf(asGuardian);
    if (!before.ok) throw new Error('No preferences');
    const { token } = await linkFor(child.session);
    await takenOver(child, token);
    expect(await notificationPreferencesOf(asGuardian)).toEqual(notAllowed);
    expect(await notificationPreferencesOf({ db, account: child.id })).toEqual({
      ok: true,
      preferences: { ...before.preferences, channels: ownNow(before.preferences), version: 1 },
    });
  });

  it('keeps the choices a guardian saved', async () => {
    const { db, clock } = context;
    const child = await mia();
    const asGuardian = { db, clock, account: child.id, guardian: child.robin.id };
    const chosen = {
      ...{ 'plan.published': 'app', reminders: 'push', 'plan.changed': 'app', swaps: 'app' },
      ...{ 'plan.drafted': 'app', approvals: 'app', head: 'app', 'came-of-age': 'app' },
      ...{
        quietStart: '20:15',
        quietEnd: '07:30',
        'daily-overview': 'push',
        overviewAt: '07:00',
        emailFallback: false,
        weekSummary: false,
        version: 0,
      },
    };
    expect(await changeNotificationPreferences(asGuardian, chosen)).toEqual({ ok: true });
    const before = await notificationPreferencesOf(asGuardian);
    if (!before.ok) throw new Error('No preferences');
    expect(before.preferences.channels.reminders).toBe('push');
    const { token } = await linkFor(child.session);
    await takenOver(child, token);
    expect(await notificationPreferencesOf({ db, account: child.id })).toEqual({
      ok: true,
      preferences: { ...before.preferences, channels: ownNow(before.preferences) },
    });
  });

  it('can’t be reached by a guardian any more, also one of the profile (§7, §9)', async () => {
    const { db, clock } = context;
    const child = await mia();
    const secret = await approvedDevice(child);

    const { token } = await linkFor(child.session);
    await takenOver(child, token);
    expect(await collectSession(context, secret, client)).toMatchObject({ ok: false });
    for (const action of [
      'account.sessions',
      'account.passkeys',
      'account.notifications',
      'account.delete',
      'device.approve',
      'guardian.invite',
    ] as const) {
      expect(await canForGuarded({ db, clock }, child.robin.id, action, child.id)).toBe(false);
    }
    expect(await managedChildrenOf(context, child.robin.id)).toEqual([]);
    const toSignIn = await childrenToSignIn(context, child.robin.id);
    expect(toSignIn).toEqual({ accounts: [], profiles: [], ofAge: [] });
    // An e-mail about the account is the child's.
    await db.delete(accountEmails);
    const id = await db.transaction((tx) => queueAccountEmail(tx, queue, child.id, 'new-browser'));
    await passToGuardians(context, id);
    expect(await emailsTo(child.robin.id)).toEqual([]);
    expect(await emailsTo(child.id)).toHaveLength(1);
  });
});

describe('a child who takes over their account as a device signs in to it (TEST-10)', () => {
  it('ends that session too', async () => {
    const { db } = context;
    const child = await mia();
    const secret = await approvedDevice(child);
    const { token } = await linkFor(child.session);
    await started(child, token);
    const holding = await test.context.db.$client.connect();
    let both;
    try {
      // The device's sign-in stops here, with its session made and not committed yet.
      await holding.query('begin');
      await holding.query('lock table auth.security_records in share mode');
      const collecting = collectSession(context, secret, client);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
      const taking = finishTakeOvers(later({ hours: 7 * 24 }));
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(2);
      await holding.query('commit');
      both = Promise.all([collecting, taking]);
    } finally {
      // Never back into the pool, in case its transaction is still open.
      holding.release(true);
    }
    expect(await both).toMatchObject([{ ok: true }, undefined]);
    expect(await stateOf(child.id)).toMatchObject({ sessions: 0, guardians: 0 });
  });
});

describe('asking to take an account over (ADR-0010 §7)', () => {
  const ask = ({ session }: Pick<Mia, 'session'>, email = newAddress()) =>
    requestTakeOver(context, session, { email }, noFactor);

  it('is for a managed account from the consent age of its household’s country (§9)', async () => {
    expect(await ask(await mia({ birthDate: '2013-10-09' }))).toEqual(notAllowed);
    expect(await ask(await mia({ birthDate: '2013-10-08' }))).toMatchObject({ ok: true });
    const { id } = await adult();
    expect(await ask(await testSessionOf(context.auth, id))).toEqual(notAllowed);
  });

  it('goes by the highest age of several countries, and of none (§9)', async () => {
    const both = ['BE', 'FR'];
    expect(await ask(await mia({ birthDate: '2011-10-09', countries: both }))).toEqual(notAllowed);
    const old = await mia({ birthDate: '2011-10-08', countries: both });
    expect(await ask(old)).toMatchObject({ ok: true });
    expect(await ask(await mia({ birthDate: '2010-10-09', countries: [] }))).toEqual(notAllowed);
    const oldest = await mia({ birthDate: '2010-10-08', countries: [] });
    expect(await ask(oldest)).toMatchObject({ ok: true });
  });

  it('needs a recent approval of the device, or one of the account’s passkeys (ADR-0028 §3)', async () => {
    const child = await mia();
    const [name = '', value = ''] = (child.headers.get('cookie') ?? '').split('=');
    const cookie: Cookie = { name, value: decodeURIComponent(value), options: { path: '/' } };
    const authenticator = testAuthenticator();
    const { session } = child;
    const added = await addTestPasskey(context, session, cookie, client, noFactor, authenticator);
    expect(added).toMatchObject({ ok: true });
    await approvedBefore(child);
    expect(await ask(child)).toEqual({ ok: false, error: 'factor' });

    // Its answer counts for this change only.
    const answer = (change: 'take-over' | 'remove-passkey') =>
      testPasskeyFactor(context, session, cookie, change, authenticator);
    const email = newAddress();
    const other = await answer('remove-passkey');
    expect(await requestTakeOver(context, session, { email }, other)).toEqual({
      ok: false,
      error: 'passkey',
    });
    const right = await answer('take-over');
    expect(await requestTakeOver(context, session, { email }, right)).toEqual({ ok: true, email });
  });

  it('says nothing about an address that has an account (§2)', async () => {
    const child = await mia();
    const { email } = await adult();
    expect(await ask(child, email)).toEqual({ ok: true, email });
    expect(await emailsTo(child.id)).toEqual([]);
    expect(await ask(child, 'no address')).toEqual({ ok: false, error: 'invalid' });
  });

  it('is limited like a change of address (ADR-0017 §5)', async () => {
    const child = await mia();
    for (let i = 0; i < 3; i++) expect(await ask(child)).toMatchObject({ ok: true });
    expect(await ask(child)).toEqual({ ok: false, error: 'later' });
  });
});

describe('a link to take an account over that no longer fits (ADR-0010 §7)', () => {
  it('works once, also when confirmed twice at the same moment', async () => {
    const child = await mia();
    const { token } = await linkFor(child.session);
    const results = await Promise.all([1, 2].map(() => takeOver(context, child.session, token)));
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(results.filter(({ ok }) => !ok)).toEqual([expired]);
    for (const guardian of child.guardians) expect(await emailsTo(guardian)).toHaveLength(1);
    expect(await takeOver(context, child.session, token)).toEqual(expired);
  });

  it('changes nothing once the child isn’t of the consent age by a corrected birth date', async () => {
    const child = await mia();
    const { token } = await linkFor(child.session);
    await context.db
      .update(accounts)
      .set({ birthDate: '2015-10-08' })
      .where(eq(accounts.id, child.id));
    await expectNoChange(child, token, expired);
  });

  it('changes nothing while the account is suspended', async () => {
    const child = await mia();
    const { token } = await linkFor(child.session);
    await context.db.insert(suspensions).values({
      ...{ accountId: child.id, reason: 'taken-over', caseNumber: '2026-1' },
      suspendedAt: new Date(context.clock.now().epochMilliseconds),
    });
    await expectNoChange(child, token, expired);
  });

  it('changes nothing once the session ended or the account is gone', async () => {
    const child = await mia();
    const { token } = await linkFor(child.session);
    await context.db.delete(sessions).where(eq(sessions.id, child.session.id));
    await expectNoChange(child, token, expired);
    await context.db.delete(accounts).where(eq(accounts.id, child.id));
    await expectNoChange(child, token, expired);
  });

  it('changes nothing for an address that got an account meanwhile, or another account', async () => {
    const child = await mia();
    const { email, token } = await linkFor(child.session);
    const other = await mia();
    await expectNoChange(other, token, { ok: false, error: 'other-account' });
    await createTestAccount(context.auth, { email, password });
    await expectNoChange(child, token, { ok: false, error: 'taken' });
    expect(await accountPasskeys(context, child.session)).toHaveLength(1);
  });

  it('is no change of address, which a managed account hasn’t', async () => {
    const child = await mia();
    const { token } = await linkFor(child.session);
    const before = await stateOf(child.id);
    expect(await confirmEmailChange(context, child.session, token)).toEqual(expired);
    expect(await stateOf(child.id)).toEqual(before);
  });
});

/** The kinds of e-mail and push that `account` was sent about taking an account over. */
const toldOf = async (account: string) => {
  const pushes = await context.db
    .select({ kind: accountPushes.kind })
    .from(accountPushes)
    .where(eq(accountPushes.accountId, account))
    .orderBy(accountPushes.at);
  return {
    emails: (await emailsTo(account)).map(({ kind }) => kind).sort(),
    pushes: pushes.map(({ kind }) => kind).sort(),
  };
};

/** A child who started the 7 days, with the token of the link to stop them, and the address. */
const taking = async (options?: Parameters<typeof mia>[0]) => {
  const child = await mia(options);
  const { email, token } = await linkFor(child.session);
  await started(child, token);
  const [sent] = await emailsTo(child.id);
  if (!sent) throw new Error('No e-mail');
  await passToGuardians(context, sent.id);
  const prepared = await prepareAccountEmail(context, sent.id);
  if (prepared?.kind !== 'take-over-started') throw new Error('No link');
  expect(prepared).toMatchObject({ to: email, day: '2026-10-15' });
  return { ...child, email, stop: prepared.link.split('/').at(-1) ?? '' };
};
type Taking = Awaited<ReturnType<typeof taking>>;

/** Whether anything is left of the child taking the account over. */
const left = async (id: string) => ({
  open: await context.db.$count(takeOvers, eq(takeOvers.accountId, id)),
  links: await context.db.$count(
    verifications,
    and(eq(verifications.purpose, 'take-over-stop'), eq(verifications.value, id)),
  ),
});
const nothing = { open: 0, links: 0 };

describe('the 7 days of taking an account over (ADR-0043)', () => {
  it('leave the account as it was, and tell everyone, without the address', async () => {
    const child = await mia();
    const { email, token } = await linkFor(child.session);
    const before = await stateOf(child.id);
    await started(child, token);
    expect(await stateOf(child.id)).toEqual(before);
    expect(await managedChildrenOf(context, child.robin.id)).toHaveLength(1);
    expect(await toldOf(child.id)).toEqual({
      emails: ['take-over-started'],
      pushes: ['take-over-started'],
    });
    for (const guardian of child.guardians) {
      expect(await toldOf(guardian)).toEqual({
        emails: ['child-takes-over'],
        pushes: ['child-takes-over'],
      });
      const [mail] = await emailsTo(guardian);
      const prepared = await prepareAccountEmail(context, mail?.id ?? '');
      expect(prepared).toMatchObject({ kind: 'child-takes-over', day: '2026-10-15' });
      expect(JSON.stringify(prepared)).not.toContain(email);
      expect(JSON.stringify(prepared)).not.toContain(child.id);
    }
  });

  it('are over after 7 days, not before, and only once', async () => {
    const child = await taking();
    const before = await stateOf(child.id);
    await finishTakeOvers(later({ hours: 7 * 24 - 1, minutes: 59 }));
    expect(await stateOf(child.id)).toEqual(before);
    const days = { hours: 7 * 24 };
    await Promise.all([finishTakeOvers(later(days)), finishTakeOvers(later(days))]);
    await finishTakeOvers(later(days));
    expect(await stateOf(child.id)).toMatchObject({ account: { managed: false }, sessions: 0 });
    expect(await left(child.id)).toEqual(nothing);
    expect((await toldOf(child.id)).emails).toEqual(['took-over']);
    for (const guardian of child.guardians) {
      const { emails } = await toldOf(guardian);
      expect(emails).toEqual(['child-takes-over', 'child-took-over']);
    }
  });

  it('are one at a time: another address takes stopping first', async () => {
    const child = await taking();
    const ask = () => requestTakeOver(context, child.session, { email: newAddress() }, noFactor);
    expect(await ask()).toEqual({ ok: false, error: 'open' });
    expect(await stopTakeOver(context, child.session)).toBe(true);
    expect(await ask()).toMatchObject({ ok: true });
  });

  it('go on when the devices are signed out, and are the same without a guardian', async () => {
    const child = await taking();
    await context.db.delete(accountGuardians).where(eq(accountGuardians.childId, child.id));
    await context.db.delete(sessions).where(eq(sessions.userId, child.id));
    await finishTakeOvers(later({ hours: 7 * 24 }));
    expect(await stateOf(child.id)).toMatchObject({ account: { managed: false } });
  });

  it('don’t look at the age again, and go on at 18', async () => {
    const { db } = context;
    const younger = await taking();
    await db.update(accounts).set({ birthDate: '2015-10-08' }).where(eq(accounts.id, younger.id));
    const grown = await taking();
    await db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, grown.id));
    await db.transaction((tx) => endGuardianship(tx, grown.id));
    // Someone who turned 18 meanwhile waits too, rather than starting over.
    const asked = await requestTakeOver(context, grown.session, { email: newAddress() }, noFactor);
    expect(asked).toEqual({ ok: false, error: 'open' });
    await finishTakeOvers(later({ hours: 7 * 24 }));
    for (const { id } of [younger, grown]) {
      expect(await stateOf(id)).toMatchObject({ account: { managed: false }, guardians: 0 });
    }
  });

  it('go on when a guardian steps down, and tell one who joined meanwhile', async () => {
    const child = await taking();
    const [first = '', second = ''] = child.guardians;
    const { id: joined } = await adult();
    await context.db.insert(accountGuardians).values({ childId: child.id, guardianId: joined });
    await context.db
      .delete(accountGuardians)
      .where(and(eq(accountGuardians.childId, child.id), eq(accountGuardians.guardianId, first)));
    await finishTakeOvers(later({ hours: 7 * 24 }));
    expect((await toldOf(first)).emails).toEqual(['child-takes-over']);
    expect((await toldOf(second)).emails).toEqual(['child-takes-over', 'child-took-over']);
    expect((await toldOf(joined)).emails).toEqual(['child-took-over']);
  });

  it('keep one account’s failure from the others, and the log names it by id (CODE-3)', async () => {
    const [failing, other] = [await taking(), await taking()];
    await test.owner.$client.query(`create function refuse() returns trigger language plpgsql as
      $$ begin raise 'refused'; end $$;
      create trigger refuse before update on auth.accounts for each row
      when (old.id = '${failing.id}') execute function refuse()`);
    const logger = recordingLogger();
    const due = { ...later({ hours: 7 * 24 }), logger };
    try {
      await expect(finishTakeOvers(due)).rejects.toThrow('take-over.failed: 1 accounts');
    } finally {
      await test.owner.$client.query('drop trigger refuse on auth.accounts');
    }
    const fields = { account: failing.id };
    expect(logger.lines).toEqual([{ level: 'error', event: 'take-over.failed', fields }]);
    expect(await stateOf(other.id)).toMatchObject({ account: { managed: false } });
    expect(await left(failing.id)).toEqual({ open: 1, links: 1 });
    await finishTakeOvers(due);
    expect(await stateOf(failing.id)).toMatchObject({ account: { managed: false } });
  });
});

describe('what guardians can’t do meanwhile (ADR-0043 §5)', () => {
  const takingOver = { ok: false, error: 'taking-over' };

  it('is deleting the account or changing its birth date, alone or asking', async () => {
    const child = await taking();
    const guardian = child.robin.id;
    const asGuardian = { ...context, guardian, recentSignIn: true };
    const input = { child: child.id, birthDate: '2013-10-07' };
    const session = await signedInNow(guardian);
    const deletion = await deletionByGuardian(context, session, child.id);
    const asked = { shownAs: 'former member', expected: '', shownAgain: 2 };
    for (const alone of [false, true]) {
      if (alone) await onlyGuardian(child, guardian);
      expect(await correctBirthDate(asGuardian, input)).toEqual(takingOver);
      expect(await deleteAccount(deletion, asked)).toEqual(takingOver);
      expect(await accountDeletionOf(deletion)).toEqual(takingOver);
    }
    const asker = { ...context, account: guardian, recentSignIn: true };
    for (const kind of ['account.birth-date', 'account.delete']) {
      expect(await askGuardians(asker, { kind, ...input })).toEqual(takingOver);
    }
    expect(await birthDateToCorrect(asGuardian, child.id)).toMatchObject({ takingOver: true });
    // Once it ended, they can again.
    expect(await stopTakeOver(context, child.session)).toBe(true);
    expect(await correctBirthDate(asGuardian, input)).toEqual({ ok: true });
  });

  it('is agreeing to what was asked before, which stays open; refusing it is fine', async () => {
    const child = await mia();
    const [asks = '', answers = ''] = child.guardians;
    const asker = { ...context, account: asks, recentSignIn: true };
    const wish = { kind: 'account.birth-date', child: child.id, birthDate: '2013-10-07' };
    expect(await askGuardians(asker, wish)).toEqual({ ok: true });
    const { token } = await linkFor(child.session);
    await started(child, token);
    const session = await signedInNow(answers);
    const open = async () => (await guardianRequestsFor(context, answers)).requests;
    const [request] = await open();
    expect(request).toMatchObject({ takingOver: true });
    const answer = (answered: string) =>
      answerRequest(context, session, { request: request?.id, answer: answered });
    expect(await answer('yes')).toEqual(takingOver);
    expect(await open()).toHaveLength(1);
    expect(await stopTakeOver(context, child.session)).toBe(true);
    expect(await answer('yes')).toEqual({ ok: true, done: 'account.birth-date' });
    expect(await askGuardians(asker, { ...wish, birthDate: '2013-10-06' })).toEqual({ ok: true });
    const [again] = await open();
    const refused = { request: again?.id, answer: 'no' };
    expect(await answerRequest(context, session, refused)).toEqual({ ok: true, done: 'refused' });
  });
});

describe('every way out of taking an account over, in every order (ADR-0043 §2, §5; TEST-10)', () => {
  /** Each way out, and what it says when nothing is left to end. */
  const ways = {
    'stopped in the app': ({ session }: Taking) => stopTakeOver(context, session),
    'stopped by the link': ({ stop }: Taking) => stopTakeOverByLink(context, stop),
    'done after 7 days': async () => {
      await finishTakeOvers(later({ hours: 7 * 24 }));
    },
    suspended: ({ id }: Taking) =>
      suspendAccount(
        context,
        { account: id, reason: 'taken-over', caseNumber: '2026-1' },
        { preview: false },
      ),
    deleted: async ({ id }: Taking) => {
      const { db, clock } = context;
      await deleteAccount(
        {
          ...{ db, clock, queue, account: id, byOperator: true, recentSignIn: true },
          holdAccount: (tx) =>
            holdForDeletion(tx, { accountId: id, stillDue: () => Promise.resolve(true) }),
        },
        { shownAs: 'former member', expected: '', shownAgain: 2 },
      );
    },
  };
  type Way = keyof typeof ways;
  const names = Object.keys(ways) as Way[];
  const pairs = names.flatMap((first) => names.map((second) => [first, second] as const));

  /** What a guardian was told that it came to: once, or never when suspended or deleted. */
  const outcomes = async ({ guardians }: Taking) => {
    const told = [];
    for (const guardian of guardians) {
      const { emails, pushes } = await toldOf(guardian);
      const came = (kind: string) => kind !== 'child-takes-over';
      expect(pushes.filter(came)).toEqual(emails.filter(came));
      told.push(emails.filter(came));
    }
    const [one = [], other] = told;
    expect(other).toEqual(one);
    return one;
  };

  /** That the account is either as it was or the child's own, as its guardians were told. */
  const fitting = async (child: Taking) => {
    expect(await left(child.id)).toEqual(nothing);
    const told = await outcomes(child);
    expect(told.length).toBeLessThanOrEqual(1);
    const { account, guardians } = await stateOf(child.id);
    if (account) {
      const own = told[0] === 'child-took-over';
      expect(account.managed).toBe(!own);
      expect(account.email === child.email).toBe(own);
      expect(guardians).toBe(own ? 0 : 2);
    }
    return told;
  };

  it.each(pairs)('%s, then %s', async (first, second) => {
    const child = await taking();
    await ways[first](child);
    const ended = first.startsWith('stopped');
    const told = ended
      ? ['child-take-over-ended']
      : first === 'done after 7 days'
        ? ['child-took-over']
        : [];
    expect(await fitting(child)).toEqual(told);
    expect(await stopLinkWorks(context, child.stop)).toBe(false);
    const again = await ways[second](child);
    if (second.startsWith('stopped')) expect(again).toBe(false);
    // Nothing more comes of it: nobody is told twice.
    expect(await fitting(child)).toEqual(told);
  });

  it.each(pairs.filter(([first, second]) => names.indexOf(first) <= names.indexOf(second)))(
    '%s and %s at the same moment',
    async (first, second) => {
      for (let round = 0; round < 3; round += 1) {
        const child = await taking({ birthDate: '2011-03-02', countries: ['BE', 'FR'] });
        await Promise.all([ways[first](child), ways[second](child)]);
        const told = await fitting(child);
        const silent = ['suspended', 'deleted'];
        if (!silent.includes(first) && !silent.includes(second)) expect(told).toHaveLength(1);
      }
    },
  );

  it.each(['stopped in the app', 'stopped by the link'] as const)(
    '%s, it can be asked again at once, and the older link does nothing to that',
    async (way) => {
      const child = await taking();
      expect(await ways[way](child)).toBe(true);
      expect(await toldOf(child.id)).toMatchObject({
        emails: ['take-over-ended'],
        pushes: ['take-over-ended', 'take-over-started'],
      });
      const { email, token } = await linkFor(child.session);
      await started(child, token);
      expect(await stopTakeOverByLink(context, child.stop)).toBe(false);
      await finished(child.id);
      expect(await stateOf(child.id)).toMatchObject({ account: { managed: false, email } });
    },
  );

  it('ends when the new address got an account meanwhile, and tells everyone', async () => {
    const child = await taking();
    const before = await stateOf(child.id);
    await createTestAccount(context.auth, { email: child.email, password });
    await finishTakeOvers(later({ hours: 7 * 24 }));
    expect(await stateOf(child.id)).toEqual(before);
    expect(await fitting(child)).toEqual(['child-take-over-ended']);
    const [ended] = await emailsTo(child.id);
    const prepared = await prepareAccountEmail(context, ended?.id ?? '');
    expect(prepared).toMatchObject({ kind: 'take-over-ended', to: child.email });
  });

  it('sends nothing any more about one that ended before its e-mails went out', async () => {
    const child = await mia();
    const { token } = await linkFor(child.session);
    await started(child, token);
    const sent = await emailsTo(child.id);
    const [toGuardian] = await emailsTo(child.robin.id);
    expect(await stopTakeOver(context, child.session)).toBe(true);
    expect(await prepareAccountEmail(context, sent[0]?.id ?? '')).toBeNull();
    expect(await prepareAccountEmail(context, toGuardian?.id ?? '')).toBeNull();
    expect(await left(child.id)).toEqual(nothing);
  });

  it('never leaves a link behind when its e-mail is made at that moment', async () => {
    for (let round = 0; round < 5; round += 1) {
      const child = await mia();
      const { token } = await linkFor(child.session);
      await started(child, token);
      const [sent] = await emailsTo(child.id);
      await Promise.all([
        prepareAccountEmail(context, sent?.id ?? ''),
        stopTakeOver(context, child.session),
      ]);
      expect(await left(child.id)).toEqual(nothing);
    }
  });

  it('ends while a guardian’s account is deleted, and tells the other', async () => {
    const { db } = context;
    // Whichever of the two is held first, and also when the worker ends it.
    for (const which of [0, 1] as const) {
      for (const way of ['stopped in the app', 'stopped by the link', 'finished'] as const) {
        // In no household, where a guardian who heads one or gave consent isn't deleted like this.
        const child = await taking({ birthDate: '2010-10-08', countries: [] });
        const [gone, stays] = [child.guardians[which] ?? '', child.guardians[1 - which] ?? ''];
        const deleting = await db.$client.connect();
        let ending;
        try {
          await deleting.query('begin');
          await deleting.query('select from auth.accounts where id = $1 for update', [gone]);
          ending = way === 'finished' ? finishTakeOvers(later({ hours: 168 })) : ways[way](child);
          await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
          await deleting.query('delete from auth.accounts where id = $1', [gone]);
          await deleting.query('commit');
        } finally {
          // Never back into the pool, in case its transaction is still open.
          deleting.release(true);
        }
        expect(await ending, way).toBe(way === 'finished' ? undefined : true);
        const kind = way === 'finished' ? 'child-took-over' : 'child-take-over-ended';
        expect((await emailsTo(stays)).map((mail) => mail.kind)).toContain(kind);
        expect(await db.$count(takeOvers, eq(takeOvers.accountId, child.id))).toBe(0);
      }
    }
  });

  it('is told in the app until it is seen, or is asked again, but not once it is done or suspended (§4)', async () => {
    const { db } = context;
    const untold = async (ended: (child: Awaited<ReturnType<typeof taking>>) => unknown) => {
      const child = await taking();
      expect(await takeOverEnded(db, child.id)).toBe(false);
      await ended(child);
      return { child, told: await takeOverEnded(db, child.id) };
    };
    const { child, told } = await untold(ways['stopped by the link']);
    expect(told).toBe(true);
    await sawTakeOverEnd(context, child.id);
    expect(await takeOverEnded(db, child.id)).toBe(false);
    const inApp = await untold(ways['stopped in the app']);
    expect(inApp.told).toBe(true);
    await started(inApp.child, (await linkFor(inApp.child.session)).token);
    expect(await takeOverEnded(db, inApp.child.id)).toBe(false);
    expect((await untold(ways['done after 7 days'])).told).toBe(false);
    expect((await untold(ways.suspended)).told).toBe(false);
  });

  it('has its first pushes written at the moment it started, by which they still count', async () => {
    const child = await taking();
    const { db } = context;
    const [open] = await db.select().from(takeOvers).where(eq(takeOvers.accountId, child.id));
    for (const account of [child.id, ...child.guardians]) {
      const pushes = await db
        .select()
        .from(accountPushes)
        .where(eq(accountPushes.accountId, account));
      expect(pushes.map(({ at }) => at)).toEqual([open?.startedAt]);
    }
  });

  it.each(['stopped in the app', 'stopped by the link'] as const)(
    '%s, from 18 too, and can be asked again (ADR-0044)',
    async (way) => {
      const { db } = context;
      const child = await mia();
      await db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, child.id));
      await db.transaction((tx) => endGuardianship(tx, child.id));
      await started(child, (await linkFor(child.session)).token);
      const [sent] = await emailsTo(child.id);
      const prepared = await prepareAccountEmail(context, sent?.id ?? '');
      if (prepared?.kind !== 'take-over-started') throw new Error('No link');
      expect(prepared.guarded).toBe(false);
      const stop = prepared.link.split('/').at(-1) ?? '';
      const before = await stateOf(child.id);
      const stopped =
        way === 'stopped in the app'
          ? stopTakeOver(context, child.session)
          : stopTakeOverByLink(context, stop);
      expect(await stopped).toBe(true);
      await finishTakeOvers(later({ hours: 7 * 24 }));
      expect(await stateOf(child.id)).toEqual(before);
      expect(await takeOverEnded(db, child.id)).toBe(true);
      for (const guardian of child.guardians) {
        expect(await toldOf(guardian)).toEqual({ emails: [], pushes: [] });
      }
      const { email, token } = await linkFor(child.session);
      await started(child, token);
      await finished(child.id);
      expect(await stateOf(child.id)).toMatchObject({ account: { managed: false, email } });
    },
  );

  it('needs a session, or a link that is right', async () => {
    const child = await taking();
    await context.db.delete(sessions).where(eq(sessions.id, child.session.id));
    expect(await stopTakeOver(context, child.session)).toBe(false);
    for (const token of [undefined, '', 'wrong', 'x'.repeat(300)]) {
      expect(await stopLinkWorks(context, token)).toBe(false);
      expect(await stopTakeOverByLink(context, token)).toBe(false);
    }
    expect(await left(child.id)).toMatchObject({ open: 1 });
    expect(await stopTakeOverByLink(context, child.stop)).toBe(true);
  });
});

describe('suspending the account at the same moment (TEST-10)', () => {
  const suspend = (account: string) =>
    suspendAccount(
      context,
      { account, reason: 'taken-over', caseNumber: '2026-1' },
      { preview: false },
    );
  const rounds = Array.from({ length: 8 });
  /** Children in two households each, as both changes lock those and the account. */
  const children = () =>
    Promise.all(rounds.map(() => mia({ birthDate: '2011-03-02', countries: ['BE', 'FR'] })));

  it('never waits in a circle with taking it over', async () => {
    for (const child of await children()) {
      const { token } = await linkFor(child.session);
      const [suspended, taken] = await Promise.all([
        suspend(child.id),
        takeOver(context, child.session, token),
      ]);
      expect(suspended).toMatchObject({ ok: true });
      if (!taken.ok) expect(taken).toEqual(expired);
    }
  });

  it('never waits in a circle with correcting the birth date', async () => {
    for (const child of await children()) {
      const guardian = child.robin.id;
      await onlyGuardian(child, guardian);
      const [suspended, corrected] = await Promise.all([
        suspend(child.id),
        correctBirthDate(
          { ...context, guardian, recentSignIn: true },
          { child: child.id, birthDate: '2011-03-03' },
        ),
      ]);
      expect(suspended).toMatchObject({ ok: true });
      if (!corrected.ok) expect(corrected).toEqual({ ok: false, error: 'suspended' });
    }
  });
});
