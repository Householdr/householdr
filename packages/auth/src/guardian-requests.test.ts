import {
  accountOf,
  askGuardians,
  correctBirthDate,
  createHousehold,
  deleteAccount,
  deleteExpiredGuardianRequests,
  guardianRequestsFor,
  withdrawRequest,
} from '@householdr/application';
import { lockWaits, managedTestAccount } from '@householdr/application/testing';
import {
  accountEmails,
  accountGuardians,
  accounts,
  guardianAnswers,
  guardianRequests,
  households as allHouseholds,
  inHousehold,
  members,
  passkeys,
  sessions,
  suspensions,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerRequest } from './guardian-requests';
import type { Session } from './sessions';
import { createTestAccount, testSessionOf, testSignInContext } from './testing';

// What the guardians of a child's managed account decide together (ADR-0033), on a real database
// (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

let next = 0;

interface Guardian {
  id: string;
  session: Session;
}

/** An adult with two factors, who signed in just now. */
const adult = async (): Promise<Guardian> => {
  const { auth, db } = test.context;
  const email = `guardian-${String(++next)}@example.org`;
  const id = await createTestAccount(auth, { email, password: 'correct horse' });
  await db.insert(passkeys).values({
    ...{ userId: id, publicKey: 'a-key-no-device-holds', credentialID: crypto.randomUUID() },
    ...{ counter: 0, deviceType: 'singleDevice', backedUp: false },
  });
  const { session } = await testSessionOf(auth, id);
  // Signed in here, not from another device, which would have to be confirmed first.
  await db.update(sessions).set({ approved: false }).where(eq(sessions.id, session.id));
  return { id, session };
};

/** Mia, guarded by Robin and Alex, and by Sam when there are three. */
const family = async (guardians: 2 | 3) => {
  const [robin, alex, sam] = [await adult(), await adult(), await adult()];
  const all = [robin, alex, sam].slice(0, guardians).map(({ id }) => id);
  return { child: await managedTestAccount(test.context.db, { guardians: all }), robin, alex, sam };
};

const ask = (
  guardian: Guardian,
  child: string,
  wish: Record<string, string> = { kind: 'account.delete' },
) =>
  askGuardians({ ...test.context, account: guardian.id, recentSignIn: true }, { child, ...wish });

const requestOf = async (child: string) => {
  const [row] = await test.context.db
    .select()
    .from(guardianRequests)
    .where(eq(guardianRequests.childId, child));
  return row ?? null;
};

/** Asks, and returns the request's id. */
const asked = async (...input: Parameters<typeof ask>) => {
  expect(await ask(...input)).toEqual({ ok: true });
  return (await requestOf(input[1]))?.id ?? '';
};

const answer = (guardian: Guardian, request: string, says: 'yes' | 'no' = 'yes') =>
  answerRequest(test.context, guardian.session, { request, answer: says });

const exists = async (account: string) =>
  (await test.context.db.$count(accounts, eq(accounts.id, account))) === 1;

const birthDateOf = async (account: string) => {
  const [row] = await test.context.db
    .select({ birthDate: accounts.birthDate })
    .from(accounts)
    .where(eq(accounts.id, account));
  return row?.birthDate;
};

const set = (account: string, values: Partial<typeof accounts.$inferInsert>) =>
  test.context.db.update(accounts).set(values).where(eq(accounts.id, account));

/** As after getting back in with a recovery code an hour before the tests' clock (ADR-0030 §2). */
const recovering = {
  recoveredAt: new Date('2026-10-08T07:00:00Z'),
  waitsUntil: new Date('2026-10-15T07:00:00Z'),
};
const recovered = { recoveredAt: null, waitsUntil: null };
const recover = (account: string) => set(account, recovering);
const suspend = (accountId: string) =>
  test.context.db.insert(suspensions).values({
    ...{ accountId, reason: 'taken-over', caseNumber: '2026-1' },
    suspendedAt: new Date('2026-10-08T07:00:00Z'),
  });
const lift = (account: string) =>
  test.context.db.delete(suspensions).where(eq(suspensions.accountId, account));

const deleted = { ok: true, done: 'account.delete' };
const waits = { ok: true, done: 'waiting' };
const notFound = { ok: false, error: 'not-found' };
const notAllowed = { ok: false, error: 'not-allowed' };

describe('at the same moment (TEST-10)', () => {
  /** Holds the request until all `changes` wait for it, in that order; returns what came of them. */
  const queued = async (request: string, changes: (() => Promise<unknown>)[]) => {
    const { db } = test.context;
    const results: Promise<unknown>[] = [];
    await db.transaction(async (tx) => {
      await tx
        .select()
        .from(guardianRequests)
        .where(eq(guardianRequests.id, request))
        .for('update');
      for (const [index, change] of changes.entries()) {
        results.push(change());
        await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(index + 1);
      }
    });
    return Promise.all(results);
  };

  /** Has Alex agree, and changes who guards `child` before that is carried out. */
  const meanwhile = async (
    { child, alex }: { child: string; alex: Guardian },
    request: string,
    change: (
      tx: Parameters<Parameters<typeof test.context.db.transaction>[0]>[0],
    ) => Promise<unknown>,
  ) => {
    const { db } = test.context;
    let answering: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      // Whatever changes who guards an account holds it.
      await tx.select().from(accounts).where(eq(accounts.id, child)).for('update');
      answering = answer(alex, request);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
      await change(tx);
    });
    return answering;
  };

  it('carries it out once for two last answers', async () => {
    const { child, robin, alex, sam } = await family(3);
    const request = await asked(robin, child);
    const results = await queued(request, [
      () => answer(alex, request),
      () => answer(sam, request),
    ]);
    expect(results).toContainEqual(deleted);
    // The other one was still waiting, or found it done, or did it as well, all of it being gone.
    for (const result of results) expect([deleted, waits, notFound]).toContainEqual(result);
    expect(await exists(child)).toBe(false);
  });

  it('changes nothing when it is withdrawn before the last answer', async () => {
    const { child, robin, alex } = await family(2);
    const request = await asked(robin, child);
    const results = await queued(request, [
      () => withdrawRequest(test.context, robin.id, { request }),
      () => answer(alex, request),
    ]);
    expect(results).toEqual([true, notFound]);
    expect(await exists(child)).toBe(true);
    expect(await requestOf(child)).toBeNull();
  });

  it('changes nothing when someone who agreed takes it back before the last answer', async () => {
    const { child, robin, alex, sam } = await family(3);
    const request = await asked(robin, child);
    expect(await answer(alex, request)).toEqual(waits);
    const results = await queued(request, [
      () => answer(alex, request, 'no'),
      () => answer(sam, request),
    ]);
    expect(results).toEqual([{ ok: true, done: 'refused' }, notFound]);
    expect(await exists(child)).toBe(true);
  });

  it('waits for a guardian who joins as the last one answers', async () => {
    const all = await family(2);
    const { child, robin, sam } = all;
    const request = await asked(robin, child);
    const result = await meanwhile(all, request, (tx) =>
      tx.insert(accountGuardians).values({ childId: child, guardianId: sam.id }),
    );
    expect(result).toEqual(waits);
    expect(await exists(child)).toBe(true);
    expect(await answer(sam, request)).toEqual(deleted);
  });

  it('lapses when whoever asked is no guardian any more as the last one answers', async () => {
    const all = await family(2);
    const { child, robin } = all;
    const request = await asked(robin, child);
    const result = await meanwhile(all, request, (tx) =>
      tx.delete(accountGuardians).where(eq(accountGuardians.guardianId, robin.id)),
    );
    expect(result).toEqual({ ok: false, error: 'lapsed' });
    expect(await exists(child)).toBe(true);
    expect(await requestOf(child)).toBeNull();
  });

  it('makes one request of two', async () => {
    const { child, robin, alex } = await family(2);
    const results = await Promise.all([ask(robin, child), ask(alex, child)]);
    expect(results).toContainEqual({ ok: true });
    expect(results).toContainEqual({ ok: false, error: 'asked-already' });
  });
});

describe('askGuardians', () => {
  it('asks every other guardian by e-mail, and shows each what it is', async () => {
    const { db, clock } = test.context;
    const { child, robin, alex, sam } = await family(3);
    const request = await asked(robin, child);
    const mailed = async ({ id }: Guardian) =>
      (
        await db
          .select({ kind: accountEmails.kind })
          .from(accountEmails)
          .where(eq(accountEmails.accountId, id))
      ).map(({ kind }) => kind);
    expect(await mailed(alex)).toEqual(['guardians-asked']);
    expect(await mailed(sam)).toEqual(['guardians-asked']);
    expect(await mailed(robin)).toEqual([]);
    const shown = {
      ...{ id: request, child: 'Mia', kind: 'account.delete', birthDate: null },
      until: clock.now().add({ hours: 168 }),
    };
    const seen = (guardian: Guardian) => guardianRequestsFor(test.context, guardian.id);
    expect(await seen(robin)).toEqual([{ ...shown, own: true, agreed: true }]);
    expect(await seen(alex)).toEqual([{ ...shown, own: false, agreed: false }]);
    await answer(alex, request);
    expect(await seen(alex)).toEqual([{ ...shown, own: false, agreed: true }]);
    expect(await seen(sam)).toEqual([{ ...shown, own: false, agreed: false }]);
    // Nobody who doesn't guard Mia, the child included.
    expect(await seen(await adult())).toEqual([]);
    expect(await guardianRequestsFor(test.context, child)).toEqual([]);
  });

  it('refuses whoever couldn’t do it themself, or has nobody to ask (TEST-4)', async () => {
    const { db } = test.context;
    const { child, robin, alex } = await family(2);
    const stranger = await adult();
    await managedTestAccount(db, { guardians: [stranger.id] });
    expect(await ask(stranger, child)).toEqual(notAllowed);
    expect(await ask({ ...robin, id: child }, child)).toEqual(notAllowed);
    // About an adult, or nobody.
    expect(await ask(robin, alex.id)).toEqual(notAllowed);
    expect(await ask(robin, crypto.randomUUID())).toEqual(notAllowed);
    expect(await ask(robin, 'mia')).toEqual({ ok: false, error: 'invalid' });
    await set(robin.id, recovering);
    expect(await ask(robin, child)).toEqual(notAllowed);
    await set(robin.id, recovered);
    await suspend(child);
    expect(await ask(robin, child)).toEqual({ ok: false, error: 'suspended' });
    await lift(child);
    await db.delete(passkeys).where(eq(passkeys.userId, alex.id));
    expect(await ask(alex, child)).toEqual(notAllowed);
    await db.delete(accountGuardians).where(eq(accountGuardians.guardianId, alex.id));
    expect(await ask(robin, child)).toEqual({ ok: false, error: 'alone' });
    expect(await requestOf(child)).toBeNull();
  });

  it('needs a recent sign-in, as agreeing does, but not to refuse', async () => {
    const { db } = test.context;
    const { child, robin, alex } = await family(2);
    const notRecent = { ok: false, error: 'not-recent' };
    const context = { ...test.context, account: robin.id, recentSignIn: false };
    expect(await askGuardians(context, { kind: 'account.delete', child })).toEqual(notRecent);
    const request = await asked(robin, child);
    await db.update(sessions).set({ approved: true }).where(eq(sessions.id, alex.session.id));
    expect(await answer(alex, request)).toEqual(notRecent);
    expect(await db.$count(guardianAnswers, eq(guardianAnswers.requestId, request))).toBe(0);
    expect(await answer(alex, request, 'no')).toEqual({ ok: true, done: 'refused' });
  });

  it('asks one thing at a time, and at most 3 a day, whatever is withdrawn (SEC-9)', async () => {
    const { child, robin, alex } = await family(2);
    for (let time = 1; time <= 3; time += 1) {
      const request = await asked(robin, child);
      expect(await withdrawRequest(test.context, robin.id, { request })).toBe(true);
    }
    expect(await ask(robin, child)).toEqual({ ok: false, error: 'later' });
    await asked(alex, child);
    expect(await ask(alex, child)).toEqual({ ok: false, error: 'asked-already' });
  });

  it('takes a new request in the place of one nobody answered in time', async () => {
    const { db, clock } = test.context;
    const { child, robin, alex } = await family(2);
    const request = await asked(robin, child);
    await db
      .update(guardianRequests)
      .set({ expiresAt: new Date(clock.now().epochMilliseconds) })
      .where(eq(guardianRequests.id, request));
    expect(await guardianRequestsFor(test.context, alex.id)).toEqual([]);
    expect(await answer(alex, request)).toEqual(notFound);
    expect(await asked(alex, child)).not.toBe(request);
  });

  it('keeps nothing of one nobody answered in 7 days (ADR-0012 §5)', async () => {
    const { db, clock } = test.context;
    const [over, open] = [await family(2), await family(2)];
    await asked(over.robin, over.child);
    await asked(open.robin, open.child);
    await db
      .update(guardianRequests)
      .set({ expiresAt: new Date(clock.now().epochMilliseconds) })
      .where(eq(guardianRequests.childId, over.child));
    expect(await deleteExpiredGuardianRequests(test.context)).toBe(1);
    expect(await requestOf(over.child)).toBeNull();
    expect(await requestOf(open.child)).not.toBeNull();
  });
});

describe('answerRequest', () => {
  it('waits for everyone, and then does it as whoever asked', async () => {
    const { db } = test.context;
    const { child, robin, alex, sam } = await family(3);
    const request = await asked(robin, child);
    expect(await answer(alex, request)).toEqual(waits);
    // Agreeing twice counts once.
    expect(await answer(alex, request)).toEqual(waits);
    expect(await exists(child)).toBe(true);
    expect(await answer(sam, request)).toEqual(deleted);
    expect(await exists(child)).toBe(false);
    expect(await requestOf(child)).toBeNull();
    for (const { session } of [robin, alex, sam]) {
      expect(await db.$count(sessions, eq(sessions.id, session.id))).toBe(1);
    }
  });

  it('is for the other guardians, with the powers of one (TEST-4)', async () => {
    const { child, robin, alex } = await family(2);
    const request = await asked(robin, child);
    const stranger = await adult();
    await managedTestAccount(test.context.db, { guardians: [stranger.id] });
    const { session } = await testSessionOf(test.context.auth, child);
    for (const who of [robin, stranger, { id: child, session }]) {
      expect(await answer(who, request)).toEqual(notFound);
      expect(await answer(who, request, 'no')).toEqual(notFound);
    }
    expect(await withdrawRequest(test.context, alex.id, { request })).toBe(false);
    expect(await withdrawRequest(test.context, robin.id, { request: 'x' })).toBe(false);
    await set(alex.id, recovering);
    expect(await answer(alex, request)).toEqual(notFound);
    expect(await answer(alex, request, 'no')).toEqual(notFound);
    expect(await guardianRequestsFor(test.context, alex.id)).toEqual([]);
    expect(await exists(child)).toBe(true);
    expect((await requestOf(child))?.id).toBe(request);
  });

  it.each([
    ['is suspended', suspend],
    ['got back in with a recovery code', recover],
  ])('lapses when whoever asked %s by then', async (_, happens) => {
    const { child, robin, alex } = await family(2);
    const request = await asked(robin, child);
    await happens(robin.id);
    expect(await answer(alex, request)).toEqual({ ok: false, error: 'lapsed' });
    expect(await exists(child)).toBe(true);
    expect(await requestOf(child)).toBeNull();
  });

  it.each([
    ['is suspended', suspend],
    ['got back in with a recovery code', recover],
  ])('doesn’t count the “yes” of someone who %s since', async (_, happens) => {
    const { child, robin, alex, sam } = await family(3);
    const request = await asked(robin, child);
    await answer(alex, request);
    await happens(alex.id);
    expect(await answer(sam, request)).toEqual(waits);
    expect(await exists(child)).toBe(true);
  });

  it('goes with whoever asked, and is carried out by nobody’s deletion', async () => {
    const { db } = test.context;
    const first = await family(2);
    await asked(first.robin, first.child);
    await db.delete(accounts).where(eq(accounts.id, first.robin.id));
    expect(await requestOf(first.child)).toBeNull();

    const { child, robin, alex, sam } = await family(3);
    const request = await asked(robin, child);
    await answer(alex, request);
    await db.delete(accounts).where(eq(accounts.id, sam.id));
    expect(await exists(child)).toBe(true);
    // Everyone left agreed, so whoever did can say so again to carry it out.
    expect(await guardianRequestsFor(test.context, alex.id)).toMatchObject([{ agreed: false }]);
    expect(await answer(alex, request)).toEqual(deleted);
  });
});

describe('correctBirthDate', () => {
  const kind = 'account.birth-date';
  const correct = (guardian: string, child: string, birthDate: string, recentSignIn = true) =>
    correctBirthDate({ ...test.context, guardian, recentSignIn }, { child, birthDate });

  /** A household `head` founds, with the profile of `child`, whose account is linked to it. */
  const householdWith = async (head: string, child: string) => {
    const { db } = test.context;
    const created = await createHousehold(
      { db, actor: { account: head, twoFactor: true }, account: await accountOf(db, head) },
      {
        ...{ name: 'Oak Road', headName: 'Head', country: 'BE', timeZone: 'Europe/Brussels' },
        ...{ language: 'en', weekStartDay: 1, adult: true },
      },
    );
    if (!created.ok) throw new Error('No household');
    const { householdId } = created;
    await inHousehold(db, householdId, (tx) =>
      tx.insert(members).values({
        ...{ householdId, name: 'Mia', role: 'child', accountId: child },
        birthDate: '2014-03-02',
      }),
    );
    return householdId;
  };

  it('changes the account and every profile linked to it, once every guardian agreed', async () => {
    const { child, robin, alex } = await family(2);
    const { db } = test.context;
    const households = [await householdWith(robin.id, child), await householdWith(alex.id, child)];
    // A closed one too, as a head can still restore it (ADR-0012 §6).
    const closed = households[1] ?? '';
    const setClosed = (closedAt: Date | null) =>
      inHousehold(db, closed, (tx) => tx.update(allHouseholds).set({ closedAt }));
    await setClosed(new Date('2026-10-07T08:00:00Z'));
    expect(await correct(robin.id, child, '2013-03-02')).toEqual({ ok: false, error: 'guarded' });
    const request = await asked(robin, child, { kind, birthDate: '2013-03-02' });
    expect(await answer(alex, request)).toEqual({ ok: true, done: kind });
    expect(await birthDateOf(child)).toBe('2013-03-02');
    await setClosed(null);
    for (const id of households) {
      const kept = await inHousehold(db, id, (tx) =>
        tx
          .select({ birthDate: members.birthDate, version: members.version })
          .from(members)
          .where(eq(members.accountId, child)),
      );
      expect(kept).toEqual([{ birthDate: '2013-03-02', version: 2 }]);
    }
    expect(await requestOf(child)).toBeNull();
  });

  it('is done at once by a sole guardian, and by nobody else (TEST-4)', async () => {
    const [robin, stranger] = [await adult(), await adult()];
    const child = await managedTestAccount(test.context.db, { guardians: [robin.id] });
    expect(await correct(stranger.id, child, '2013-03-02')).toEqual(notAllowed);
    expect(await correct(child, child, '2013-03-02')).toEqual(notAllowed);
    await set(robin.id, recovering);
    expect(await correct(robin.id, child, '2013-03-02')).toEqual(notAllowed);
    await set(robin.id, recovered);
    await suspend(child);
    expect(await correct(robin.id, child, '2013-03-02')).toEqual({ ok: false, error: 'suspended' });
    await lift(child);
    const old = await correct(robin.id, child, '2013-03-02', false);
    expect(old).toEqual({ ok: false, error: 'not-recent' });
    expect(await birthDateOf(child)).toBe('2014-03-02');
    expect(await correct(robin.id, child, '2013-03-02')).toEqual({ ok: true });
    expect(await birthDateOf(child)).toBe('2013-03-02');
  });

  it('takes no day to come, nor one that makes them 18 or older', async () => {
    const { child, robin } = await family(2);
    const alone = await managedTestAccount(test.context.db, { guardians: [robin.id] });
    const invalid = { ok: false, error: 'invalid' };
    for (const birthDate of ['2026-10-09', '2008-10-08', '2013-02-30', '']) {
      expect(await correct(robin.id, alone, birthDate)).toEqual(invalid);
      expect(await ask(robin, child, { kind, birthDate })).toEqual(invalid);
    }
    expect(await correct(robin.id, alone, '2008-10-09')).toEqual({ ok: true });
  });

  it('is no leave to delete the account', async () => {
    const { child, robin, alex } = await family(2);
    const request = await asked(robin, child, { kind, birthDate: '2013-03-02' });
    await test.context.db
      .insert(guardianAnswers)
      .values({ requestId: request, guardianId: alex.id });
    const deleting = {
      ...{ ...test.context, account: child, guardian: robin.id, request, recentSignIn: true },
      holdAccount: () => Promise.resolve('held' as const),
    };
    const input = { shownAs: 'former member', expected: '', shownAgain: 2 };
    expect(await deleteAccount(deleting, input)).toEqual(notAllowed);
    expect(await exists(child)).toBe(true);
  });
});
