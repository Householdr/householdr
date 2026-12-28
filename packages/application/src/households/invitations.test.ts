import {
  accounts,
  households,
  inHousehold,
  invitations,
  members,
  passkeys,
  type Database,
} from '@householdr/db';
import { idleQueue, startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planningOf } from '../plans/planning';
import { lockWaits, managedTestAccount, settableClock } from '../testing';
import { addAdult } from './add-adult';
import { createHousehold } from './create-household';
import { endMembership } from './end-membership';
import { acceptInvitation, invite, openInvitation, revokeInvitation } from './invitations';
import { leaveHousehold, leaveOptions } from './leave';
import { membership, viewHousehold } from './membership';

// Invitation links (ADR-0010 §5), on a real database (TEST-11).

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

let next = 0;
/** A new account, its address confirmed unless said otherwise. */
const newAccount = async (emailVerified = true) => {
  const [row] = await db
    .insert(accounts)
    .values({
      name: 'Sam',
      email: `sam-${String(++next)}@example.org`,
      emailVerified,
      culture: 'en-BE',
    })
    .returning({ id: accounts.id, email: accounts.email });
  if (!row) throw new Error('No account');
  return row;
};

/** A household whose head has two factors, with Kim's adult profile; all at a clock of its own. */
const household = async () => {
  const { id: account } = await newAccount();
  await db.insert(passkeys).values({
    userId: account,
    publicKey: 'a-key',
    credentialID: `credential-${String(++next)}`,
    counter: 0,
    deviceType: 'singleDevice',
    backedUp: false,
  });
  const created = await createHousehold(
    {
      db,
      actor: { account, twoFactor: true },
      account: { id: account, managed: false, guardians: [] },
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
  if (!created.ok) throw new Error(`Not created: ${created.error}`);
  const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
  const member = await membership({ db, clock }, account, created.householdId);
  if (!member) throw new Error('Not a member');
  const counterKey = (kind: string, of: string) => `${kind} ${of}`;
  const head = {
    ...{ db, clock, queue: idleQueue },
    ...{ householdId: created.householdId, member, counterKey },
  };
  const kim = await addAdult(head, { name: 'Kim' });
  if (!kim.ok) throw new Error('No profile');
  return { head, account, kim: kim.memberId, clock };
};

/** A link for Kim's profile, made by the head. */
const linkFor = async (head: Awaited<ReturnType<typeof household>>['head'], member: string) => {
  const result = await invite(head, { member });
  if (!result.ok) throw new Error(`No link: ${result.error}`);
  return result;
};

describe('invite (ADR-0010 §5)', () => {
  it('makes a single link of 43 random characters for 7 days, and keeps only its hash', async () => {
    const { head, kim, clock } = await household();
    const { token, expiresAt } = await linkFor(head, kim);
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(expiresAt).toEqual(clock.now().add({ hours: 168 }));
    const stored = await inHousehold(db, head.householdId, (tx) => tx.select().from(invitations));
    expect(stored).toEqual([
      {
        memberId: kim,
        householdId: head.householdId,
        tokenHash: expect.not.stringContaining(token) as string,
        expiresAt: new Date('2026-10-15T08:00:00Z'),
        invitedAgainBy: null,
        byOperator: false,
      },
    ]);
  });

  it('replaces the profile’s link with a new one, and the old one stops working', async () => {
    const { head, kim } = await household();
    const first = await linkFor(head, kim);
    const second = await linkFor(head, kim);
    const context = { db, clock: head.clock };
    expect(await openInvitation(context, first.token)).toBeNull();
    expect(await openInvitation(context, second.token)).toEqual({
      household: 'Ash Lane',
      profile: 'Kim',
      country: 'BE',
      language: 'en',
    });
  });

  it('is for a head with two factors, and an adult’s profile without an account', async () => {
    const { head, kim } = await household();
    const withoutTwoFactor = { ...head, member: { ...head.member, twoFactor: false } };
    expect(await invite(withoutTwoFactor, { member: kim })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    // The head's own profile has an account; the others aren't profiles of this household.
    const other = await household();
    for (const member of [head.member.id, other.kim, crypto.randomUUID(), 'kim', undefined]) {
      expect(await invite(head, { member })).toEqual({ ok: false, error: 'not-found' });
    }
  });

  it('is for 20 links within 24 hours in each household, and leaves the last one as it was (ADR-0017 §5)', async () => {
    const { head, kim, clock } = await household();
    const other = await household();
    // Refused for something else, so not counted.
    await invite({ ...head, member: { ...head.member, twoFactor: false } }, { member: kim });
    await invite(head, { member: other.kim });
    for (let link = 1; link < 20; link += 1) await linkFor(head, kim);
    const last = await linkFor(head, kim);
    const later = { ok: false, error: 'later' };
    expect(await invite(head, { member: kim })).toEqual(later);
    expect(await openInvitation({ db, clock }, last.token)).not.toBeNull();
    expect(await invite(other.head, { member: other.kim })).toMatchObject({ ok: true });
    clock.advance({ hours: 23 });
    expect(await invite(head, { member: kim })).toEqual(later);
    clock.advance({ hours: 1 });
    expect(await invite(head, { member: kim })).toMatchObject({ ok: true });
  });
});

describe('revokeInvitation (ADR-0010 §5)', () => {
  it('stops the link working, for heads only', async () => {
    const { head, kim } = await household();
    const { token } = await linkFor(head, kim);
    const adult = { ...head, member: { ...head.member, role: 'adult' as const } };
    expect(await revokeInvitation(adult, { member: kim })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    expect(await openInvitation({ db, clock: head.clock }, token)).not.toBeNull();
    expect(await revokeInvitation(head, { member: kim })).toEqual({ ok: true });
    expect(await openInvitation({ db, clock: head.clock }, token)).toBeNull();
  });
});

describe('openInvitation (ADR-0010 §5)', () => {
  it('shows what a link invites to until it expires after 7 days', async () => {
    const { head, kim, clock } = await household();
    const { token } = await linkFor(head, kim);
    const context = { db, clock };
    clock.advance({ seconds: 168 * 3600 - 1 });
    expect(await openInvitation(context, token)).toEqual({
      household: 'Ash Lane',
      profile: 'Kim',
      country: 'BE',
      language: 'en',
    });
    clock.advance({ seconds: 1 });
    expect(await openInvitation(context, token)).toBeNull();
  });

  it('shows nothing for a token that isn’t a link’s', async () => {
    const context = { db, clock: settableClock(Temporal.Now.instant()) };
    for (const token of [undefined, '', 'x'.repeat(43), "' or 1=1 --", 42, 'x'.repeat(10_000)]) {
      expect(await openInvitation(context, token)).toBeNull();
    }
  });
});

/** Waits until `count` connections to this database wait for another one's lock. */
const blocked = (count: number) => expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(count);

describe('acceptInvitation (ADR-0010 §5)', () => {
  it('links the account to the profile, uses up the link, and shows heads who accepted', async () => {
    const { head, kim, clock } = await household();
    const { token } = await linkFor(head, kim);
    const sam = await newAccount();
    const context = { db, clock, queue };
    expect(await acceptInvitation(context, sam.id, token)).toEqual({
      ok: true,
      householdId: head.householdId,
    });
    expect(await membership({ db, clock }, sam.id, head.householdId)).toMatchObject({
      id: kim,
      role: 'adult',
      hasAccount: true,
    });
    expect(await openInvitation(context, token)).toBeNull();
    expect(await acceptInvitation(context, (await newAccount()).id, token)).toEqual({
      ok: false,
      error: 'expired',
    });
    // The profile keeps its name; heads see the account behind it, others don't (ADR-0012 §3).
    const view = await viewHousehold(head);
    expect(view).toMatchObject({
      members: [
        { role: 'head', account: null },
        { id: kim, name: 'Kim', account: { name: 'Sam', email: sam.email }, invitable: false },
      ],
    });
    const samsMember = await membership({ db, clock }, sam.id, head.householdId);
    if (!samsMember) throw new Error('Not a member');
    const samsView = await viewHousehold({ ...head, member: samsMember });
    expect(samsView).toMatchObject({ members: [{ account: null }, { account: null }] });
  });

  it('turns away an account already in the household, which keeps the link working', async () => {
    const { head, kim, account } = await household();
    const { token } = await linkFor(head, kim);
    const context = { db, clock: head.clock, queue };
    expect(await acceptInvitation(context, account, token)).toEqual({ ok: false, error: 'member' });
    expect(await openInvitation(context, token)).not.toBeNull();
  });

  it('needs a confirmed e-mail address (ADR-0010 §1)', async () => {
    const { head, kim } = await household();
    const { token } = await linkFor(head, kim);
    const unverified = await newAccount(false);
    expect(await acceptInvitation({ db, clock: head.clock, queue }, unverified.id, token)).toEqual({
      ok: false,
      error: 'not-allowed',
    });
  });

  it('turns away a child’s account, managed or their own, for an adult’s profile (ADR-0010 §7)', async () => {
    const { head, kim } = await household();
    const { token } = await linkFor(head, kim);
    const { id: child } = await newAccount();
    await db.update(accounts).set({ birthDate: '2012-03-02' }).where(eq(accounts.id, child));
    for (const id of [child, await managedTestAccount(db)]) {
      expect(await acceptInvitation({ db, clock: head.clock, queue }, id, token)).toEqual({
        ok: false,
        error: 'for-an-adult',
      });
    }
    // Nobody joined, and the link still works for the adult it is for.
    const sam = await newAccount();
    expect(await acceptInvitation({ db, clock: head.clock, queue }, sam.id, token)).toMatchObject({
      ok: true,
    });
  });

  it('turns away an expired link, and lets only one of two people accepting at once in', async () => {
    const { head, kim, clock } = await household();
    const { token } = await linkFor(head, kim);
    const [sam, alex] = [await newAccount(), await newAccount()];
    const results = await Promise.all(
      [sam, alex].map(({ id }) => acceptInvitation({ db, clock, queue }, id, token)),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, error: 'expired' }]);

    const other = await household();
    const late = await linkFor(other.head, other.kim);
    other.clock.advance({ hours: 168 });
    expect(await acceptInvitation({ db, clock: other.clock, queue }, sam.id, late.token)).toEqual({
      ok: false,
      error: 'expired',
    });
  });
  it('waits for a head making a new link at the same moment, after which the old one is expired', async () => {
    const { head, kim, clock } = await household();
    const { token } = await linkFor(head, kim);
    const sam = await newAccount();
    let both!: Promise<PromiseSettledResult<unknown>[]>;
    await inHousehold(db, head.householdId, async (tx) => {
      // Holds the profile, so that both wait for it: the new link first, then accepting the old.
      await tx.select().from(members).where(eq(members.id, kim)).for('update');
      const made = invite(head, { member: kim });
      both = Promise.allSettled([made]);
      await blocked(1);
      both = Promise.allSettled([made, acceptInvitation({ db, clock, queue }, sam.id, token)]);
      await blocked(2);
    });
    expect(await both).toMatchObject([
      { status: 'fulfilled', value: { ok: true } },
      { status: 'fulfilled', value: { ok: false, error: 'expired' } },
    ]);
  });

  it('waits for a head removing the profile at the same moment, after which it is expired', async () => {
    const { head, kim, clock } = await household();
    const { token } = await linkFor(head, kim);
    const sam = await newAccount();
    const { householdId } = head;
    let accepted!: ReturnType<typeof acceptInvitation>;
    await inHousehold(db, householdId, async (tx) => {
      // As removing them does: the household, then the profile, then its link.
      const planning = await planningOf(tx, { lock: true });
      await tx.select().from(members).where(eq(members.id, kim)).for('update');
      accepted = acceptInvitation({ db, clock, queue }, sam.id, token);
      accepted.catch(() => undefined);
      await blocked(1);
      const now = clock.now();
      await endMembership(tx, { householdId, planning, now }, kim, { showsName: false });
    });
    expect(await accepted).toEqual({ ok: false, error: 'expired' });
  });
});

describe('accepting as the last adult with an account leaves (ADR-0018 §2, clarification)', () => {
  /**
   * What Sam accepting Kim's link and Robin, the only adult with an account, leaving come to, the
   * one named `first` getting to the household before the other. Each waits for a profile only it
   * needs, so the overlap is always the same (TEST-10).
   */
  const overlapping = async (first: 'accepting' | 'leaving') => {
    const { head, kim, clock } = await household();
    const { token } = await linkFor(head, kim);
    const sam = await newAccount();
    const both = {} as {
      accepting: ReturnType<typeof acceptInvitation>;
      leaving: ReturnType<typeof leaveHousehold>;
    };
    const start = {
      accepting: () => (both.accepting = acceptInvitation({ db, clock, queue }, sam.id, token)),
      leaving: () => (both.leaving = leaveHousehold(head, { shownAs: 'name', expected: 'closes' })),
    };
    let settled!: Promise<unknown>;
    await inHousehold(db, head.householdId, async (tx) => {
      const needed = first === 'accepting' ? kim : head.member.id;
      await tx.select().from(members).where(eq(members.id, needed)).for('update');
      const one = start[first]();
      settled = Promise.allSettled([one]);
      await blocked(1);
      const two = start[first === 'accepting' ? 'leaving' : 'accepting']();
      settled = Promise.allSettled([one, two]);
      // On the household, which the first one holds.
      await blocked(2);
    });
    await settled;
    const rows = await inHousehold(db, head.householdId, (tx) =>
      tx
        .select({ role: members.role, account: members.accountId, closedAt: households.closedAt })
        .from(members)
        .innerJoin(households, eq(households.id, members.householdId))
        .where(eq(members.id, kim)),
    );
    return {
      accepted: await both.accepting,
      left: await both.leaving,
      kim: rows[0],
      sam: sam.id,
      head,
      open: await openInvitation({ db, clock }, token),
    };
  };

  it('makes who accepted first the head, and the household stays open', async () => {
    const { accepted, left, kim, sam, head } = await overlapping('accepting');
    const { householdId } = head;
    expect(accepted).toEqual({ ok: true, householdId });
    // Robin was told that it closes, so is told first that it doesn't any more.
    expect(left).toEqual({ ok: false, error: 'changed' });
    expect(kim).toEqual({ role: 'adult', account: sam, closedAt: null });
    const options = await leaveOptions(head);
    if (!options.ok) throw new Error(options.error);
    const { expected } = options;
    expect(await leaveHousehold(head, { shownAs: 'name', expected })).toEqual({ ok: true });
    expect(await membership(head, sam, householdId)).toMatchObject({ role: 'head' });
  });

  it('lets nobody in once the household closed first', async () => {
    const { accepted, left, kim, open } = await overlapping('leaving');
    expect(left).toEqual({ ok: true, closed: true });
    expect(accepted).toEqual({ ok: false, error: 'expired' });
    expect(kim).toEqual({ role: 'adult', account: null, closedAt: expect.any(Date) as Date });
    expect(open).toBeNull();
  });
});

describe('viewHousehold, for invitations (ADR-0010 §5)', () => {
  it('shows a head which profiles they may invite and when a live link stops working', async () => {
    const { head, kim, clock } = await household();
    expect(await viewHousehold(head)).toMatchObject({
      members: [
        { role: 'head', invitable: false, invitationExpiresAt: null },
        { id: kim, invitable: true, invitationExpiresAt: null },
      ],
    });
    const { expiresAt } = await linkFor(head, kim);
    expect(await viewHousehold(head)).toMatchObject({
      members: [{}, { id: kim, invitationExpiresAt: expiresAt }],
    });
    clock.advance({ hours: 168 });
    expect(await viewHousehold(head)).toMatchObject({
      members: [{}, { id: kim, invitationExpiresAt: null }],
    });
    const adult = { ...head, member: { ...head.member, role: 'adult' as const } };
    expect(await viewHousehold(adult)).toMatchObject({
      members: [{}, { id: kim, invitable: false, invitationExpiresAt: null }],
    });
  });
});
