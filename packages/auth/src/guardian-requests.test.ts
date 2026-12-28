import {
  accountOf,
  askGuardians,
  askToDeleteProfile,
  correctAsAgreed,
  correctBirthDate,
  correctProfile,
  createHousehold,
  deleteAccount,
  deleteExpiredGuardianRequests,
  deleteProfile,
  guardianRequestsFor,
  membership,
  removeMember,
  withdrawRequest,
} from '@householdr/application';
import {
  lockWaits,
  managedTestAccount,
  settableFlags,
  startWithTask,
} from '@householdr/application/testing';
import {
  accountEmails,
  accountGuardians,
  accounts,
  assignments,
  guardianAnswers,
  guardianRequests,
  households as allHouseholds,
  inHousehold,
  members,
  passkeys,
  plans,
  profileGuardians,
  sessions,
  suspensions,
  taskConstraints,
  tasks,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerRequest } from './guardian-requests';
import type { Session } from './sessions';
import {
  createTestAccount,
  passkeyInsteadOfPassword,
  testSessionOf,
  testSignInContext,
} from './testing';

// What the guardians of a child decide together (ADR-0029, ADR-0033), on a real database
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
  await passkeyInsteadOfPassword(test.context, id);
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

/** The id of a household `head` founds. */
const householdOf = async (head: string) => {
  const { db } = test.context;
  const created = await createHousehold(
    { db, actor: { account: head, twoFactor: true }, account: await accountOf(db, head) },
    {
      ...{ name: 'Oak Road', headName: 'Head', country: 'BE', timeZone: 'Europe/Brussels' },
      ...{ language: 'en', weekStartDay: 1, adult: true },
    },
  );
  if (!created.ok) throw new Error('No household');
  return created.householdId;
};

/** Deletes the account of `guardian`, as they do themself. */
const deleteOwn = async ({ id }: Guardian) => {
  const deleting = {
    ...{ ...test.context, account: id, recentSignIn: true },
    holdAccount: () => Promise.resolve('held' as const),
  };
  const input = { shownAs: 'former member', expected: '', shownAgain: 2 };
  expect(await deleteAccount(deleting, input)).toEqual({ ok: true });
};

const deleted = { ok: true, done: 'account.delete' };
const none = { requests: [], held: false };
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
      ...{ name: null, household: null, oldBirthDate: null, adult: false },
      until: clock.now().add({ hours: 168 }),
      takingOver: false,
    };
    const seen = async ({ id }: Guardian) => (await guardianRequestsFor(test.context, id)).requests;
    expect(await seen(robin)).toEqual([{ ...shown, own: true, agreed: true }]);
    expect(await seen(alex)).toEqual([{ ...shown, own: false, agreed: false }]);
    await answer(alex, request);
    expect(await seen(alex)).toEqual([{ ...shown, own: false, agreed: true }]);
    expect(await seen(sam)).toEqual([{ ...shown, own: false, agreed: false }]);
    // Nobody who doesn't guard Mia, the child included.
    expect(await seen(await adult())).toEqual([]);
    expect(await guardianRequestsFor(test.context, child)).toEqual(none);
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
    expect(await guardianRequestsFor(test.context, alex.id)).toEqual(none);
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
    expect(await guardianRequestsFor(test.context, alex.id)).toEqual({ requests: [], held: true });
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

  it('ends when the only other guardian deletes their account, as when they step down', async () => {
    const two = await family(2);
    await asked(two.robin, two.child);
    await deleteOwn(two.alex);
    expect(await requestOf(two.child)).toBeNull();
    // With a third, who still has to answer, it stays.
    const three = await family(3);
    const request = await asked(three.robin, three.child);
    await deleteOwn(three.alex);
    expect(await answer(three.sam, request)).toEqual(deleted);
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
    expect((await guardianRequestsFor(test.context, alex.id)).requests).toMatchObject([
      { agreed: false },
    ]);
    expect(await answer(alex, request)).toEqual(deleted);
  });
});

describe('correctBirthDate', () => {
  const kind = 'account.birth-date';
  const correct = (guardian: string, child: string, birthDate: string, recentSignIn = true) =>
    correctBirthDate({ ...test.context, guardian, recentSignIn }, { child, birthDate });

  /** A household `head` founds, with the profile of `child`, whose account is linked to it. */
  const householdWith = async (head: string, child: string) => {
    const householdId = await householdOf(head);
    await inHousehold(test.context.db, householdId, (tx) =>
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

describe('a child’s profile (ADR-0029)', () => {
  /**
   * Oak Road, which Robin heads, with the profile of Kim. Alex guards Kim and isn't in it, and so do
   * the others of `guards`; Sam is a head there too.
   */
  const home = async ({ guards = [] }: { guards?: ('robin' | 'sam')[] } = {}) => {
    const { db } = test.context;
    const [robin, alex, sam] = [await adult(), await adult(), await adult()];
    const householdId = await householdOf(robin.id);
    const kim = await inHousehold(db, householdId, async (tx) => {
      await tx
        .insert(members)
        .values({ householdId, name: 'Sam', role: 'head', accountId: sam.id, hadAccount: true });
      const [child] = await tx
        .insert(members)
        .values({ householdId, name: 'Kim', role: 'child', birthDate: '2014-03-02' })
        .returning({ id: members.id });
      if (!child) throw new Error('No Kim');
      const everyone = [alex, ...guards.map((name) => ({ robin, sam })[name])];
      await tx
        .insert(profileGuardians)
        .values(everyone.map(({ id }) => ({ householdId, memberId: child.id, accountId: id })));
      return child.id;
    });
    return { householdId, kim, robin, alex, sam };
  };
  type Home = Awaited<ReturnType<typeof home>>;

  /** What `who` does in the household, as the member they are there now. */
  const inIt = async ({ householdId }: Home, who: Guardian, recentSignIn = true) => {
    const member = await membership(test.context, who.id, householdId);
    if (!member) throw new Error('Not a member');
    const asks = { ...test.context, account: who.id };
    return { ...test.context, householdId, member, recentSignIn, asks };
  };
  const consentText = { text: 'I consent.', language: 'en' };
  const correction = { name: 'Kim', role: 'child', birthDate: '2014-03-02', consent: false };

  const profileOf = async ({ householdId, kim }: Home) => {
    const [row] = await inHousehold(test.context.db, householdId, (tx) =>
      tx
        .select({ name: members.name, role: members.role, birthDate: members.birthDate })
        .from(members)
        .where(eq(members.id, kim)),
    );
    return row ?? null;
  };
  const guardsOf = ({ householdId, kim }: Home) =>
    inHousehold(test.context.db, householdId, (tx) =>
      tx.$count(profileGuardians, eq(profileGuardians.memberId, kim)),
    );
  const requestAbout = async ({ kim }: Home) => {
    const [row] = await test.context.db
      .select({ id: guardianRequests.id })
      .from(guardianRequests)
      .where(eq(guardianRequests.memberId, kim));
    return row?.id ?? null;
  };
  const askToCorrect = async (h: Home, who: Guardian, to: Partial<typeof correction>) =>
    correctProfile(
      { ...(await inIt(h, who)), consentText },
      { member: h.kim, ...correction, ...to, version: 1 },
    );
  const askToDelete = async (h: Home, who: Guardian, recentSignIn = true) =>
    askToDeleteProfile(await inIt(h, who, recentSignIn), { member: h.kim });
  /** Asks to call Kim Kimi, and returns the request's id. */
  const toRename = async (h: Home) => {
    expect(await askToCorrect(h, h.robin, { name: 'Kimi' })).toEqual({ ok: true, asked: true });
    return (await requestAbout(h)) ?? '';
  };
  const kim = { name: 'Kim', role: 'child', birthDate: '2014-03-02' };
  const corrected = { ok: true, done: 'profile.correct' };
  const lapsed = { ok: false, error: 'lapsed' };

  it('is corrected as a head asks, once every guardian agreed', async () => {
    const h = await home({ guards: ['sam'] });
    const { robin, alex, sam } = h;
    // Robin guards nobody, so both others decide.
    const to = { name: 'Kimi', birthDate: '2013-03-02' };
    expect(await askToCorrect(h, robin, to)).toEqual({ ok: true, asked: true });
    const request = (await requestAbout(h)) ?? '';
    const shown = {
      ...{ id: request, child: 'Kim', kind: 'profile.correct', ...to, adult: false },
      oldBirthDate: '2014-03-02',
      until: test.context.clock.now().add({ hours: 168 }),
      takingOver: false,
    };
    const seen = async ({ id }: Guardian) => (await guardianRequestsFor(test.context, id)).requests;
    // Named to its members only, as Alex isn't in it (ADR-0018 §6).
    const [here, elsewhere] = [{ household: 'Oak Road' }, { household: null }];
    expect(await seen(robin)).toEqual([{ ...shown, ...here, own: true, agreed: true }]);
    expect(await seen(sam)).toEqual([{ ...shown, ...here, own: false, agreed: false }]);
    expect(await seen(alex)).toEqual([{ ...shown, ...elsewhere, own: false, agreed: false }]);
    expect(await seen(await adult())).toEqual([]);
    // Correcting takes no recent sign-in, and neither does agreeing to it.
    await test.context.db
      .update(sessions)
      .set({ approved: true })
      .where(eq(sessions.id, alex.session.id));
    expect(await answer(alex, request)).toEqual(waits);
    expect(await profileOf(h)).toEqual(kim);
    expect(await answer(sam, request)).toEqual(corrected);
    expect(await profileOf(h)).toEqual({ ...kim, ...to });
    expect(await requestAbout(h)).toBeNull();
  });

  it('becomes an adult’s with a birth date of 18 or older, which ends the guardianship', async () => {
    const h = await home();
    expect(await askToCorrect(h, h.robin, { birthDate: '2008-10-08' })).toEqual({
      ...{ ok: true, asked: true },
    });
    const request = (await requestAbout(h)) ?? '';
    expect((await guardianRequestsFor(test.context, h.alex.id)).requests).toMatchObject([
      { name: null, birthDate: '2008-10-08', adult: true },
    ]);
    expect(await answer(h.alex, request)).toEqual(corrected);
    expect(await profileOf(h)).toEqual({ name: 'Kim', role: 'adult', birthDate: null });
    expect(await guardsOf(h)).toBe(0);
  });

  it('is deleted once every guardian agreed, with a recent sign-in from each', async () => {
    const h = await home();
    const notRecent = { ok: false, error: 'not-recent' };
    expect(await askToDelete(h, h.robin, false)).toEqual(notRecent);
    expect(await askToDelete(h, h.robin)).toEqual({ ok: true });
    const request = (await requestAbout(h)) ?? '';
    const approved = (value: boolean) =>
      test.context.db
        .update(sessions)
        .set({ approved: value })
        .where(eq(sessions.id, h.alex.session.id));
    await approved(true);
    expect(await answer(h.alex, request)).toEqual(notRecent);
    await approved(false);
    expect(await answer(h.alex, request)).toEqual({ ok: true, done: 'profile.delete' });
    expect(await profileOf(h)).toBeNull();
    expect(await requestAbout(h)).toBeNull();
  });

  it('leaves its tasks to a head who then lives alone, whatever their rules (ADR-0036 §2)', async () => {
    const { db } = test.context;
    const h = await home();
    const { householdId } = h;
    await deleteOwn(h.sam);
    expect(await startWithTask(await inIt(h, h.robin), 'now')).toMatchObject({ ok: true });
    const robin = (await inIt(h, h.robin)).member.id;
    // Kim's, and never for Robin.
    await inHousehold(db, householdId, async (tx) => {
      const [task] = await tx.select({ id: tasks.id }).from(tasks);
      if (!task) throw new Error('No task');
      const never = { taskId: task.id, memberId: robin, constraint: 'excluded' as const };
      await tx.insert(taskConstraints).values({ householdId, ...never });
      await tx.update(assignments).set({ memberId: h.kim });
      await tx.update(plans).set({ status: 'published', publishedAt: new Date() });
    });
    expect(await askToDelete(h, h.robin)).toEqual({ ok: true });
    const flags = settableFlags({ 'household-of-one': true });
    const agreed = { request: await requestAbout(h), answer: 'yes' };
    expect(await answerRequest({ ...test.context, flags }, h.alex.session, agreed)).toEqual({
      ...{ ok: true, done: 'profile.delete' },
    });
    const whose = await inHousehold(db, householdId, (tx) =>
      tx.select({ member: assignments.memberId }).from(assignments),
    );
    expect(whose).toEqual([{ member: robin }]);
  });

  it('is asked by a head only, one thing at a time, and answered by who has a say (TEST-4)', async () => {
    const h = await home({ guards: ['robin'] });
    const { householdId, robin, alex, sam } = h;
    const { db } = test.context;
    const other = await home();
    // A head of another household finds nobody there.
    const elsewhere = { ...(await inIt(other, other.robin)), consentText };
    expect(await askToDeleteProfile(elsewhere, { member: h.kim })).toEqual(notFound);
    expect(await correctProfile(elsewhere, { member: h.kim, ...correction, version: 1 })).toEqual(
      notFound,
    );
    const change = (role: 'head' | 'adult') =>
      inHousehold(db, householdId, (tx) =>
        tx.update(members).set({ role }).where(eq(members.accountId, sam.id)),
      );
    await change('adult');
    expect(await askToDelete(h, sam)).toEqual(notAllowed);
    expect(await askToCorrect(h, sam, { name: 'Kimi' })).toEqual(notAllowed);
    await change('head');
    const request = await toRename(h);
    const already = { ok: false, error: 'asked-already' };
    expect(await askToDelete(h, sam)).toEqual(already);
    expect(await askToCorrect(h, sam, { name: 'Kimmy' })).toEqual(already);
    // Neither who asked, nor a head who guards nobody, nor the other household's guardian.
    for (const nobody of [robin, sam, other.alex]) {
      expect(await answer(nobody, request)).toEqual(notFound);
    }
    await recover(alex.id);
    expect(await answer(alex, request)).toEqual(notFound);
    expect(await guardianRequestsFor(test.context, alex.id)).toEqual({ requests: [], held: true });
    await set(alex.id, recovered);
    expect(await answer(alex, request, 'no')).toEqual({ ok: true, done: 'refused' });
    expect(await profileOf(h)).toEqual(kim);
    // Where nobody else has a say, there is nobody to ask.
    await inHousehold(db, householdId, (tx) =>
      tx.delete(profileGuardians).where(eq(profileGuardians.accountId, alex.id)),
    );
    expect(await askToDelete(h, robin)).toEqual({ ok: false, error: 'alone' });
  });

  it.each<[string, (h: Home) => Promise<unknown>]>([
    [
      'is no head any more',
      ({ householdId, robin }) =>
        inHousehold(test.context.db, householdId, (tx) =>
          tx.update(members).set({ role: 'adult' }).where(eq(members.accountId, robin.id)),
        ),
    ],
    ['is suspended', ({ robin }) => suspend(robin.id)],
    ['got back in with a recovery code', ({ robin }) => recover(robin.id)],
    [
      'can’t open the household, which closed',
      ({ householdId }) =>
        inHousehold(test.context.db, householdId, (tx) =>
          tx.update(allHouseholds).set({ closedAt: new Date('2026-10-08T07:30:00Z') }),
        ),
    ],
  ])('stays as it is when whoever asked %s', async (_, happens) => {
    const h = await home();
    const request = await toRename(h);
    await happens(h);
    expect(await answer(h.alex, request)).toEqual(lapsed);
    expect(await profileOf(h)).toEqual(kim);
    expect(await requestAbout(h)).toBeNull();
  });

  it('doesn’t count the “yes” of someone who got back in with a recovery code since', async () => {
    const h = await home({ guards: ['sam'] });
    const request = await toRename(h);
    expect(await answer(h.alex, request)).toEqual(waits);
    await recover(h.alex.id);
    expect(await answer(h.sam, request)).toEqual(waits);
    expect(await profileOf(h)).toEqual(kim);
  });

  it('isn’t asked about any more once the child or whoever asked leaves', async () => {
    for (const leaver of ['kim', 'robin'] as const) {
      const h = await home();
      await toRename(h);
      const [member] = await inHousehold(test.context.db, h.householdId, (tx) =>
        tx.select({ id: members.id }).from(members).where(eq(members.accountId, h.robin.id)),
      );
      // A head removes nobody who is a head, so Robin stepped down first.
      await inHousehold(test.context.db, h.householdId, (tx) =>
        tx.update(members).set({ role: 'adult' }).where(eq(members.accountId, h.robin.id)),
      );
      const id = leaver === 'kim' ? h.kim : member?.id;
      expect(await removeMember(await inIt(h, h.sam), { member: id })).toMatchObject({ ok: true });
      expect(await requestAbout(h)).toBeNull();
    }
  });

  it('isn’t asked about any more once nobody is left to answer, as an account is deleted', async () => {
    const alone = await home();
    await toRename(alone);
    await deleteOwn(alone.alex);
    expect(await requestAbout(alone)).toBeNull();
    // Sam still has to answer.
    const h = await home({ guards: ['sam'] });
    const request = await toRename(h);
    await deleteOwn(h.alex);
    expect(await answer(h.sam, request)).toEqual(corrected);
  });

  it('is no leave to delete it when it is asked to be corrected', async () => {
    const h = await home();
    const request = await toRename(h);
    await test.context.db
      .insert(guardianAnswers)
      .values({ requestId: request, guardianId: h.alex.id });
    const deleting = { ...(await inIt(h, h.robin)), request };
    expect(await deleteProfile(deleting, { member: h.kim })).toEqual(notAllowed);
    const other = { member: h.kim, name: 'Kimmy', birthDate: '2014-03-02' };
    expect(await correctAsAgreed(deleting, other)).toEqual(notAllowed);
    expect(await profileOf(h)).toEqual(kim);
  });

  describe('at the same moment (TEST-10)', () => {
    /** Lets Alex agree while the household is held, and does `change` before it goes on. */
    const meanwhile = async (h: Home, request: string, change: () => Promise<unknown>) => {
      const { db } = test.context;
      const results = await inHousehold(db, h.householdId, async (tx) => {
        await tx.select().from(allHouseholds).for('update');
        const answering = answer(h.alex, request);
        await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
        await change();
        return [answering];
      });
      return results[0];
    };

    it('is corrected once for two last answers', async () => {
      const h = await home({ guards: ['sam'] });
      const request = await toRename(h);
      const results = await Promise.all([answer(h.alex, request), answer(h.sam, request)]);
      expect(results).toContainEqual(corrected);
      for (const result of results) expect([corrected, waits, notFound]).toContainEqual(result);
      expect(await profileOf(h)).toEqual({ ...kim, name: 'Kimi' });
    });

    it('stays as it is when the request is withdrawn before it is carried out', async () => {
      const h = await home();
      const request = await toRename(h);
      const result = await meanwhile(h, request, () =>
        withdrawRequest(test.context, h.robin.id, { request }),
      );
      expect(result).toEqual(notFound);
      expect(await profileOf(h)).toEqual(kim);
    });

    it('waits for a guardian who joins as the last one answers', async () => {
      const h = await home();
      const request = await toRename(h);
      const result = await meanwhile(h, request, () =>
        inHousehold(test.context.db, h.householdId, (tx) =>
          tx.insert(profileGuardians).values({
            ...{ householdId: h.householdId, memberId: h.kim, accountId: h.sam.id },
          }),
        ),
      );
      expect(result).toEqual(waits);
      expect(await profileOf(h)).toEqual(kim);
      expect(await answer(h.sam, request)).toEqual(corrected);
    });
  });
});
