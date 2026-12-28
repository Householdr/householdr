import {
  accountExport,
  answerGuardians,
  acceptGuardianInvitation,
  askGuardians,
  correctBirthDate,
  createHousehold,
  accountOf,
  deleteExpiredGuardianInvitations,
  guardianRequestsFor,
  guardiansFor,
  guardianInvitationWorks,
  inviteGuardian,
  openGuardianInvitation,
  revokeGuardianInvitation,
  stepDownAsGuardian,
} from '@householdr/application';
import { lockWaits, managedTestAccount } from '@householdr/application/testing';
import {
  accountEmails,
  accountGuardians,
  accounts,
  guardianInvitations,
  guardianRequests,
  inHousehold,
  members,
  parentalConsents,
  profileGuardians,
  sessions,
  suspensions,
} from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerRequest } from './guardian-requests';
import {
  createTestAccount,
  passkeyInsteadOfPassword,
  testSessionOf,
  testSignInContext,
} from './testing';

// Inviting, becoming and stepping down as a co-guardian of a child's managed account (ADR-0010 §9,
// ADR-0018 §6), on a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

let next = 0;

/** An adult, with two factors unless said otherwise. */
const adult = async (name = 'Robin', { twoFactor = true } = {}) => {
  const { auth, db } = test.context;
  const email = `co-guardian-${String(++next)}@example.org`;
  const id = await createTestAccount(auth, { email, password: 'correct horse' });
  await db.update(accounts).set({ name }).where(eq(accounts.id, id));
  if (twoFactor) {
    await passkeyInsteadOfPassword(test.context, id);
  }
  return id;
};

const birthDate = '2013-03-02';
const consentText = { text: 'I agree to it.', language: 'en' };

/**
 * Mia, whose account Robin guards, with a profile in Robin's household Oak Road, that Robin guards and
 * consented for too.
 */
const family = async () => {
  const { db, clock } = test.context;
  const robin = await adult('Robin');
  const child = await managedTestAccount(db, { guardians: [robin] });
  const created = await createHousehold(
    { db, actor: { account: robin, twoFactor: true }, account: await accountOf(db, robin) },
    {
      ...{ name: 'Oak Road', headName: 'Robin', country: 'BE', timeZone: 'Europe/Brussels' },
      ...{ language: 'en', weekStartDay: 1, adult: true },
    },
  );
  if (!created.ok) throw new Error('No household');
  const { householdId } = created;
  const mia = await inHousehold(db, householdId, async (tx) => {
    const [row] = await tx
      .insert(members)
      .values({
        ...{ householdId, name: 'Mia', role: 'child', birthDate: '2014-03-02' },
        ...{ accountId: child, hadAccount: true },
      })
      .returning({ id: members.id });
    if (!row) throw new Error('No Mia');
    await tx.insert(profileGuardians).values({ householdId, memberId: row.id, accountId: robin });
    await tx.insert(parentalConsents).values({
      ...{ householdId, memberId: row.id, childAccountId: child, givenBy: robin },
      ...{ givenAt: new Date(clock.now().epochMilliseconds), ...consentText },
    });
    return row.id;
  });
  return { robin, child, householdId, mia };
};

const invited = (account: string, child: string, recentSignIn = true) =>
  inviteGuardian({ ...test.context, account, recentSignIn }, { child });
const linkOf = async (account: string, child: string) => {
  const result = await invited(account, child);
  if (!result.ok) throw new Error(result.error);
  return result.token;
};
const accept = (account: string, token: unknown, consent: unknown = true, recentSignIn = true) =>
  acceptGuardianInvitation(
    { ...test.context, account, recentSignIn, consentText },
    { token, consent },
  );
const stepDown = (account: string, child: string, recentSignIn = true) =>
  stepDownAsGuardian({ ...test.context, account, recentSignIn }, { child });

const guards = async (child: string) =>
  (
    await test.context.db
      .select({ id: accountGuardians.guardianId })
      .from(accountGuardians)
      .where(eq(accountGuardians.childId, child))
  )
    .map(({ id }) => id)
    .toSorted();
const guardsOfProfile = ({ householdId, mia }: { householdId: string; mia: string }) =>
  inHousehold(test.context.db, householdId, async (tx) =>
    (
      await tx
        .select({ id: profileGuardians.accountId })
        .from(profileGuardians)
        .where(eq(profileGuardians.memberId, mia))
    )
      .map(({ id }) => id)
      .toSorted(),
  );
const mailed = async (account: string) =>
  (
    await test.context.db
      .select({ kind: accountEmails.kind })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, account))
  ).map(({ kind }) => kind);
const set = (account: string, values: Partial<typeof accounts.$inferInsert>) =>
  test.context.db.update(accounts).set(values).where(eq(accounts.id, account));
const waiting = () => ({
  waitsUntil: new Date(test.context.clock.now().add({ hours: 24 }).epochMilliseconds),
  recoveredAt: new Date(test.context.clock.now().subtract({ hours: 24 }).epochMilliseconds),
});
const suspend = (accountId: string) =>
  test.context.db.insert(suspensions).values({
    ...{ accountId, reason: 'lost-access', caseNumber: 'S-1' },
    suspendedAt: new Date(test.context.clock.now().epochMilliseconds),
  });
const refused = (error: string) => ({ ok: false, error });

describe('a co-guardian (ADR-0010 §9)', () => {
  it('guards the account and every linked profile, with their own consent', async () => {
    const { db, clock } = test.context;
    const home = await family();
    const { robin, child, householdId, mia } = home;
    const alex = await adult('Alex');
    const token = await linkOf(robin, child);
    expect(await openGuardianInvitation(test.context, alex, token)).toEqual({
      ...{ child: 'Mia', problem: null },
    });
    // Unused, and warned of it (ADR-0033): Alex has to be warned first.
    await set(child, { warningQueuedOn: '2026-10-01', deletionDay: '2026-11-01' });
    expect(await accept(alex, token)).toEqual({ ok: true });
    expect(await guards(child)).toEqual([robin, alex].toSorted());
    expect(await guardsOfProfile(home)).toEqual([robin, alex].toSorted());
    expect(await guardiansFor(test.context, alex, child)).toEqual({
      guardians: [
        { name: 'Alex', me: true },
        { name: 'Robin', me: false },
      ],
      invitedUntil: null,
    });
    const [warned] = await db
      .select({ queued: accounts.warningQueuedOn, day: accounts.deletionDay })
      .from(accounts)
      .where(eq(accounts.id, child));
    expect(warned).toEqual({ queued: null, day: null });
    const consents = await inHousehold(db, householdId, (tx) =>
      tx.select().from(parentalConsents).where(eq(parentalConsents.givenBy, alex)),
    );
    expect(consents).toMatchObject([
      {
        ...{ memberId: mia, childAccountId: child, ...consentText },
        givenAt: new Date(clock.now().epochMilliseconds),
      },
    ]);
    for (const account of [robin, alex]) expect(await mailed(account)).toEqual(['guardian-joined']);
    // Used up.
    expect(await accept(await adult(), token)).toEqual(refused('expired'));
    expect(await openGuardianInvitation(test.context, alex, token)).toBeNull();
  });

  it('guards a profile the child left behind too, but not one unlinked from the account', async () => {
    const { db, clock } = test.context;
    const home = await family();
    const { robin, child, householdId, mia } = home;
    const profile = (values: Partial<typeof members.$inferInsert>) =>
      inHousehold(db, householdId, (tx) =>
        tx.update(members).set(values).where(eq(members.id, mia)),
      );
    const [alex, sam] = [await adult('Alex'), await adult('Sam')];
    // Removed from the household: the profile keeps which account it had.
    const leftAt = new Date(clock.now().epochMilliseconds);
    await profile({ accountId: null, formerAccountId: child, leftAt });
    expect(await accept(alex, await linkOf(robin, child))).toEqual({ ok: true });
    expect(await guardsOfProfile(home)).toEqual([robin, alex].toSorted());
    expect(await stepDown(robin, child)).toEqual({ ok: true });
    expect(await guardsOfProfile(home)).toEqual([alex]);
    // Unlinked, and linked to another account since: neither reaches it.
    const other = await managedTestAccount(db, { guardians: [alex] });
    await profile({ accountId: other, formerAccountId: null, leftAt: null });
    expect(await accept(sam, await linkOf(alex, child))).toEqual({ ok: true });
    expect(await guardsOfProfile(home)).toEqual([alex]);
    expect(await stepDown(alex, child)).toEqual({ ok: true });
    expect(await guardsOfProfile(home)).toEqual([alex]);
  });

  it('doesn’t guard the profile of an adult, whom nobody guards (ADR-0010 §7)', async () => {
    const { db } = test.context;
    const { robin, child, householdId, mia } = await family();
    // Removed from Oak Road, where they turned 18; their account is still a child's.
    await inHousehold(db, householdId, async (tx) => {
      await tx.delete(profileGuardians).where(eq(profileGuardians.memberId, mia));
      await tx
        .update(members)
        .set({
          ...{ accountId: null, formerAccountId: child, role: 'adult', birthDate: null },
          leftAt: new Date(test.context.clock.now().epochMilliseconds),
        })
        .where(eq(members.id, mia));
    });
    const alex = await adult('Alex');
    expect(await accept(alex, await linkOf(robin, child))).toEqual({ ok: true });
    expect(await guards(child)).toEqual([robin, alex].toSorted());
    expect(await guardsOfProfile({ householdId, mia })).toEqual([]);
  });

  it('learns nothing of a household they aren’t in (ADR-0018 §6)', async () => {
    const { robin, child } = await family();
    const alex = await adult('Alex');
    expect(await accept(alex, await linkOf(robin, child))).toEqual({ ok: true });
    const file = await accountExport({ ...test.context, templateName: String }, alex);
    expect(file).toMatchObject({ guardianOf: [{ name: 'Mia' }] });
    expect(file?.households).toMatchObject([
      { name: null, memberships: [], guardianOf: [{ member: true }] },
    ]);
    expect(file?.households[0]?.consentsGiven).toMatchObject([
      { child: { member: true }, text: consentText.text },
    ]);
    expect(JSON.stringify(file)).not.toContain('Oak Road');
    // And the household names nobody who was never in it, nor calls them a former member.
    const theirs = await accountExport({ ...test.context, templateName: String }, child);
    const givers = theirs?.households[0]?.consentsForMe.map(({ givenBy }) => givenBy);
    expect(givers).toHaveLength(2);
    expect(givers).toEqual(expect.arrayContaining([{ name: 'Robin' }, { otherGuardian: true }]));
  });

  it('is invited by a guardian who may act for the child, after a recent sign-in (TEST-4)', async () => {
    const { robin, child } = await family();
    const stranger = await adult();
    const pending = await adult('Kim', { twoFactor: false });
    await test.context.db.insert(accountGuardians).values({ childId: child, guardianId: pending });
    for (const account of [stranger, pending, child]) {
      expect(await invited(account, child)).toEqual(refused('not-allowed'));
      expect(await guardiansFor(test.context, account, child)).toBeNull();
      expect(await revokeGuardianInvitation(test.context, account, { child })).toBe(false);
    }
    expect(await invited(robin, robin)).toEqual(refused('not-allowed'));
    expect(await invited(robin, 'mia')).toEqual(refused('not-allowed'));
    expect(await invited(robin, child, false)).toEqual(refused('not-recent'));
    await set(robin, waiting());
    expect(await invited(robin, child)).toEqual(refused('not-allowed'));
    await set(robin, { waitsUntil: null, recoveredAt: null });
    await suspend(child);
    expect(await invited(robin, child)).toEqual(refused('suspended'));
  });

  it('is an adult with two factors, who signed in recently and consents', async () => {
    const { robin, child } = await family();
    const token = await linkOf(robin, child);
    const alex = await adult('Alex');
    const problem = async (account: string) =>
      (await openGuardianInvitation(test.context, account, token))?.problem;
    expect(await accept(alex, token, false)).toEqual(refused('consent'));
    expect(await accept(alex, token, 'on')).toEqual(refused('consent'));
    expect(await accept(alex, token, true, false)).toEqual(refused('not-recent'));
    const pending = await adult('Kim', { twoFactor: false });
    const otherChild = await managedTestAccount(test.context.db, { guardians: [robin] });
    const ownChild = await adult('Noor');
    await set(ownChild, { birthDate: '2010-03-02' });
    const recovered = await adult('Lou');
    await set(recovered, waiting());
    for (const [account, error] of [
      ...[[pending, 'two-factors'] as const, [otherChild, 'for-an-adult'] as const],
      ...[[ownChild, 'for-an-adult'] as const, [child, 'for-an-adult'] as const],
      ...[[recovered, 'recovery-wait'] as const, [robin, 'already'] as const],
    ]) {
      expect([error, await problem(account)]).toEqual([error, error]);
      expect(await accept(account, token)).toEqual(refused(error));
    }
    expect(await guards(child)).toEqual([robin]);
    // Nothing of it used the link up.
    expect(await accept(alex, token)).toEqual({ ok: true });
  });

  it('needs a link that still works', async () => {
    const { clock, db } = test.context;
    const { robin, child } = await family();
    const alex = await adult('Alex');
    const gone = async (token: unknown) => {
      expect(await accept(alex, token)).toEqual(refused('expired'));
      expect(await guardianInvitationWorks(test.context, token)).toBe(false);
    };
    await gone(undefined);
    await gone('x'.repeat(43));
    const first = await linkOf(robin, child);
    const second = await linkOf(robin, child);
    await gone(first);
    expect(await guardianInvitationWorks(test.context, second)).toBe(true);
    expect((await guardiansFor(test.context, robin, child))?.invitedUntil).toEqual(
      clock.now().add({ hours: 168 }),
    );
    expect(await revokeGuardianInvitation(test.context, robin, { child })).toBe(true);
    await gone(second);
    // While whoever made it couldn't make it themself.
    const third = await linkOf(robin, child);
    await set(robin, waiting());
    await gone(third);
    await set(robin, { waitsUntil: null, recoveredAt: null });
    expect(await guardianInvitationWorks(test.context, third)).toBe(true);
    await suspend(robin);
    await gone(third);
    await db.delete(suspensions).where(eq(suspensions.accountId, robin));
    expect(await guardianInvitationWorks(test.context, third)).toBe(true);
    // Once the child runs the account themself, or it is suspended.
    await set(child, { managed: false });
    await gone(third);
    await set(child, { managed: true });
    await suspend(child);
    await gone(third);
    // After 7 days, when the job deletes it.
    await db.delete(suspensions).where(eq(suspensions.accountId, child));
    await db
      .update(guardianInvitations)
      .set({ expiresAt: new Date(clock.now().epochMilliseconds) })
      .where(eq(guardianInvitations.childId, child));
    await gone(third);
    expect(await deleteExpiredGuardianInvitations(test.context)).toBe(1);
  });

  it('makes at most 20 links a day (SEC-9)', async () => {
    const { robin, child } = await family();
    for (let link = 0; link < 20; link += 1) await linkOf(robin, child);
    expect(await invited(robin, child)).toEqual(refused('later'));
  });

  it('has a link they made in their export, and never its token (ADR-0012 §6)', async () => {
    const { robin, child } = await family();
    const token = await linkOf(robin, child);
    const file = await accountExport({ ...test.context, templateName: String }, robin);
    expect(file).toMatchObject({ guardianInvitations: [{ child: 'Mia' }] });
    expect(JSON.stringify(file)).not.toContain(token);
  });
});

describe('stepping down as a guardian (ADR-0010 §9, ADR-0018 §6)', () => {
  it('ends it for the account and every profile, and keeps the consent', async () => {
    const { db } = test.context;
    const home = await family();
    const { robin, child, householdId } = home;
    const alex = await adult('Alex');
    await accept(alex, await linkOf(robin, child));
    const token = await linkOf(robin, child);
    expect(await stepDown(robin, child)).toEqual({ ok: true });
    expect(await guards(child)).toEqual([alex]);
    expect(await guardsOfProfile(home)).toEqual([alex]);
    const consents = await inHousehold(db, householdId, (tx) =>
      tx.$count(parentalConsents, eq(parentalConsents.givenBy, robin)),
    );
    expect(consents).toBe(1);
    // The link they made went too.
    expect(await guardianInvitationWorks(test.context, token)).toBe(false);
    for (const account of [robin, alex]) {
      expect(await mailed(account)).toEqual(['guardian-joined', 'guardian-left']);
    }
    expect(await stepDown(robin, child)).toEqual(refused('not-allowed'));
  });

  it('is refused to the last guardian, and to whoever isn’t one (TEST-4)', async () => {
    const { robin, child } = await family();
    expect(await stepDown(robin, child)).toEqual(refused('last'));
    expect(await stepDown(await adult(), child)).toEqual(refused('not-allowed'));
    expect(await stepDown(child, child)).toEqual(refused('not-allowed'));
    await accept(await adult('Alex'), await linkOf(robin, child));
    expect(await stepDown(robin, child, false)).toEqual(refused('not-recent'));
    await set(robin, waiting());
    expect(await stepDown(robin, child)).toEqual(refused('recovery-wait'));
    expect(await guards(child)).toHaveLength(2);
  });

  it('takes along what they asked and answered, and carries nothing out', async () => {
    const { db } = test.context;
    const { robin, child } = await family();
    const [alex, sam] = [await adult('Alex'), await adult('Sam')];
    for (const account of [alex, sam]) await accept(account, await linkOf(robin, child));
    const asks = (account: string) =>
      askGuardians(
        { ...test.context, account, recentSignIn: true },
        { kind: 'account.delete', child },
      );
    expect(await asks(alex)).toEqual({ ok: true });
    expect(await stepDown(alex, child)).toEqual({ ok: true });
    expect(await db.$count(guardianRequests, eq(guardianRequests.childId, child))).toBe(0);
    // Sam has the only answer to come, and steps down: Robin decides alone from then on.
    expect(await asks(robin)).toEqual({ ok: true });
    expect(await stepDown(sam, child)).toEqual({ ok: true });
    expect(await guardianRequestsFor(test.context, robin)).toEqual({ requests: [], held: false });
    expect(await db.$count(accounts, eq(accounts.id, child))).toBe(1);
  });

  it('ends what is asked about the profile too, but for what a head still needs an answer to', async () => {
    const { db, clock } = test.context;
    const { robin, child, householdId, mia } = await family();
    const [alex, head] = [await adult('Alex'), await adult('Kim')];
    const ask = (askedBy: string) =>
      db.insert(guardianRequests).values({
        ...{ householdId, memberId: mia, askedBy, kind: 'profile.delete' },
        expiresAt: new Date(clock.now().add({ hours: 24 }).epochMilliseconds),
      });
    const open = () => db.$count(guardianRequests, eq(guardianRequests.memberId, mia));
    await ask(head);
    expect(await accept(alex, await linkOf(robin, child))).toEqual({ ok: true });
    expect(await open()).toBe(0);
    // Asked by a head who guards nobody: Alex has to answer it still.
    await ask(head);
    expect(await stepDown(robin, child)).toEqual({ ok: true });
    expect(await open()).toBe(1);
    // Asked by the one who is the only guardian afterwards.
    await db.delete(guardianRequests).where(eq(guardianRequests.memberId, mia));
    expect(await accept(robin, await linkOf(alex, child))).toEqual({ ok: true });
    await ask(alex);
    expect(await stepDown(robin, child)).toEqual({ ok: true });
    expect(await open()).toBe(0);
  });
});

describe('at the same moment (TEST-10)', () => {
  /** Holds Mia's account until all `changes` wait for it, in that order; returns what came of them. */
  const queued = async (child: string, changes: (() => Promise<unknown>)[]) => {
    const { db } = test.context;
    const results: Promise<unknown>[] = [];
    await db.transaction(async (tx) => {
      await tx.select().from(accounts).where(eq(accounts.id, child)).for('update');
      for (const [index, change] of changes.entries()) {
        results.push(change());
        await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(index + 1);
      }
    });
    return Promise.all(results);
  };

  it('one of two people gets the link', async () => {
    const { robin, child } = await family();
    const token = await linkOf(robin, child);
    const [alex, sam] = [await adult('Alex'), await adult('Sam')];
    const results = await Promise.all([accept(alex, token), accept(sam, token)]);
    expect(results).toContainEqual({ ok: true });
    expect(results).toContainEqual(refused('expired'));
    expect(await guards(child)).toHaveLength(2);
  });

  it('one of the last two guardians stays', async () => {
    const { robin, child } = await family();
    const alex = await adult('Alex');
    await accept(alex, await linkOf(robin, child));
    const results = await Promise.all([stepDown(robin, child), stepDown(alex, child)]);
    expect(results).toContainEqual({ ok: true });
    expect(results).toContainEqual(refused('last'));
    expect(await guards(child)).toHaveLength(1);
  });

  it('nobody steps down while the only other guardian’s account is being deleted', async () => {
    const { db } = test.context;
    const { robin, child } = await family();
    const alex = await adult('Alex');
    await accept(alex, await linkOf(robin, child));
    let stepping: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await tx.select().from(accounts).where(eq(accounts.id, alex)).for('update');
      stepping = stepDown(robin, child);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
      await tx.delete(parentalConsents).where(eq(parentalConsents.givenBy, alex));
      await tx.delete(accountGuardians).where(eq(accountGuardians.guardianId, alex));
    });
    expect(await stepping).toEqual(refused('last'));
    expect(await guards(child)).toEqual([robin]);
  });

  it('a new guardian has a say in what a sole one was about to do alone', async () => {
    const { robin, child } = await family();
    const token = await linkOf(robin, child);
    const alex = await adult('Alex');
    const results = await queued(child, [
      () => accept(alex, token),
      () =>
        correctBirthDate(
          { ...test.context, guardian: robin, recentSignIn: true },
          { child, birthDate },
        ),
    ]);
    expect(results).toEqual([{ ok: true }, refused('guarded')]);
  });

  it('a new guardian ends what the others were about to decide', async () => {
    const { db } = test.context;
    const { robin, child } = await family();
    const alex = await adult('Alex');
    await accept(alex, await linkOf(robin, child));
    const token = await linkOf(robin, child);
    const asking = { ...test.context, account: robin, recentSignIn: true };
    expect(await askGuardians(asking, { kind: 'account.delete', child })).toEqual({ ok: true });
    const [request] = await db
      .select({ id: guardianRequests.id })
      .from(guardianRequests)
      .where(eq(guardianRequests.childId, child));
    const sam = await adult('Sam');
    const session = (await testSessionOf(test.context.auth, alex)).session;
    await db.update(sessions).set({ approved: false }).where(eq(sessions.id, session.id));
    const results = await queued(child, [
      () => accept(sam, token),
      () => answerRequest(test.context, session, { request: request?.id, answer: 'yes' }),
    ]);
    expect(results).toEqual([{ ok: true }, refused('not-found')]);
    expect(await guards(child)).toHaveLength(3);
  });

  it('nothing is carried out twice, or by nobody, when someone steps down as they answer', async () => {
    const { db } = test.context;
    for (const first of ['step down', 'answer'] as const) {
      const { robin, child } = await family();
      const alex = await adult('Alex');
      await accept(alex, await linkOf(robin, child));
      const asking = { ...test.context, account: robin, recentSignIn: true };
      expect(await askGuardians(asking, { kind: 'account.birth-date', child, birthDate })).toEqual({
        ok: true,
      });
      const [request] = await db
        .select({ id: guardianRequests.id })
        .from(guardianRequests)
        .where(eq(guardianRequests.childId, child));
      const { session } = await testSessionOf(test.context.auth, alex);
      await db.update(sessions).set({ approved: false }).where(eq(sessions.id, session.id));
      const stepping = () => stepDown(alex, child);
      const answering = () =>
        answerRequest(test.context, session, { request: request?.id, answer: 'yes' });
      const results = await queued(
        child,
        first === 'answer' ? [answering, stepping] : [stepping, answering],
      );
      const [row] = await db
        .select({ birthDate: accounts.birthDate })
        .from(accounts)
        .where(eq(accounts.id, child));
      const done = { ok: true, done: 'account.birth-date' };
      if (first === 'answer') {
        expect([results, row?.birthDate]).toEqual([[done, { ok: true }], birthDate]);
      } else {
        // Robin decides alone from then on, and does it or not.
        const changed = [[{ ok: true }, refused('not-found')], '2014-03-02'];
        expect([results, row?.birthDate]).toEqual(changed);
      }
      expect(await guards(child)).toEqual([robin]);
    }
  });

  it('an answer of whoever steps down carries nothing out', async () => {
    const { db } = test.context;
    const { robin, child } = await family();
    const [alex, sam] = [await adult('Alex'), await adult('Sam')];
    for (const account of [alex, sam]) await accept(account, await linkOf(robin, child));
    const asking = { ...test.context, account: robin, recentSignIn: true };
    expect(await askGuardians(asking, { kind: 'account.delete', child })).toEqual({ ok: true });
    const [request] = await db
      .select({ id: guardianRequests.id })
      .from(guardianRequests)
      .where(eq(guardianRequests.childId, child));
    const answer = { request: request?.id, answer: 'yes' };
    await Promise.all([
      stepDown(alex, child),
      answerGuardians({ ...test.context, account: alex, recentSignIn: true }, answer),
    ]);
    // Sam still has to agree, whatever came first.
    expect((await guardianRequestsFor(test.context, sam)).requests).toMatchObject([
      { own: false, agreed: false },
    ]);
    expect(
      await db.$count(
        accountGuardians,
        and(eq(accountGuardians.childId, child), eq(accountGuardians.guardianId, alex)),
      ),
    ).toBe(0);
  });
});
