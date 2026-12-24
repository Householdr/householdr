import { accountOf, createHousehold, deleteAccount } from '@householdr/application';
import { lockWaits, managedTestAccount } from '@householdr/application/testing';
import {
  accountEmails,
  accountGuardians,
  accounts,
  inHousehold,
  members,
  passkeys,
  sessions,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deletionByGuardian,
  guardedChildren,
  removeChildsPasskey,
  signOutChildsDevice,
  type GuardedChangeResult,
} from './guarded-children';
import { createTestAccount, testSessionOf, testSignInContext } from './testing';

// What a guardian sees and does of their children's managed accounts (ADR-0010 §7, §9, ADR-0018 §6),
// on a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const notAllowed: GuardedChangeResult = { ok: false, error: 'not-allowed' };
const notFound: GuardedChangeResult = { ok: false, error: 'not-found' };
let next = 0;

/** An adult, with two factors unless said otherwise. */
const adult = async ({ twoFactor = true } = {}) => {
  const email = `guardian-${String(++next)}@example.org`;
  const id = await createTestAccount(test.context.auth, { email, password: 'correct horse' });
  if (twoFactor) {
    await test.context.db.insert(passkeys).values({
      ...{ userId: id, publicKey: 'a-key-no-device-holds', credentialID: crypto.randomUUID() },
      ...{ counter: 0, deviceType: 'singleDevice', backedUp: false },
    });
  }
  return id;
};

/** Mia, guarded by `guardians`, signed in on a device two days ago, with the passkey she has. */
const mia = async (...guardians: string[]) => {
  const { auth, clock, db } = test.context;
  const child = await managedTestAccount(db, { guardians });
  const { session } = await testSessionOf(auth, child);
  const now = clock.now();
  const at = (hours: number) => new Date(now.subtract({ hours }).epochMilliseconds);
  await db
    .update(sessions)
    .set({ createdAt: at(48), updatedAt: at(1), browser: 'Firefox', system: 'Android' })
    .where(eq(sessions.id, session.id));
  const [passkey] = await db
    .update(passkeys)
    .set({ createdAt: at(24) })
    .where(eq(passkeys.userId, child))
    .returning({ id: passkeys.id });
  if (!passkey) throw new Error('No passkey');
  return { child, session: session.id, passkey: passkey.id };
};

const left = async (child: string) => [
  await test.context.db.$count(sessions, eq(sessions.userId, child)),
  await test.context.db.$count(passkeys, eq(passkeys.userId, child)),
];

describe('guardedChildren (ADR-0010 §7, ADR-0018 §6)', () => {
  it('shows every guardian the child’s devices and passkeys, never when one was last used', async () => {
    const [robin, alex] = [await adult(), await adult()];
    const { child, session, passkey } = await mia(robin, alex);
    const now = test.context.clock.now();
    const expected = [
      {
        ...{ id: child, name: 'Mia', households: [] },
        devices: [
          {
            ...{ id: session, browser: 'Firefox', system: 'Android' },
            since: now.subtract({ hours: 48 }),
          },
        ],
        passkeys: [
          { id: passkey, browser: null, system: null, since: now.subtract({ hours: 24 }) },
        ],
      },
    ];
    expect(await guardedChildren(test.context, robin)).toEqual(expected);
    expect(await guardedChildren(test.context, alex)).toEqual(expected);
  });

  it('waits for 7 days after a guardian got back in with a recovery code (ADR-0030 §2)', async () => {
    const { db, clock } = test.context;
    const robin = await adult();
    const { child, session, passkey } = await mia(robin);
    const waitUntil = (until: Temporal.Instant) =>
      db
        .update(accounts)
        .set({
          recoveredAt: new Date(until.subtract({ hours: 7 * 24 }).epochMilliseconds),
          waitsUntil: new Date(until.epochMilliseconds),
        })
        .where(eq(accounts.id, robin));
    await waitUntil(clock.now().add({ hours: 1 }));
    expect(await guardedChildren(test.context, robin)).toEqual([]);
    expect(await signOutChildsDevice(test.context, robin, { child, session })).toEqual(notAllowed);
    expect(await removeChildsPasskey(test.context, robin, { child, passkey })).toEqual(notAllowed);
    await waitUntil(clock.now());
    expect(await guardedChildren(test.context, robin)).toHaveLength(1);
  });

  it('shows only the children they guard, by name, and no session that expired', async () => {
    const { db, clock } = test.context;
    const robin = await adult();
    const [first, second] = [await mia(robin), await mia(robin)];
    await mia(await adult());
    await db.update(accounts).set({ name: 'Ben' }).where(eq(accounts.id, second.child));
    await db
      .update(sessions)
      .set({ expiresAt: new Date(clock.now().epochMilliseconds) })
      .where(eq(sessions.id, first.session));
    const shown = await guardedChildren(test.context, robin);
    expect(shown.map(({ id, devices }) => [id, devices.length])).toEqual([
      [second.child, 1],
      [first.child, 0],
    ]);
  });

  it('names the households they share with the child, and no other', async () => {
    const { db } = test.context;
    const [robin, alex] = [await adult(), await adult()];
    const child = await managedTestAccount(db, { guardians: [robin, alex] });
    const other = await managedTestAccount(db, { guardians: [robin] });
    const add = async (name: string, people: string[]) => {
      const [head = '', ...others] = people;
      const actor = { account: head, twoFactor: true };
      const created = await createHousehold(
        { db, actor, account: await accountOf(db, head) },
        {
          ...{ name, headName: 'Head', country: 'BE', timeZone: 'Europe/Brussels' },
          ...{ language: 'en', weekStartDay: 1, adult: true },
        },
      );
      if (!created.ok) throw new Error('No household');
      const { householdId } = created;
      await inHousehold(db, householdId, (tx) =>
        tx.insert(members).values(
          others.map((accountId) => ({
            householdId,
            name: 'x',
            role: 'adult' as const,
            accountId,
          })),
        ),
      );
    };
    await add('Oak Road', [robin, child]);
    await add('Ash Lane', [robin, child, alex]);
    await add('Elm Street', [alex, child]);
    const seen = async (guardian: string) =>
      new Map(
        (await guardedChildren(test.context, guardian)).map(({ id, households }) => [
          id,
          households,
        ]),
      );
    expect(await seen(robin)).toEqual(
      new Map([
        [child, ['Ash Lane', 'Oak Road']],
        [other, []],
      ]),
    );
    expect(await seen(alex)).toEqual(new Map([[child, ['Ash Lane', 'Elm Street']]]));
  });

  it('shows nothing without two factors, nor of a child who took their account over (§3)', async () => {
    const pending = await adult({ twoFactor: false });
    await mia(pending);
    expect(await guardedChildren(test.context, pending)).toEqual([]);
    const robin = await adult();
    const { child } = await mia(robin);
    await test.context.db
      .update(accounts)
      .set({ managed: false, email: `mia-${child}@example.org` })
      .where(eq(accounts.id, child));
    expect(await guardedChildren(test.context, robin)).toEqual([]);
  });
});

describe('what a guardian takes away', () => {
  it('signs a device out and removes a passkey, once each', async () => {
    const robin = await adult();
    const { child, session, passkey } = await mia(robin);
    expect(await signOutChildsDevice(test.context, robin, { child, session })).toEqual({
      ok: true,
    });
    expect(await left(child)).toEqual([0, 1]);
    expect(await removeChildsPasskey(test.context, robin, { child, passkey })).toEqual({
      ok: true,
    });
    expect(await left(child)).toEqual([0, 0]);
    // For its guardians, who hear of the passkey (ADR-0014 §2); signing out e-mails nobody.
    const mails = await test.context.db
      .select({ kind: accountEmails.kind })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, child));
    expect(mails).toEqual([{ kind: 'passkey-removed' }]);
    expect(await signOutChildsDevice(test.context, robin, { child, session })).toEqual(notFound);
    expect(await removeChildsPasskey(test.context, robin, { child, passkey })).toEqual(notFound);
  });

  it('refuses whoever isn’t their guardian, or has no two factors, and the child (TEST-4)', async () => {
    const [robin, pending] = [await adult(), await adult({ twoFactor: false })];
    const { child, session, passkey } = await mia(robin, pending);
    const other = await adult();
    await mia(other);
    for (const who of [other, pending, child]) {
      expect(await signOutChildsDevice(test.context, who, { child, session })).toEqual(notAllowed);
      expect(await removeChildsPasskey(test.context, who, { child, passkey })).toEqual(notAllowed);
    }
    expect(await left(child)).toEqual([1, 1]);
  });

  it('touches only that child’s own, so nobody else’s goes by its id', async () => {
    const robin = await adult();
    const { child } = await mia(robin);
    const stranger = await mia(await adult());
    const { session, passkey } = stranger;
    expect(await signOutChildsDevice(test.context, robin, { child, session })).toEqual(notFound);
    expect(await removeChildsPasskey(test.context, robin, { child, passkey })).toEqual(notFound);
    // Nor an adult's, their own included.
    const own = { child: robin, session };
    expect(await signOutChildsDevice(test.context, robin, own)).toEqual(notAllowed);
    expect(await left(stranger.child)).toEqual([1, 1]);
  });

  it('refuses what no page sends, and an account that is gone (CODE-12)', async () => {
    const robin = await adult();
    const { child } = await mia(robin);
    const gone = { child: crypto.randomUUID(), session: crypto.randomUUID() };
    expect(await signOutChildsDevice(test.context, robin, gone)).toEqual(notAllowed);
    expect(await signOutChildsDevice(test.context, robin, { child: 'mia' })).toEqual(notAllowed);
    expect(await signOutChildsDevice(test.context, robin, { child, session: 'x' })).toEqual(
      notFound,
    );
    expect(await removeChildsPasskey(test.context, robin, { child })).toEqual(notFound);
  });

  it('waits for a guardianship that ends meanwhile, and then refuses (TEST-10)', async () => {
    const { db } = test.context;
    const robin = await adult();
    const { child, session } = await mia(robin);
    let result: Promise<GuardedChangeResult> | undefined;
    await db.transaction(async (tx) => {
      await tx.select().from(accounts).where(eq(accounts.id, child)).for('update');
      result = signOutChildsDevice(test.context, robin, { child, session });
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
      await tx.delete(accountGuardians).where(eq(accountGuardians.childId, child));
    });
    expect(await result).toEqual(notAllowed);
    expect(await left(child)).toEqual([1, 1]);
  });
});

describe('deletionByGuardian (ADR-0033)', () => {
  /** Signed in here, not from another device, which would have to be confirmed first. */
  const signedIn = async (account: string) => {
    const { session } = await testSessionOf(test.context.auth, account);
    const own = eq(sessions.id, session.id);
    await test.context.db.update(sessions).set({ approved: false }).where(own);
    return session;
  };
  const input = { shownAs: 'former member', expected: '', shownAgain: 2 };

  it('takes the child’s devices along, and leaves the guardian signed in', async () => {
    const { db } = test.context;
    const robin = await adult();
    const session = await signedIn(robin);
    const { child } = await mia(robin);
    const deleting = await deletionByGuardian(test.context, session, child);
    expect(deleting.recentSignIn).toBe(true);
    expect(await deleteAccount(deleting, input)).toEqual({ ok: true });
    expect(await left(child)).toEqual([0, 0]);
    expect(await db.$count(accounts, eq(accounts.id, child))).toBe(0);
    expect(await db.$count(sessions, eq(sessions.id, session.id))).toBe(1);
  });

  it('changes nothing once the guardian’s own session has ended', async () => {
    const { db } = test.context;
    const robin = await adult();
    const session = await signedIn(robin);
    const { child } = await mia(robin);
    const deleting = await deletionByGuardian(test.context, session, child);
    await db.delete(sessions).where(eq(sessions.id, session.id));
    expect(await deleteAccount(deleting, input)).toEqual({ ok: false, error: 'signed-out' });
    expect(await left(child)).toEqual([1, 1]);
  });
});
