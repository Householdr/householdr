import {
  acceptGuardianInvitation,
  accountDeletionOf,
  accountExport,
  accountOf,
  accountsToLink,
  correctBirthDate,
  createHousehold,
  deleteAccount,
  inviteGuardian,
  linkManagedAccount,
  managedChildrenInHouseholds,
  changeHouseholdSettings,
  mayTakeOver,
  membership,
  openTakeOver,
  stepDownAsGuardian,
  unlinkAccount,
} from '@householdr/application';
import {
  lockWaits,
  makeGrownAdultsIn,
  managedTestAccount,
  recordingLogger,
  settableClock,
} from '@householdr/application/testing';
import {
  accountGuardians,
  accounts,
  activityLog,
  accountEmails,
  guardianRequests,
  households,
  inHousehold,
  invitations,
  members,
  parentalConsents,
  profileGuardians,
  suspensions,
  takeOvers,
  type Transaction,
} from '@householdr/db';
import { and, eq, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prepareAccountEmail } from './account-emails';
import { holdForDeletion } from './account-deletion';
import { requestTakeOver, takeOver } from './take-over';
import {
  createTestAccount,
  passkeyInsteadOfPassword,
  testSessionOf,
  testSignInContext,
} from './testing';

// A child's managed account in the households of both parents (ADR-0010 §9, ADR-0018 §6), on a real
// database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const born = '2014-03-02';
const consentText = { text: 'I agree to it.', language: 'en' };
const refused = (error: string, more: object = {}) => ({ ok: false, error, ...more });

let next = 0;

/** An adult with two factors. */
const adult = async (name: string) => {
  const { auth, db } = test.context;
  const email = `linking-${String(++next)}@example.org`;
  const id = await createTestAccount(auth, { email, password: 'correct horse' });
  await db.update(accounts).set({ name }).where(eq(accounts.id, id));
  await passkeyInsteadOfPassword(test.context, id);
  return id;
};

/** A household of `account`, with a child's profile it guards and consented for, linked to `child`. */
const home = async (
  account: string,
  {
    name = 'Oak Road',
    child = null,
    childName = 'Mia',
    birthDate = born,
    country = 'BE',
    timeZone = 'Europe/Brussels',
  }: {
    name?: string;
    child?: string | null;
    childName?: string;
    birthDate?: string;
    country?: string;
    timeZone?: string;
  } = {},
) => {
  const { db, clock } = test.context;
  const created = await createHousehold(
    { db, actor: { account, twoFactor: true }, account: await accountOf(db, account) },
    { name, headName: 'Head', country, timeZone, language: 'en', weekStartDay: 1, adult: true },
  );
  if (!created.ok) throw new Error('No household');
  const { householdId } = created;
  const inIt = <T>(work: (tx: Transaction) => Promise<T>) => inHousehold(db, householdId, work);
  const profile = await inIt(async (tx) => {
    const [row] = await tx
      .insert(members)
      .values({
        ...{ householdId, name: childName, role: 'child', birthDate },
        ...{ accountId: child, hadAccount: child !== null },
      })
      .returning({ id: members.id });
    if (!row) throw new Error('No child');
    await tx.insert(profileGuardians).values({ householdId, memberId: row.id, accountId: account });
    await tx.insert(parentalConsents).values({
      ...{ householdId, memberId: row.id, childAccountId: child, givenBy: account },
      ...{ givenAt: new Date(clock.now().epochMilliseconds), ...consentText },
    });
    return row.id;
  });
  const member = await membership({ db, clock }, account, householdId);
  if (!member) throw new Error('Not a member');
  return {
    ...{ householdId, inIt, profile, head: member.id },
    context: { ...test.context, householdId, member, recentSignIn: true },
    child: async () => {
      const [row] = await inIt((tx) => tx.select().from(members).where(eq(members.id, profile)));
      return row;
    },
    guardians: () =>
      inIt(async (tx) =>
        (
          await tx
            .select({ id: profileGuardians.accountId })
            .from(profileGuardians)
            .where(eq(profileGuardians.memberId, profile))
        )
          .map(({ id }) => id)
          .toSorted(),
      ),
  };
};
type Home = Awaited<ReturnType<typeof home>>;

const invited = async (from: string, child: string) => {
  const link = await inviteGuardian(
    { ...test.context, account: from, recentSignIn: true },
    { child },
  );
  if (!link.ok) throw new Error(link.error);
  return link.token;
};
const joins = (account: string, token: string) =>
  acceptGuardianInvitation(
    { ...test.context, account, recentSignIn: true, consentText },
    { token, consent: true },
  );
const accept = async (from: string, account: string, child: string) =>
  joins(account, await invited(from, child));

/**
 * Mia's account, that Robin and Alex guard, linked in Robin's Oak Road; and Alex's Elm Street in
 * France, where Mia has a profile of another name, not linked yet.
 */
const twoHomes = async (elmStreet: Parameters<typeof home>[1] = {}) => {
  const [robin, alex] = [await adult('Robin'), await adult('Alex')];
  const child = await managedTestAccount(test.context.db, { guardians: [robin], birthDate: born });
  const first = await home(robin, { child });
  expect(await accept(robin, alex, child)).toEqual({ ok: true });
  const second = await home(alex, {
    ...{ name: 'Elm Street', childName: 'Mia B.', country: 'FR', timeZone: 'Europe/Paris' },
    ...elmStreet,
  });
  return { robin, alex, child, first, second };
};
const link = ({ context, profile }: Home, child: string, more: object = {}) =>
  linkManagedAccount({ ...context, ...more }, { member: profile, child });

const guards = async (child: string) =>
  (
    await test.context.db
      .select({ id: accountGuardians.guardianId })
      .from(accountGuardians)
      .where(eq(accountGuardians.childId, child))
  )
    .map(({ id }) => id)
    .toSorted();

/** Adds another guardian to the profile, who is a member of the household as `name` if given. */
const alsoGuardedBy = (
  { householdId, inIt, profile }: Home,
  account: string,
  name?: string,
): Promise<void> =>
  inIt(async (tx) => {
    await tx
      .insert(profileGuardians)
      .values({ householdId, memberId: profile, accountId: account });
    if (name === undefined) return;
    await tx.insert(members).values({ householdId, name, role: 'adult', accountId: account });
  });

describe('linking a child’s account to their profile in another household (ADR-0010 §9)', () => {
  it('gives the profile the account and its guardians, and changes nothing else', async () => {
    const { db } = test.context;
    const { robin, alex, child, first, second } = await twoHomes();
    const mails = await db.$count(accountEmails);
    await second.inIt((tx) =>
      tx.insert(guardianRequests).values({
        ...{ householdId: second.householdId, memberId: second.profile, askedBy: alex },
        ...{ kind: 'profile.delete', expiresAt: new Date('2100-01-01') },
      }),
    );
    expect(await link(second, child)).toEqual({ ok: true });
    expect(await second.child()).toMatchObject({
      ...{ accountId: child, hadAccount: true, name: 'Mia B.', birthDate: born },
    });
    expect(await first.child()).toMatchObject({ accountId: child, name: 'Mia' });
    for (const one of [first, second]) {
      expect(await one.guardians()).toEqual([robin, alex].toSorted());
    }
    expect(await guards(child)).toEqual([robin, alex].toSorted());
    // The profile's own consent stays with it.
    const consents = await second.inIt((tx) => tx.select().from(parentalConsents));
    expect(consents).toMatchObject([{ memberId: second.profile, childAccountId: null }]);
    // What was asked of the profile alone is over, and nobody is told.
    const open = eq(guardianRequests.memberId, second.profile);
    expect(await db.$count(guardianRequests, open)).toBe(0);
    expect(await db.$count(accountEmails)).toBe(mails);
    expect(await second.inIt((tx) => tx.$count(activityLog))).toBe(0);
    // Each guardian sees the household they are in, and nothing of the other (ADR-0018 §6).
    for (const [account, name] of [
      [robin, 'Oak Road'],
      [alex, 'Elm Street'],
    ] as const) {
      expect(await managedChildrenInHouseholds(test.context, account)).toEqual([
        { id: child, name: 'Mia', households: [name] },
      ]);
    }
  });

  it('offers the accounts they guard that aren’t in the household, and hints at no other', async () => {
    const { alex, child, second } = await twoHomes();
    const sam = await managedTestAccount(test.context.db, { guardians: [alex] });
    const page = await accountsToLink(second.context, { member: second.profile });
    expect(page).toEqual({
      ...{ ok: true, household: 'Elm Street', name: 'Mia B.', confirm: false },
      children: expect.arrayContaining([
        { id: child, name: 'Mia', households: [] },
        { id: sam, name: 'Mia', households: [] },
      ]) as unknown,
    });
    expect(JSON.stringify(page)).not.toContain('Oak Road');
    expect(await link(second, child)).toEqual({ ok: true });
    // Another child of Elm Street isn't Mia, whose account is here now.
    const [noor] = await second.inIt((tx) =>
      tx
        .insert(members)
        .values({
          ...{ householdId: second.householdId, name: 'Noor', role: 'child', birthDate: born },
        })
        .returning({ id: members.id }),
    );
    expect(await accountsToLink(second.context, { member: noor?.id })).toMatchObject({
      children: [{ id: sam }],
    });
    const again = { member: noor?.id, child };
    expect(await linkManagedAccount(second.context, again)).toEqual(refused('member'));
  });

  it('is for a head who guards the account, after a recent sign-in (TEST-4)', async () => {
    const { db } = test.context;
    const { alex, child, first, second } = await twoHomes();
    const { context, profile } = second;
    const page = (more: object) => accountsToLink({ ...context, ...more }, { member: profile });
    for (const member of [
      { ...context.member, role: 'adult' as const },
      { ...context.member, twoFactor: false },
      // A head of another household.
      first.context.member,
    ]) {
      expect(await page({ member })).toEqual(refused('not-allowed'));
      expect(await link(second, child, { member })).toEqual(refused('not-allowed'));
    }
    expect(await link(second, child, { recentSignIn: false })).toEqual(refused('not-recent'));
    expect(await page({ recentSignIn: false })).toMatchObject({ confirm: true });
    const others = await managedTestAccount(db, { guardians: [await adult('Kim')] });
    expect(await link(second, others)).toEqual(refused('not-allowed'));
    // While that waits after a recovery (ADR-0030 §2).
    const day = (hours: number) =>
      new Date(test.context.clock.now().add({ hours }).epochMilliseconds);
    await db
      .update(accounts)
      .set({ recoveredAt: day(-24), waitsUntil: day(24) })
      .where(eq(accounts.id, alex));
    expect(await link(second, child)).toEqual(refused('not-allowed'));
    await db
      .update(accounts)
      .set({ recoveredAt: null, waitsUntil: null })
      .where(eq(accounts.id, alex));
    for (const input of [{}, { member: profile, child: 'mia' }, { member: first.profile, child }]) {
      expect(await linkManagedAccount(context, input)).toEqual(refused('not-found'));
    }
    expect(await link(first, child, first.context)).toEqual(refused('not-found'));
    expect((await second.child())?.accountId).toBeNull();
    expect(await link(second, child)).toEqual({ ok: true });
  });

  it('is refused for an account that is suspended, the child’s own, or of another birth date', async () => {
    const { db, clock } = test.context;
    const { child, second } = await twoHomes({ birthDate: '2014-03-03' });
    expect(await link(second, child)).toEqual(refused('birth-date'));
    await second.inIt((tx) =>
      tx.update(members).set({ birthDate: born }).where(eq(members.id, second.profile)),
    );
    await db.insert(suspensions).values({
      ...{ accountId: child, reason: 'lost-access', caseNumber: 'S-1' },
      suspendedAt: new Date(clock.now().epochMilliseconds),
    });
    expect(await link(second, child)).toEqual(refused('suspended'));
    await db.delete(suspensions).where(eq(suspensions.accountId, child));
    await db.update(accounts).set({ managed: false }).where(eq(accounts.id, child));
    expect(await link(second, child)).toEqual(refused('not-allowed'));
  });

  it('waits for everyone with a say over the profile to guard the account', async () => {
    const { robin, child, second } = await twoHomes();
    const [kim, lou, noor] = [await adult('Kim'), await adult('Lou'), await adult('Noor')];
    // Kim is a member there, Lou never was, and Noor left the household themself.
    await alsoGuardedBy(second, kim, 'Kim of Elm Street');
    await alsoGuardedBy(second, lou);
    await alsoGuardedBy(second, noor, 'Noor');
    await second.inIt((tx) =>
      tx
        .update(members)
        .set({ accountId: null, formerAccountId: noor, leftAt: new Date('2026-10-01') })
        .where(eq(members.accountId, noor)),
    );
    const result = await link(second, child);
    expect(result).toMatchObject(refused('guardians'));
    // By the name they have there, and otherwise without one.
    const missing = result.ok || result.error !== 'guardians' ? [] : result.guardians;
    expect(missing).toHaveLength(2);
    expect(missing).toEqual(expect.arrayContaining(['Kim of Elm Street', null]));
    for (const guardian of [kim, lou]) {
      expect(await accept(robin, guardian, child)).toEqual({ ok: true });
    }
    expect(await link(second, child)).toEqual({ ok: true });
    // Who left keeps guarding the profile, and doesn't guard the account.
    expect(await second.guardians()).toContain(noor);
    expect(await guards(child)).not.toContain(noor);
  });

  it('drops an invitation to the profile, for a child above the consent age too', async () => {
    const { db, clock } = test.context;
    const older = '2009-03-02';
    const { child, second } = await twoHomes({ birthDate: older });
    await db.update(accounts).set({ birthDate: older }).where(eq(accounts.id, child));
    await second.inIt((tx) =>
      tx.insert(invitations).values({
        ...{ householdId: second.householdId, memberId: second.profile, tokenHash: 'a-hash' },
        expiresAt: new Date(clock.now().add({ hours: 24 }).epochMilliseconds),
      }),
    );
    expect(await link(second, child)).toEqual({ ok: true });
    expect(await second.inIt((tx) => tx.$count(invitations))).toBe(0);
  });
});

describe('a child in two households (ADR-0010 §9)', () => {
  const linkedHomes = async (elmStreet?: Parameters<typeof home>[1]) => {
    const both = await twoHomes(elmStreet);
    expect(await link(both.second, both.child)).toEqual({ ok: true });
    return both;
  };
  const changedTo = (birthDate: string, guardian: string, child: string) =>
    correctBirthDate({ ...test.context, guardian, recentSignIn: true }, { child, birthDate });

  it('has the consents given for them in both, and none that are about someone else (ADR-0012 §6)', async () => {
    const { db } = test.context;
    const { alex, child, second } = await twoHomes();
    const { householdId, profile, inIt } = second;
    // An account the profile had before keeps its record, and Noor has a profile of their own.
    const before = await managedTestAccount(db, { guardians: [alex] });
    const given = { householdId, givenBy: alex, givenAt: new Date('2026-01-01'), language: 'en' };
    await inIt(async (tx) => {
      const [noor] = await tx
        .insert(members)
        .values({ householdId, name: 'Noor', role: 'child', birthDate: born })
        .returning({ id: members.id });
      if (!noor) throw new Error('No Noor');
      await tx.update(parentalConsents).set({ text: 'For Mia at Elm Street.' });
      await tx.insert(parentalConsents).values([
        { ...given, memberId: profile, childAccountId: before, text: 'For the other account.' },
        { ...given, memberId: noor.id, text: 'For Noor.' },
      ]);
    });
    const consents = async () => {
      const file = await accountExport({ ...test.context, templateName: String }, child);
      const theirs = file?.households.map(({ name, consentsForMe }) => [
        name,
        consentsForMe.map(({ givenBy, text }) => [givenBy, text]).toSorted(),
      ]);
      return Object.fromEntries(theirs ?? []) as unknown;
    };
    const ofOak = [
      [{ name: 'Head' }, consentText.text],
      [{ otherGuardian: true }, consentText.text],
    ];
    expect(await consents()).toEqual({ 'Oak Road': expect.arrayContaining(ofOak) as unknown });
    expect(await link(second, child)).toEqual({ ok: true });
    expect(await consents()).toEqual({
      'Oak Road': expect.arrayContaining(ofOak) as unknown,
      'Elm Street': [[{ name: 'Head' }, 'For Mia at Elm Street.']],
    });
    // Unlinked, the account has nothing of that household any more.
    expect(await unlinkAccount(second.context, { member: profile })).toEqual({ ok: true });
    expect(await consents()).toEqual({ 'Oak Road': expect.arrayContaining(ofOak) as unknown });
  });

  it('has one birth date, and is unlinked in one of them alone', async () => {
    const { robin, alex, child, first, second } = await linkedHomes();
    const by = { ...test.context, account: robin, recentSignIn: true };
    expect(await stepDownAsGuardian(by, { child })).toEqual({ ok: true });
    for (const one of [first, second]) expect(await one.guardians()).toEqual([alex]);
    expect(await changedTo('2014-04-02', alex, child)).toEqual({ ok: true });
    for (const one of [first, second]) {
      expect(await one.child()).toMatchObject({ birthDate: '2014-04-02' });
    }
    expect(await unlinkAccount(second.context, { member: second.profile })).toEqual({ ok: true });
    expect((await second.child())?.accountId).toBeNull();
    expect((await first.child())?.accountId).toBe(child);
    expect(await second.guardians()).toEqual([alex]);
  });

  it('keeps both profiles, guarded, once the account is deleted', async () => {
    const { robin, alex, child, first, second } = await linkedHomes();
    const by = { ...test.context, account: robin, recentSignIn: true };
    expect(await stepDownAsGuardian(by, { child })).toEqual({ ok: true });
    const { db, clock, queue } = test.context;
    const deleting = {
      ...{ db, clock, queue, account: child, guardian: alex, recentSignIn: true },
      holdAccount: (tx: Transaction) =>
        holdForDeletion(tx, { accountId: child, stillDue: () => Promise.resolve(true) }),
    };
    const page = await accountDeletionOf(deleting);
    if (!page.ok) throw new Error(page.error);
    const sent = { shownAs: 'former member', expected: page.expected };
    expect(await deleteAccount(deleting, sent)).toEqual({ ok: true });
    for (const one of [first, second]) {
      expect(await one.child()).toMatchObject({ accountId: null, leftAt: null });
      expect(await one.guardians()).toEqual([alex]);
    }
  });

  it('has a take-over checked first where they lack the consent age, unless it was (ADR-0043 §5)', async () => {
    const { db } = test.context;
    // 14, which is enough in Belgium, not in France.
    const birthDate = '2012-03-02';
    const reported = new Date('2026-10-01T10:00:00Z');
    /** Mia of 14, in Oak Road, who confirmed the new address, was `checked` or not, and what is open. */
    const taking = async (checked = false) => {
      const robin = await adult('Robin');
      const child = await managedTestAccount(db, { guardians: [robin], birthDate });
      const first = await home(robin, { child, birthDate });
      await db.insert(takeOvers).values({
        ...{ accountId: child, email: `mia-${child}@example.org`, startedAt: reported },
        ...(checked ? { reportedAt: reported, approvedAt: reported } : {}),
      });
      const state = async () => (await openTakeOver(db, child))?.state;
      return { robin, child, first, state };
    };
    const settings = { name: 'Oak Road', timeZone: 'Europe/Brussels', language: 'en', version: 1 };
    for (const [checked, country, after] of [
      [false, 'NL', 'checking'],
      [false, 'FR', 'checking'],
      [false, 'BE', 'open'],
      [true, 'FR', 'approved'],
    ] as const) {
      const { first, state } = await taking(checked);
      const timeZone = { BE: 'Europe/Brussels', FR: 'Europe/Paris', NL: 'Europe/Amsterdam' }[
        country
      ];
      const changed = { ...settings, country, timeZone, name: 'Oak Lane' };
      expect(await changeHouseholdSettings(first.context, changed)).toEqual({ ok: true });
      expect(await state(), `moved to ${country}`).toBe(after);
      // And the same for one they join.
      const joining = await taking(checked);
      const second = await home(joining.robin, { birthDate, country, timeZone });
      expect(await link(second, joining.child)).toEqual({ ok: true });
      expect(await joining.state(), `joined in ${country}`).toBe(after);
    }
    // Another household's change is nothing to them, nor is one once they are 18.
    const { child, first, state } = await taking();
    const other = await home(await adult('Alex'));
    const moved = { ...settings, country: 'FR', timeZone: 'Europe/Paris' };
    expect(await changeHouseholdSettings(other.context, moved)).toEqual({ ok: true });
    expect(await state()).toBe('open');
    await db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, child));
    expect(await changeHouseholdSettings(first.context, moved)).toEqual({ ok: true });
    expect(await state()).toBe('open');
  });

  it('may take the account over at the higher consent age of the two countries', async () => {
    // 13 in Belgium and 15 in France: of 14 on 8 October 2026.
    const { db } = test.context;
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const { child, second } = await twoHomes({ birthDate: '2012-03-02' });
    await db.update(accounts).set({ birthDate: '2012-03-02' }).where(eq(accounts.id, child));
    expect(await mayTakeOver({ db, clock }, child)).toBe('child');
    expect(await link(second, child)).toEqual({ ok: true });
    expect(await mayTakeOver({ db, clock }, child)).toBeNull();
    clock.advance({ hours: 24 * 200 });
    expect(await mayTakeOver({ db, clock }, child)).toBe('child');
  });

  it('turns 18 in each by its own time zone, and is linked nowhere in between', async () => {
    const { db } = test.context;
    const { alex, child, first, second } = await linkedHomes({
      ...{ country: 'PT', timeZone: 'Europe/Lisbon' },
    });
    const third = await home(alex, { name: 'Lime Lane' });
    // 2 March 2032 has begun in Brussels, not yet in Lisbon.
    const clock = settableClock(Temporal.Instant.from('2032-03-01T23:30:00Z'));
    for (const { householdId } of [first, second])
      await makeGrownAdultsIn({ db, clock }, householdId);
    expect((await first.child())?.role).toBe('adult');
    expect((await second.child())?.role).toBe('child');
    expect(await guards(child)).toEqual([]);
    expect(await link(third, child)).toEqual(refused('not-allowed'));
    clock.advance({ hours: 1 });
    await makeGrownAdultsIn({ db, clock }, second.householdId);
    expect((await second.child())?.role).toBe('adult');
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

  it('of two heads, one links the account', async () => {
    const { robin, child, second } = await twoHomes();
    await second.inIt((tx) =>
      tx.insert(members).values({
        ...{ householdId: second.householdId, name: 'Robin', role: 'head', accountId: robin },
      }),
    );
    const member = await membership(test.context, robin, second.householdId);
    if (!member) throw new Error('Not a member');
    const results = await Promise.all([link(second, child), link(second, child, { member })]);
    expect(results).toContainEqual({ ok: true });
    expect(results).toContainEqual(refused('not-found'));
    expect(await second.inIt((tx) => tx.$count(members, eq(members.accountId, child)))).toBe(1);
  });

  it('a new guardian guards a profile that is linked as they accept', async () => {
    const { robin, child, first, second } = await twoHomes();
    const kim = await adult('Kim');
    const token = await invited(robin, child);
    const results = await queued(child, [() => link(second, child), () => joins(kim, token)]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    for (const one of [first, second]) expect(await one.guardians()).toContain(kim);
  });

  it('nobody links an account in a household that closes as they do', async () => {
    const { db, clock } = test.context;
    const { child, second } = await twoHomes();
    let linking: Promise<unknown> = Promise.resolve();
    await second.inIt(async (tx) => {
      const closedAt = new Date(clock.now().epochMilliseconds);
      await tx.update(households).set({ closedAt });
      linking = link(second, child);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    });
    expect(await linking).toEqual(refused('not-allowed'));
    expect((await second.child())?.accountId).toBeNull();
  });

  it('whoever steps down doesn’t guard a profile that is linked as they do', async () => {
    const { robin, child, first, second } = await twoHomes();
    const by = { ...test.context, account: robin, recentSignIn: true };
    const results = await queued(child, [
      () => link(second, child),
      () => stepDownAsGuardian(by, { child }),
    ]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    for (const one of [first, second]) expect(await one.guardians()).not.toContain(robin);
  });

  it('nobody links an account they stop guarding as they do', async () => {
    const { alex, child, second } = await twoHomes();
    const by = { ...test.context, account: alex, recentSignIn: true };
    const results = await queued(child, [
      () => stepDownAsGuardian(by, { child }),
      () => link(second, child),
    ]);
    expect(results).toEqual([{ ok: true }, refused('not-allowed')]);
    expect((await second.child())?.accountId).toBeNull();
  });

  it('a birth date that is corrected meanwhile stays the same in every household', async () => {
    for (const first of ['link', 'correct'] as const) {
      const { robin, alex, child, second } = await twoHomes();
      const by = { ...test.context, account: robin, recentSignIn: true };
      expect(await stepDownAsGuardian(by, { child })).toEqual({ ok: true });
      const correcting = () =>
        correctBirthDate(
          { ...test.context, guardian: alex, recentSignIn: true },
          { child, birthDate: '2014-04-02' },
        );
      const linking = () => link(second, child);
      const results = await queued(
        child,
        first === 'link' ? [linking, correcting] : [correcting, linking],
      );
      const linked = { accountId: child, birthDate: '2014-04-02' };
      const left = { accountId: null, birthDate: born };
      expect(results).toEqual(
        first === 'link' ? [{ ok: true }, { ok: true }] : [{ ok: true }, refused('birth-date')],
      );
      expect(await second.child()).toMatchObject(first === 'link' ? linked : left);
    }
  });

  it('an account is linked, and the child starts taking it over, by their age in the households it then has', async () => {
    const { db } = test.context;
    const context = { ...test.context, logger: recordingLogger(), terms: null };
    for (const first of ['link', 'take over'] as const) {
      // 13 years old: old enough in Belgium, not in France.
      const birthDate = '2013-03-02';
      const { child, second } = await twoHomes({ birthDate });
      await db.update(accounts).set({ birthDate }).where(eq(accounts.id, child));
      const { session } = await testSessionOf(context.auth, child);
      const email = `mia-${child}@example.org`;
      const client = { address: '192.0.2.1', userAgent: null };
      const asked = await requestTakeOver(
        context,
        session,
        { email },
        { headers: new Headers(), client },
      );
      expect(asked).toEqual({ ok: true, email });
      const [mail] = await db
        .select({ id: accountEmails.id })
        .from(accountEmails)
        .where(and(eq(accountEmails.accountId, child), eq(accountEmails.kind, 'email-change')));
      const prepared = mail && (await prepareAccountEmail(context, mail.id));
      if (prepared?.kind !== 'email-change') throw new Error('No link');
      const token = prepared.link.split('/').at(-1);
      const linking = () => link(second, child);
      const taking = () => takeOver(context, session, token);
      if (first === 'link') {
        expect(await queued(child, [linking, taking])).toEqual([{ ok: true }, refused('expired')]);
        expect(await guards(child)).toHaveLength(2);
      } else {
        const results = await queued(child, [taking, linking]);
        // Until it is the child's own, their guardians link it as before (ADR-0043 §5).
        expect(results).toMatchObject([{ ok: true }, { ok: true }]);
        expect((await second.child())?.accountId).toBe(child);
      }
    }
  });

  it('an account that is deleted meanwhile leaves no profile with it', async () => {
    const { robin, alex, child, second } = await twoHomes();
    const by = { ...test.context, account: robin, recentSignIn: true };
    expect(await stepDownAsGuardian(by, { child })).toEqual({ ok: true });
    const { db, clock, queue } = test.context;
    const deleting = {
      ...{ db, clock, queue, account: child, guardian: alex, recentSignIn: true },
      holdAccount: (tx: Transaction) =>
        holdForDeletion(tx, { accountId: child, stillDue: () => Promise.resolve(true) }),
    };
    const page = await accountDeletionOf(deleting);
    if (!page.ok) throw new Error(page.error);
    const sent = { shownAs: 'former member', expected: page.expected };
    const results = await queued(child, [
      () => link(second, child),
      () => deleteAccount(deleting, sent),
    ]);
    // The page didn't say that the child is in Elm Street too.
    expect(results).toEqual([{ ok: true }, refused('changed')]);
    expect(await second.inIt((tx) => tx.$count(members, isNotNull(members.accountId)))).toBe(2);
    const again = { ...sent, shownAgain: 2 };
    expect(await deleteAccount(deleting, again)).toEqual({ ok: true });
    const orphan = eq(members.accountId, child);
    expect(await second.inIt((tx) => tx.$count(members, orphan))).toBe(0);
    expect(await link(second, child)).toEqual(refused('not-allowed'));
  });
});
