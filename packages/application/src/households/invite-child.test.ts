import {
  accountEmails,
  accountGuardians,
  accountPushes,
  guardianRequests,
  accounts,
  households,
  inHousehold,
  invitations,
  members,
  parentalConsents,
  passkeys,
  profileGuardians,
  type Database,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { managedTestAccount, settableClock } from '../testing';
import { addChild } from './add-child';
import { setUpManagedAccount } from './child-devices';
import { createHousehold } from './create-household';
import { ownHouseholdToCreate } from './create-own-household';
import { acceptInvitation, invite, openInvitation, revokeInvitation } from './invitations';
import { membership, viewHousehold } from './membership';
import { accountToUnlink, inviteAgain } from './unlink-account';

// Inviting a child from the consent age, who joins with an account of their own (ADR-0010 §1, §5,
// §9), on a real database (TEST-11). It is 8 October 2026, in Belgium, where that age is 13.

let db: Database;
let close: () => Promise<void>;
let queue: Awaited<ReturnType<typeof startTestQueue>>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
  queue = await startTestQueue(db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await close();
});

const thirteen = '2013-10-08';
const almost = '2013-10-09';
const expired = { ok: false, error: 'expired' };

const newAccount = async (birthDate: string | null = null) => {
  const email = `${crypto.randomUUID()}@example.org`;
  const [row] = await db
    .insert(accounts)
    .values({ name: 'Mia', email, emailVerified: true, culture: 'en-BE', birthDate })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  return row.id;
};

/** A household whose head guards the child Mia, born on `birthDate`, with only a profile. */
const household = async (birthDate = thirteen) => {
  const account = await newAccount();
  await db.insert(passkeys).values({
    ...{ userId: account, publicKey: 'a-key', credentialID: crypto.randomUUID(), counter: 0 },
    ...{ deviceType: 'singleDevice', backedUp: false },
  });
  const created = await createHousehold(
    {
      db,
      actor: { account, twoFactor: true },
      account: { id: account, managed: false, guardians: [] },
    },
    {
      ...{ name: 'Ash Lane', headName: 'Robin', country: 'BE', timeZone: 'Europe/Brussels' },
      ...{ language: 'en', weekStartDay: 1, adult: true },
    },
  );
  if (!created.ok) throw new Error(`Not created: ${created.error}`);
  const { householdId } = created;
  const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
  const member = await membership({ db, clock }, account, householdId);
  if (!member) throw new Error('Not a member');
  const consentText = { text: 'I agree.', language: 'en' };
  const head = {
    ...{ db, clock, queue, householdId, member, consentText, children: true, recentSignIn: true },
    counterKey: (kind: string, of: string) => `${kind} ${of}`,
  };
  const added = await addChild(head, { name: 'Mia', birthDate, consent: true });
  if (!added.ok) throw new Error('No profile');
  const inIt = <T>(run: Parameters<typeof inHousehold<T>>[2]) => inHousehold(db, householdId, run);
  const [child] = await inIt((tx) =>
    tx.select({ id: members.id }).from(members).where(eq(members.role, 'child')),
  );
  if (!child) throw new Error('No child');
  return { head, account, mia: child.id, inIt };
};
type Household = Awaited<ReturnType<typeof household>>;

const linkFor = async ({ head, mia }: Household) => {
  const link = await invite(head, { member: mia });
  if (!link.ok) throw new Error(`No link: ${link.error}`);
  return link.token;
};

const moveTo = ({ inIt }: Household, country: string) =>
  inIt((tx) => tx.update(households).set({ country }));

/** Which account Mia's profile has. */
const linked = async ({ inIt, mia }: Household) => {
  const [row] = await inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, mia)),
  );
  return row?.account;
};

const mailsTo = async (account: string) =>
  (await db.select().from(accountEmails).where(eq(accountEmails.accountId, account))).map(
    ({ kind }) => kind,
  );

describe('inviting a child (ADR-0010 §1, §5)', () => {
  it('is possible from the consent age of the household’s country, while it is released', async () => {
    const h = await household();
    const younger = await household(almost);
    for (const [one, invitable] of [
      [h, true],
      [younger, false],
    ] as const) {
      expect(await viewHousehold(one.head)).toMatchObject({
        members: [{ role: 'head' }, { id: one.mia, invitable }],
      });
      expect(await viewHousehold({ ...one.head, children: false })).toMatchObject({
        members: [{ role: 'head' }, { id: one.mia, invitable: false }],
      });
    }
    const notFound = { ok: false, error: 'not-found' };
    expect(await invite(younger.head, { member: younger.mia })).toEqual(notFound);
    expect(await invite({ ...h.head, children: false }, { member: h.mia })).toEqual(notFound);
    const withoutTwoFactor = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    expect(await invite(withoutTwoFactor, { member: h.mia })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    const token = await linkFor(h);
    expect(await openInvitation(h.head, token)).toEqual({
      household: 'Ash Lane',
      profile: 'Mia',
      country: 'BE',
      language: 'en',
    });
    expect(await openInvitation({ ...h.head, children: false }, token)).toBeNull();
    expect(await revokeInvitation(h.head, { member: h.mia })).toEqual({ ok: true });
    expect(await openInvitation(h.head, token)).toBeNull();
  });

  it('gives the child an account of their own, and tells the guardians (§7, §9)', async () => {
    const h = await household();
    // Another guardian, who isn't in the household.
    const alex = await newAccount();
    const { householdId } = h.head;
    await h.inIt((tx) =>
      tx.insert(profileGuardians).values({ householdId, memberId: h.mia, accountId: alex }),
    );
    const token = await linkFor(h);
    const mia = await newAccount();
    await db.insert(guardianRequests).values({
      ...{ householdId: householdId, memberId: h.mia, askedBy: h.account },
      ...{ kind: 'profile.delete', expiresAt: new Date('2027-01-01T00:00:00Z') },
    });
    expect(await acceptInvitation(h.head, mia, token, { created: true })).toEqual({
      ok: true,
      householdId: h.head.householdId,
    });
    expect(await linked(h)).toBe(mia);
    // The profile is theirs from now on, so what was asked about it is over (ADR-0029).
    expect(await db.$count(guardianRequests, eq(guardianRequests.memberId, h.mia))).toBe(0);
    const [account] = await db.select().from(accounts).where(eq(accounts.id, mia));
    expect(account).toMatchObject({ managed: false, birthDate: thirteen });
    const own = { db, clock: h.head.clock, account: mia, terms: null };
    expect(await ownHouseholdToCreate(own)).toEqual({ ok: false, error: 'not-allowed' });
    // Nobody guards the account; the profile's guardians stay, and the consent goes with it.
    expect(await db.$count(accountGuardians, eq(accountGuardians.childId, mia))).toBe(0);
    const kept = await h.inIt(async (tx) => ({
      guardians: await tx.select({ id: profileGuardians.accountId }).from(profileGuardians),
      consents: await tx.select({ child: parentalConsents.childAccountId }).from(parentalConsents),
    }));
    expect(kept.guardians.map(({ id }) => id).sort()).toEqual([h.account, alex].sort());
    expect(kept.consents).toEqual([{ child: mia }]);
    for (const guardian of [h.account, alex]) {
      expect(await mailsTo(guardian)).toEqual(['child-took-over']);
      const pushes = await db
        .select({ kind: accountPushes.kind })
        .from(accountPushes)
        .where(eq(accountPushes.accountId, guardian));
      expect(pushes).toEqual([{ kind: 'child-took-over' }]);
    }
    expect(await mailsTo(mia)).toEqual([]);
    expect(await openInvitation(h.head, token)).toBeNull();
  });

  it('checks the age again as the child accepts (§9, clarification)', async () => {
    const h = await household();
    const token = await linkFor(h);
    await moveTo(h, 'NL');
    expect(await openInvitation(h.head, token)).toBeNull();
    const mia = await newAccount();
    expect(await acceptInvitation(h.head, mia, token, { created: true })).toEqual(expired);
    await moveTo(h, 'BE');
    const off = { ...h.head, children: false };
    expect(await acceptInvitation(off, mia, token, { created: true })).toEqual(expired);
    expect(await linked(h)).toBeNull();
    expect(await acceptInvitation(h.head, mia, token, { created: true })).toMatchObject({
      ok: true,
    });
  });

  it('gives an adult’s account once the profile is an adult’s, and tells no guardian', async () => {
    const h = await household();
    const token = await linkFor(h);
    // As turning 18, or a correction by a head, does.
    await h.inIt(async (tx) => {
      await tx.update(members).set({ role: 'adult', birthDate: null }).where(eq(members.id, h.mia));
      await tx.delete(profileGuardians);
    });
    const mia = await newAccount();
    expect(await acceptInvitation(h.head, mia, token, { created: true })).toMatchObject({
      ok: true,
    });
    expect(await linked(h)).toBe(mia);
    const [account] = await db.select().from(accounts).where(eq(accounts.id, mia));
    expect(account?.birthDate).toBeNull();
    expect(await mailsTo(h.account)).toEqual([]);
  });

  it('is for nobody else’s account (§5, clarification)', async () => {
    const h = await household();
    const token = await linkFor(h);
    // A parent who tries the link on their own phone.
    expect(await acceptInvitation(h.head, await newAccount(), token)).toEqual({
      ok: false,
      error: 'for-a-child',
    });
    const sibling = await newAccount('2010-05-01');
    expect(await acceptInvitation(h.head, sibling, token)).toEqual({
      ok: false,
      error: 'birth-date',
    });
    const managed = await managedTestAccount(db, { birthDate: thirteen, guardians: [h.account] });
    expect(await acceptInvitation(h.head, managed, token)).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    expect(await linked(h)).toBeNull();
    expect(await mailsTo(h.account)).toEqual([]);
    // The child's own, which they already have from another household.
    const own = await newAccount(thirteen);
    expect(await acceptInvitation(h.head, own, token)).toMatchObject({ ok: true });
    expect(await linked(h)).toBe(own);
  });

  it('ends once a guardian makes the child’s managed account', async () => {
    const h = await household();
    await linkFor(h);
    await moveTo(h, 'NL');
    const context = { ...h.head, guardian: { account: h.account, culture: 'en-BE' } };
    const child = { household: h.head.householdId, member: h.mia };
    expect(await db.transaction((tx) => setUpManagedAccount(tx, context, child))).toMatchObject({
      ok: true,
    });
    expect(await h.inIt((tx) => tx.$count(invitations))).toBe(0);
  });
});

describe('inviting a child again (ADR-0010 §8)', () => {
  it('is for one whose account is their own, and replaces it', async () => {
    const h = await household();
    const lost = await newAccount(thirteen);
    expect(await acceptInvitation(h.head, lost, await linkFor(h))).toMatchObject({ ok: true });
    const member = { member: h.mia };
    expect(await accountToUnlink(h.head, member)).toMatchObject({ ok: true, invitable: true });
    const again = await inviteAgain(h.head, member);
    if (!again.ok) throw new Error(again.error);
    const mia = await newAccount();
    expect(await acceptInvitation(h.head, mia, again.token, { created: true })).toMatchObject({
      ok: true,
    });
    expect(await linked(h)).toBe(mia);
    expect(await mailsTo(lost)).toEqual(['account-unlinked']);
    expect(await mailsTo(h.account)).toEqual(['child-took-over', 'child-took-over']);
  });

  it('isn’t for a managed account, whose guardians approve a device', async () => {
    const h = await household();
    const managed = await managedTestAccount(db, { birthDate: thirteen, guardians: [h.account] });
    await h.inIt((tx) =>
      tx.update(members).set({ accountId: managed }).where(eq(members.id, h.mia)),
    );
    const member = { member: h.mia };
    expect(await accountToUnlink(h.head, member)).toMatchObject({ ok: true, invitable: false });
    expect(await inviteAgain(h.head, member)).toEqual({ ok: false, error: 'not-allowed' });
  });
});
