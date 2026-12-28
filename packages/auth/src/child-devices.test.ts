import {
  accountOf,
  addChild,
  childrenToSignIn,
  createHousehold,
  membership,
  unlinkAccount,
} from '@householdr/application';
import { managedTestAccount, recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accountGuardians,
  accounts,
  deviceRequests,
  guardianRequests,
  households,
  inHousehold,
  members,
  parentalConsents,
  passkeys,
  profileGuardians,
  rateLimits,
  securityRecords,
  sessions,
  type JobQueue,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Cookie } from './cookies';
import {
  approveDevice,
  askedToSignIn,
  askToSignIn,
  collectSession,
  findAskingDevice,
} from './device-sign-in';
import { confirmAddingPasskey } from './passkeys';
import { currentSession, signOutOtherDevices, type Session } from './sessions';
import {
  createTestAccount,
  passkeyInsteadOfPassword,
  startTestQueue,
  testPasswordFactor,
  testSessionOf,
  testSignInContext,
} from './testing';
import type { TwoFactorContext } from './two-factor';

// Signing in a child's own device by a guardian's approval, which makes the child's managed account
// the first time (ADR-0010 §4, §7, §9), on a real database (TEST-11).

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
beforeEach(async () => {
  await context.db.delete(rateLimits);
});

const phone = { address: '192.0.2.1', userAgent: null };
const tablet = {
  address: '198.51.100.7',
  userAgent: 'Mozilla/5.0 (Android 16; Tablet; rv:143.0) Gecko/143.0 Firefox/143.0',
};
const consent = { text: 'I agree to their own device.', language: 'en' };
const notAllowed = { ok: false, error: 'not-allowed' };
let next = 0;

const cookieHeader = (cookies: Cookie[]) =>
  new Headers({
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
  });

/** An adult who just signed in, with two factors unless said otherwise. */
const adult = async ({ twoFactor = true } = {}) => {
  const email = `person-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password: 'correct horse battery' });
  if (twoFactor) {
    await passkeyInsteadOfPassword(context, id);
  }
  const { session } = await testSessionOf(context.auth, id);
  // Signed in by themselves just now, not by an approval.
  const createdAt = new Date(context.clock.now().epochMilliseconds);
  await context.db
    .update(sessions)
    .set({ approved: false, createdAt })
    .where(eq(sessions.id, session.id));
  return { id, session };
};

/** A household in Belgium with the head Robin, who added Mia's profile, `born` so long ago. */
const family = async (born: Temporal.DurationLike = { years: 9 }) => {
  const robin = await adult();
  const { db, clock } = context;
  const created = await createHousehold(
    {
      db,
      actor: { account: robin.id, twoFactor: true },
      account: await accountOf(db, robin.id),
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
  const { householdId } = created;
  const member = await membership(context, robin.id, householdId);
  if (!member) throw new Error('No member');
  const consentText = { text: 'I agree to a profile.', language: 'en' };
  const today = clock.now().toZonedDateTimeISO('Europe/Brussels').toPlainDate();
  const birthDate = today.subtract(born).toString();
  const added = await addChild(
    { db, clock, householdId, member, consentText },
    { name: 'Mia', birthDate, consent: true },
  );
  if (!added.ok) throw new Error('No child');
  /** Adds an adult to the household as `role`, guarding Mia's profile or not. */
  const join = async (
    account: string,
    { role, guards }: { role: 'head' | 'adult'; guards: boolean },
  ) => {
    await inHousehold(db, householdId, async (tx) => {
      await tx.insert(members).values({ householdId, name: 'Alex', role, accountId: account });
      if (!guards) return;
      const guarded = { householdId, memberId: added.memberId, accountId: account };
      await tx.insert(profileGuardians).values(guarded);
    });
  };
  const mia = `profile:${householdId}:${added.memberId}`;
  return { robin, householdId, memberId: added.memberId, birthDate, mia, join };
};

/** The tablet asks for a parent: its secret, and the request as `session` finds it. */
const ask = async (session: Session, children: string[] = []) => {
  const asked = await askToSignIn(context, undefined, tablet, { forChild: true, children });
  if (!asked.ok) throw new Error('Not asked');
  const secret = asked.cookie.value;
  const found = await findAskingDevice(
    context,
    session,
    (await askedToSignIn(context, secret))?.code,
  );
  if (!found.ok) throw new Error('Not found');
  expect(found.device.forChild).toBe(true);
  return { secret, device: found.device.id, shared: found.device.shared };
};

const childrenOf = (guardian: string) =>
  context.db
    .select({ id: accounts.id })
    .from(accountGuardians)
    .innerJoin(accounts, eq(accounts.id, accountGuardians.childId))
    .where(eq(accountGuardians.guardianId, guardian));

/** Mia, with an account and a tablet that is approved but not signed in yet. */
const withTablet = async ({ culture = 'en-BE' } = {}) => {
  const home = await family();
  const { secret, device } = await ask(home.robin.session);
  const input = { device, account: home.mia, consent };
  const session = { ...home.robin.session, culture };
  expect(await approveDevice(context, session, input, phone)).toEqual({ ok: true });
  const [child] = await childrenOf(home.robin.id);
  if (!child) throw new Error('No account');
  return { ...home, secret, child: child.id };
};

const collect = async (secret: string) => {
  const result = await collectSession(context, secret, tablet);
  if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
  const headers = cookieHeader(result.cookies);
  const { session, cookies } = await currentSession(context.auth, headers);
  if (!session) throw new Error('No session');
  return { session, headers, cookies };
};

describe('setting up a child’s first device (ADR-0010 §7, §9)', () => {
  it('makes the child’s account, with its guardians and consents, and signs the device in', async () => {
    const { robin, householdId, memberId, birthDate, secret, child } = await withTablet({
      culture: 'nl-NL',
    });
    // Known to be managed with the session, unlike their guardian's.
    expect((await collect(secret)).session).toMatchObject({
      ...{ accountId: child, managed: true, approved: true },
    });
    const [account] = await context.db.select().from(accounts).where(eq(accounts.id, child));
    expect(account).toMatchObject({
      ...{ name: 'Mia', managed: true, birthDate },
      // Reads as its guardian does, to begin with (§7, clarification).
      culture: 'nl-NL',
      ...{ email: `${child}@managed.invalid`, emailVerified: false },
    });
    const kept = await inHousehold(context.db, householdId, async (tx) => ({
      member: await tx.select().from(members).where(eq(members.id, memberId)),
      guardians: await tx.select().from(profileGuardians),
      consents: await tx.select().from(parentalConsents).orderBy(parentalConsents.text),
    }));
    expect(kept.member).toMatchObject([{ accountId: child, hadAccount: true, role: 'child' }]);
    // The profile keeps its own, for changes to it (ADR-0029).
    expect(kept.guardians).toMatchObject([{ memberId, accountId: robin.id }]);
    const both = { memberId, childAccountId: child, givenBy: robin.id };
    expect(kept.consents).toMatchObject([
      { ...both, text: 'I agree to a profile.' },
      { ...both, ...consent },
    ]);
  });

  it('records which guardian approved it, and has every guardian e-mailed (§4, ADR-0018 §6)', async () => {
    const { robin, child } = await withTablet();
    const records = await context.db
      .select()
      .from(securityRecords)
      .where(eq(securityRecords.accountId, child));
    expect(records).toMatchObject([
      { kind: 'device-approval', approvedBy: robin.id, browser: 'Firefox', ipAddress: null },
    ]);
    const mails = await context.db
      .select({ kind: accountEmails.kind })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, child));
    expect(mails).toEqual([{ kind: 'device-approved' }]);
  });

  it('makes another once that account is unlinked, which keeps its own consents (§10)', async () => {
    const { robin, householdId, memberId, mia, child } = await withTablet();
    const member = await membership(context, robin.id, householdId);
    if (!member) throw new Error('No member');
    const { db, clock } = context;
    const unlinking = { db, clock, queue, householdId, member, recentSignIn: true };
    expect(await unlinkAccount(unlinking, { member: memberId })).toEqual({ ok: true });
    const { device } = await ask(robin.session);
    const input = { device, account: mia, consent };
    expect(await approveDevice(context, robin.session, input, phone)).toEqual({ ok: true });
    const accountsNow = (await childrenOf(robin.id)).map(({ id }) => id);
    expect(accountsNow).toHaveLength(2);
    const consents = await inHousehold(db, householdId, (tx) =>
      tx.select({ account: parentalConsents.childAccountId }).from(parentalConsents),
    );
    const newer = accountsNow.find((id) => id !== child);
    expect(consents.map(({ account }) => account).sort()).toEqual([child, child, newer].sort());
  });

  it('needs someone chosen, and the consent', async () => {
    const { robin, mia } = await family();
    const { device, secret } = await ask(robin.session);
    for (const account of [undefined, null, '', 'mia', 'child:mia', 'profile:x:y', 'own:x']) {
      const input = { device, account, consent };
      expect(await approveDevice(context, robin.session, input, phone)).toEqual({
        ...{ ok: false, error: 'account' },
      });
    }
    expect(await approveDevice(context, robin.session, { device, account: mia }, phone)).toEqual({
      ok: false,
      error: 'consent',
    });
    expect(await childrenOf(robin.id)).toEqual([]);
    expect(await collectSession(context, secret, tablet)).toMatchObject({ error: 'waiting' });
  });

  it('makes no account when the device no longer waits', async () => {
    const { robin, mia } = await family();
    const { device } = await ask(robin.session);
    await context.db.delete(deviceRequests).where(eq(deviceRequests.id, device));
    const input = { device, account: mia, consent };
    expect(await approveDevice(context, robin.session, input, phone)).toEqual({
      ...{ ok: false, error: 'not-found' },
    });
    expect(await childrenOf(robin.id)).toEqual([]);
    expect((await childrenToSignIn(context, robin.id)).profiles).toHaveLength(1);
  });

  it('takes the profile’s other guardians along, and is made once by two at the same time', async () => {
    const { robin, mia, join } = await family();
    const alex = await adult();
    await join(alex.id, { role: 'head', guards: true });
    // What was asked about the profile is over once there is an account (ADR-0029).
    const [, householdId = '', memberId = ''] = mia.split(':');
    await context.db.insert(guardianRequests).values({
      ...{ householdId, memberId, askedBy: robin.id, kind: 'profile.delete' },
      expiresAt: new Date('2027-01-01T00:00:00Z'),
    });
    const [one, two] = [await ask(robin.session), await ask(alex.session)];
    const results = await Promise.all([
      approveDevice(context, robin.session, { device: one.device, account: mia, consent }, phone),
      approveDevice(context, alex.session, { device: two.device, account: mia, consent }, phone),
    ]);
    expect(results.map(({ ok }) => ok).sort()).toEqual([false, true]);
    expect(results).toContainEqual(notAllowed);
    const [children] = [await childrenOf(robin.id)];
    expect(children).toHaveLength(1);
    expect(await childrenOf(alex.id)).toEqual(children);
    const about = eq(guardianRequests.memberId, memberId);
    expect(await context.db.$count(guardianRequests, about)).toBe(0);
  });
});

describe('the consent age (ADR-0010 §9)', () => {
  it('makes no account for a child who has it, and says who that is', async () => {
    const { robin, mia, memberId } = await family({ years: 13 });
    expect(await childrenToSignIn(context, robin.id)).toMatchObject({
      ...{ accounts: [], profiles: [], ofAge: [{ member: memberId, name: 'Mia' }] },
    });
    const { device } = await ask(robin.session);
    const input = { device, account: mia, consent };
    expect(await approveDevice(context, robin.session, input, phone)).toEqual(notAllowed);
    expect(await childrenOf(robin.id)).toEqual([]);
  });

  it('is that of the household’s country now, and leaves an account that exists alone', async () => {
    const { robin, householdId, mia } = await family({ years: 13 });
    const moveTo = (country: string) =>
      inHousehold(context.db, householdId, (tx) => tx.update(households).set({ country }));
    await moveTo('NL');
    expect(await childrenToSignIn(context, robin.id)).toMatchObject({
      ...{ profiles: [{ name: 'Mia' }], ofAge: [] },
    });
    const { device } = await ask(robin.session);
    const input = { device, account: mia, consent };
    expect(await approveDevice(context, robin.session, input, phone)).toEqual({ ok: true });
    await moveTo('BE');
    expect(await childrenToSignIn(context, robin.id)).toMatchObject({
      ...{ accounts: [{ name: 'Mia' }], profiles: [], ofAge: [] },
    });
  });
});

describe('who may sign in a child’s device (TEST-4, ADR-0010 §4, §9)', () => {
  /** Whether `session` may, for Mia's profile and for `child`'s account. */
  const refused = async (session: Session, account: string) => {
    const { device, secret } = await ask(session);
    const result = await approveDevice(context, session, { device, account, consent }, phone);
    expect(result).toEqual(notAllowed);
    expect(await collectSession(context, secret, tablet)).toMatchObject({ error: 'waiting' });
  };

  it('for a profile, only a guardian who is a head there, with two factors', async () => {
    const { robin, mia, join } = await family();
    const [head, guardian, single] = [
      await adult(),
      await adult(),
      await adult({ twoFactor: false }),
    ];
    await join(head.id, { role: 'head', guards: false });
    await join(guardian.id, { role: 'adult', guards: true });
    await join(single.id, { role: 'head', guards: true });
    const elsewhere = (await family()).robin;
    for (const { id, session } of [head, guardian, single, elsewhere]) {
      await refused(session, mia);
      const { profiles } = await childrenToSignIn(context, id);
      expect(profiles.map(({ member }) => member)).not.toContain(mia.split(':')[2]);
    }
    await refused(robin.session, `profile:${crypto.randomUUID()}:${crypto.randomUUID()}`);
    expect(await childrenToSignIn(context, robin.id)).toMatchObject({
      accounts: [],
      profiles: [{ name: 'Mia', householdName: 'Ash Lane' }],
    });
  });

  it('for an account, only its guardians, wherever they are', async () => {
    const { robin, child, join, mia } = await withTablet();
    const stranger = await adult();
    const head = await adult();
    await join(head.id, { role: 'head', guards: false });
    for (const { session } of [stranger, head]) await refused(session, `child:${child}`);
    // Another adult's account is no child of anyone's.
    await refused(robin.session, `child:${stranger.id}`);
    // There is an account now, so the profile makes no other.
    await refused(robin.session, mia);
    expect(await childrenToSignIn(context, robin.id)).toEqual({
      accounts: [{ id: child, name: 'Mia', households: ['Ash Lane'] }],
      profiles: [],
      ofAge: [],
    });
    const { device, secret } = await ask(robin.session);
    const input = { device, account: `child:${child}` };
    expect(await approveDevice(context, robin.session, input, phone)).toEqual({ ok: true });
    expect((await collect(secret)).session.accountId).toBe(child);
  });

  it('never the child, for their own account', async () => {
    const { secret, child } = await withTablet();
    const { session } = await collect(secret);
    await refused(session, 'own');
    await refused(session, `child:${child}`);
  });

  it('never the approver’s own account, for a device that asked for a parent (§4)', async () => {
    // Someone who guards no child, and a guardian.
    for (const { session } of [await adult(), (await family()).robin]) {
      await refused(session, 'own');
      const { id } = session;
      const given = eq(deviceRequests.approvedBySession, id);
      expect(await context.db.$count(deviceRequests, given)).toBe(0);
      expect(
        await context.db.$count(accountEmails, eq(accountEmails.accountId, session.accountId)),
      ).toBe(0);
    }
  });

  it('only someone who signed in less than 10 minutes ago (§6)', async () => {
    const { robin, child } = await withTablet();
    const { mia, householdId, join } = await family();
    await join(robin.id, { role: 'head', guards: true });
    const createdAt = new Date(context.clock.now().subtract({ minutes: 10 }).epochMilliseconds);
    await context.db.update(sessions).set({ createdAt }).where(eq(sessions.id, robin.session.id));
    for (const account of [`child:${child}`, mia]) {
      const { device, secret } = await ask(robin.session);
      const input = { device, account, consent };
      expect(await approveDevice(context, robin.session, input, phone)).toEqual({
        ...{ ok: false, error: 'confirm' },
      });
      expect(await collectSession(context, secret, tablet)).toMatchObject({ error: 'waiting' });
    }
    const [profile] = await inHousehold(context.db, householdId, (tx) =>
      tx.select().from(members).where(eq(members.role, 'child')),
    );
    expect(profile?.accountId).toBeNull();
  });

  it('no longer someone whose guardianship ended before the device signed in', async () => {
    const { robin, secret } = await withTablet();
    await context.db.delete(accountGuardians).where(eq(accountGuardians.guardianId, robin.id));
    expect(await collectSession(context, secret, tablet)).toEqual({ ok: false, error: 'expired' });
  });

  it('no longer someone who has no two factors by the time the device signs in', async () => {
    const { robin, secret } = await withTablet();
    await context.db.delete(passkeys).where(eq(passkeys.userId, robin.id));
    expect(await collectSession(context, secret, tablet)).toEqual({ ok: false, error: 'expired' });
  });

  it('lapses when the guardian signs out all other devices, or this one', async () => {
    const first = await withTablet();
    await signOutOtherDevices(context, first.robin.session);
    expect(await collectSession(context, first.secret, tablet)).toMatchObject({ ok: false });
    const second = await withTablet();
    await context.db.delete(sessions).where(eq(sessions.id, second.robin.session.id));
    expect(await collectSession(context, second.secret, tablet)).toMatchObject({ ok: false });
  });
});

describe('a child’s device once it is signed in', () => {
  const days = (date: Date | undefined) =>
    Math.round(((date?.getTime() ?? 0) - Date.now()) / 86_400_000);
  const expiry = async (id: string) => {
    const [row] = await context.db
      .select({ at: sessions.expiresAt })
      .from(sessions)
      .where(eq(sessions.id, id));
    return days(row?.at);
  };

  it('stays signed in for 90 days, extended while used, and an adult’s for 30 (§6)', async () => {
    const { secret, robin } = await withTablet();
    const { session, headers, cookies } = await collect(secret);
    expect(await expiry(session.id)).toBe(90);
    expect(cookies.at(-1)?.options.maxAge).toBe(90 * 24 * 60 * 60);
    expect(await expiry(robin.session.id)).toBe(30);
    const left = (count: number) =>
      context.db
        .update(sessions)
        .set({ expiresAt: new Date(Date.now() + count * 86_400_000) })
        .where(eq(sessions.id, session.id));
    for (const count of [40, 5]) {
      await left(count);
      expect((await currentSession(context.auth, headers)).session).toEqual(session);
      expect(await expiry(session.id)).toBe(90);
    }
    await left(-1);
    expect((await currentSession(context.auth, headers)).session).toBeNull();
  });

  it('is approved again after a year, however much it is used (ADR-0037 §2)', async () => {
    const { session, headers } = await collect((await withTablet()).secret);
    const used = async (age: number) => {
      const createdAt = new Date(Date.now() - age * 86_400_000);
      const expiresAt = new Date(Date.now() + 86_400_000);
      const row = eq(sessions.id, session.id);
      await context.db.update(sessions).set({ createdAt, expiresAt }).where(row);
      const { cookies } = await currentSession(context.auth, headers);
      return [await expiry(session.id), Math.round((cookies[0]?.options.maxAge ?? 0) / 86_400)];
    };
    expect(await used(270)).toEqual([90, 90]);
    expect(await used(300)).toEqual([65, 65]);
  });

  it('can add a passkey for 10 minutes, as the guardian just approved it (§7)', async () => {
    const { secret, robin } = await withTablet();
    const { session, headers } = await collect(secret);
    const factor = { headers, client: tablet };
    const age = (minutes: number) =>
      context.db
        .update(sessions)
        .set({ createdAt: new Date(context.clock.now().subtract({ minutes }).epochMilliseconds) })
        .where(eq(sessions.id, session.id));
    await age(9);
    expect(await confirmAddingPasskey(context, session, factor)).toMatchObject({ ok: true });
    await age(10);
    const needsFactor = { ok: false, error: 'factor' };
    expect(await confirmAddingPasskey(context, session, factor)).toEqual(needsFactor);
    // Nor by a session that nobody approved.
    await age(1);
    await context.db.update(sessions).set({ approved: false }).where(eq(sessions.id, session.id));
    expect(await confirmAddingPasskey(context, session, factor)).toEqual(needsFactor);
    // An adult gives a factor, also on a device they approved just now (ADR-0028 §3).
    const { session: approved } = await testSessionOf(context.auth, robin.id);
    expect(await confirmAddingPasskey(context, approved, factor)).toEqual(needsFactor);
    const wrong = testPasswordFactor('not the password');
    expect(await confirmAddingPasskey(context, approved, wrong)).toMatchObject({ ok: false });
  });
});

describe('a device other children use already (ADR-0010 §7, clarification)', () => {
  /** Another child's managed account, with `guardians`. */
  const another = (...guardians: string[]) => managedTestAccount(context.db, { guardians });

  it('takes a child whose guardian looks after all of them', async () => {
    const { robin, secret, child } = await withTablet();
    const others = [await another(robin.id), await another(robin.id), child];
    const result = await collectSession(context, secret, tablet, { others });
    expect(result).toMatchObject({ ok: true });
  });

  it('takes none whose guardian doesn’t look after one of them, and uses the approval up', async () => {
    const { robin, secret } = await withTablet();
    const others = [await another(robin.id), await another((await adult()).id)];
    const refused = await collectSession(context, secret, tablet, { others });
    expect(refused).toEqual({ ok: false, error: 'others' });
    expect(await collectSession(context, secret, tablet)).toEqual({ ok: false, error: 'expired' });
  });

  it('asks nothing of an adult who signs in to their own account', async () => {
    const robin = await adult();
    const asked = await askToSignIn(context, undefined, tablet);
    if (!asked.ok) throw new Error('Not asked');
    const secret = asked.cookie.value;
    const code = (await askedToSignIn(context, secret))?.code;
    const found = await findAskingDevice(context, robin.session, code);
    if (!found.ok) throw new Error('Not found');
    const input = { device: found.device.id, account: 'own' };
    expect(await approveDevice(context, robin.session, input, phone)).toEqual({ ok: true });
    const others = [await another()];
    expect(await collectSession(context, secret, tablet, { others })).toMatchObject({ ok: true });
  });

  /** The session of another child on the tablet, with `guardians`. */
  const there = async (...guardians: string[]) =>
    (await testSessionOf(context.auth, await another(...guardians))).session.id;

  it('says so to a guardian of all of them, who can put one more on it', async () => {
    const { robin, mia } = await family();
    expect((await ask(robin.session)).shared).toBe('no');
    const { device, secret, shared } = await ask(robin.session, [
      await there(robin.id),
      await there(robin.id),
    ]);
    expect(shared).toBe('guards-all');
    const input = { device, account: mia, consent };
    expect(await approveDevice(context, robin.session, input, phone)).toEqual({ ok: true });
    expect(await collectSession(context, secret, tablet)).toMatchObject({ ok: true });
  });

  it('is approved for no other child by someone who isn’t, until those children are signed out', async () => {
    const { robin, mia } = await family();
    const elsewhere = await there((await adult()).id);
    const { device, secret, shared } = await ask(robin.session, [await there(robin.id), elsewhere]);
    expect(shared).toBe('not-allowed');
    const input = { device, account: mia, consent };
    const refused = await approveDevice(context, robin.session, input, phone);
    expect(refused).toEqual({ ok: false, error: 'others' });
    // Nothing was approved, and no account made.
    expect(await collectSession(context, secret, tablet)).toEqual({ ok: false, error: 'waiting' });
    expect(await childrenOf(robin.id)).toHaveLength(1);
    await context.db.delete(sessions).where(eq(sessions.id, elsewhere));
    expect(await approveDevice(context, robin.session, input, phone)).toEqual({ ok: true });
  });

  it('is approved for no other child while someone who turned 18 is on it (§7, clarifications)', async () => {
    const { robin } = await family();
    expect((await ask(robin.session, [await there()])).shared).toBe('not-allowed');
  });
});
