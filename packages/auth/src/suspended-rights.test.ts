import { closePausedHousehold, createHousehold } from '@householdr/application';
import { lockWaits, managedTestAccount } from '@householdr/application/testing';
import {
  accountEmails,
  accountGuardians,
  accounts,
  dataExports,
  households,
  inHousehold,
  members,
  notifications,
  plans,
  profileGuardians,
  suspensions,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deleteByOperator, exportByOperator, leaveForSuspended } from './suspended-rights';
import { liftSuspension, suspendAccount } from './suspension';
import { addTestChild, createTestAccount, testSignInContext } from './testing';

// What the operator does for someone whose account is suspended (ADR-0018 §2, clarification), on a
// real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let context: Awaited<ReturnType<typeof testSignInContext>>['context'];
beforeAll(async () => {
  test = await testSignInContext();
  context = test.context;
});
afterAll(() => test.close());

let next = 0;
const newAccount = async () => {
  const email = `person-${String(++next)}@example.org`;
  return { email, id: await createTestAccount(context.auth, { email, password: 'correct horse' }) };
};
const suspend = async (account: string) => {
  const why = { account, reason: 'taken-over', caseNumber: '2026-1' };
  expect(await suspendAccount(context, why, { preview: false })).toMatchObject({ ok: true });
};

/** Ash Lane, which Robin heads and Sam is an adult of, both with an account. */
const ashLane = async () => {
  const [robin, sam] = [await newAccount(), await newAccount()];
  const made = await createHousehold(
    {
      db: context.db,
      actor: { account: robin.id, twoFactor: true },
      account: { id: robin.id, managed: false, guardians: [] },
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
  if (!made.ok) throw new Error(`No household: ${made.error}`);
  const { householdId } = made;
  await inHousehold(context.db, householdId, (tx) =>
    tx.insert(members).values({ householdId, name: 'Sam', role: 'adult', accountId: sam.id }),
  );
  const people = () =>
    inHousehold(context.db, householdId, (tx) => tx.select().from(members).orderBy(members.name));
  const [r, s] = await people();
  if (!r || !s) throw new Error('No members');
  // A published week with both in it, so the history keeps them when they leave.
  const at = new Date();
  const [weekStart, weekEnd] = ['2026-10-05', '2026-10-11'];
  await inHousehold(context.db, householdId, (tx) =>
    tx.insert(plans).values({
      householdId,
      weekStart,
      weekEnd,
      status: 'published',
      draftedAt: at,
      publishedAt: at,
    }),
  );
  return { householdId, robin, sam, people, ids: { robin: r.id, sam: s.id } };
};
type Household = Awaited<ReturnType<typeof ashLane>>;

const now = { shownAs: 'former member', preview: false } as const;
const isThere = async (account: string) =>
  (await context.db.$count(accounts, eq(accounts.id, account))) === 1;

/** Runs `work` up to where it waits for `change`, which is made by then. */
const asChanged = async <T>(
  change: (tx: Transaction) => Promise<unknown>,
  work: () => Promise<T>,
) => {
  const [changed, going] = [Promise.withResolvers<null>(), Promise.withResolvers<null>()];
  const changing = context.db.transaction(async (tx) => {
    await change(tx);
    changed.resolve(null);
    await going.promise;
  });
  await changed.promise;
  const working = work();
  await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
  going.resolve(null);
  await changing;
  return working;
};

const asLifted = <T>(account: string, work: () => Promise<T>) =>
  asChanged(
    (tx) =>
      tx.update(suspensions).set({ endedAt: new Date() }).where(eq(suspensions.accountId, account)),
    work,
  );

describe('leaving a household for a suspended account', () => {
  const leave = (
    { householdId: household }: Household,
    account: string,
    how: Parameters<typeof leaveForSuspended>[2] = now,
  ) => leaveForSuspended(context, { account, household }, how);

  it('leaves as the app does, once it isn’t a preview, and tells only the heads', async () => {
    const h = await ashLane();
    await suspend(h.robin.id);
    const result = {
      ok: true,
      accountId: h.robin.id,
      households: [{ household: h.householdId, closes: false, newHead: null }],
    };
    expect(await leave(h, h.robin.id, { ...now, preview: true })).toEqual(result);
    expect(await h.people()).toMatchObject([{ leftAt: null }, { role: 'head' }]);
    expect(await leave(h, h.robin.id)).toEqual(result);
    expect(await h.people()).toMatchObject([
      { accountId: null, showsName: false, leftAt: expect.any(Date) as Date },
      { role: 'head', leftAt: null },
    ]);
    const told = await inHousehold(context.db, h.householdId, (tx) =>
      tx.select().from(notifications),
    );
    expect(told.map(({ memberId }) => memberId)).not.toContain(h.ids.robin);
    expect(await context.db.$count(accountEmails, eq(accountEmails.accountId, h.robin.id))).toBe(0);
    // Not a member any more, and the account is still there.
    expect(await leave(h, h.robin.id)).toEqual({ ok: false, error: 'not-allowed' });
    expect(await isThere(h.robin.id)).toBe(true);
  });

  it('shows their name if they chose that', async () => {
    const h = await ashLane();
    await suspend(h.robin.id);
    await leave(h, h.robin.id, { ...now, shownAs: 'name' });
    expect(await h.people()).toMatchObject([{ showsName: true }, { role: 'head' }]);
  });

  it('says who becomes head, and that a household closes', async () => {
    const h = await ashLane();
    await suspend(h.robin.id);
    await suspend(h.sam.id);
    // Sam became head as Robin was suspended.
    expect(await leave(h, h.sam.id)).toMatchObject({
      households: [{ closes: false, newHead: h.ids.robin }],
    });
    expect(await leave(h, h.robin.id)).toMatchObject({
      households: [{ closes: true, newHead: null }],
    });
    const [household] = await inHousehold(context.db, h.householdId, (tx) =>
      tx.select().from(households),
    );
    expect(household?.closedAt).not.toBeNull();
  });

  it('refuses a household they aren’t in, and an account that isn’t suspended', async () => {
    const [h, other] = [await ashLane(), await ashLane()];
    expect(await leave(h, h.robin.id)).toEqual({ ok: false, error: 'not-suspended' });
    await suspend(h.robin.id);
    expect(await leave(other, h.robin.id)).toEqual({ ok: false, error: 'not-allowed' });
    const { id: account } = h.robin;
    expect(await leaveForSuspended(context, { account }, now)).toEqual({
      ok: false,
      error: 'not-allowed',
    });
  });
});

describe('deleting a suspended account', () => {
  it('does what the app does, once it isn’t a preview', async () => {
    const h = await ashLane();
    await inHousehold(context.db, h.householdId, async (tx) => {
      const { householdId } = h;
      const [mia] = await tx
        .insert(members)
        .values({ householdId, name: 'Mia', role: 'child', birthDate: '2019-03-02' })
        .returning({ id: members.id });
      await tx
        .insert(profileGuardians)
        .values({ householdId, memberId: mia?.id ?? '', accountId: h.robin.id });
    });
    // Another child, whose account Robin alone guards.
    await managedTestAccount(context.db, { guardians: [h.robin.id] });
    await suspend(h.robin.id);
    const { email } = h.robin;
    const result = {
      ok: true,
      accountId: h.robin.id,
      households: [{ household: h.householdId, closes: false, newHead: null }],
      unguarded: 2,
      guardians: [],
    };
    expect(await deleteByOperator(context, { email }, { ...now, preview: true })).toEqual(result);
    expect(await isThere(h.robin.id)).toBe(true);
    expect(await deleteByOperator(context, { email }, now)).toEqual(result);
    expect(await isThere(h.robin.id)).toBe(false);
    expect(await deleteByOperator(context, { email }, now)).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('doesn’t wait after a recovery with a code, nor does closing a household by leaving (ADR-0030 §2)', async () => {
    const h = await ashLane();
    const waitsUntil = new Date(context.clock.now().add({ hours: 24 }).epochMilliseconds);
    for (const { id } of [h.robin, h.sam]) {
      await context.db
        .update(accounts)
        .set({ recoveredAt: new Date(), waitsUntil })
        .where(eq(accounts.id, id));
      await suspend(id);
    }
    const { householdId: household } = h;
    expect(await deleteByOperator(context, { account: h.robin.id }, now)).toMatchObject({
      ok: true,
    });
    expect(await leaveForSuspended(context, { account: h.sam.id, household }, now)).toMatchObject({
      ok: true,
      households: [{ closes: true }],
    });
  });

  it.each([
    ['leaving', leaveForSuspended],
    ['deleting the account', deleteByOperator],
  ])('tells the others of a household that %s closes (ADR-0035)', async (_, ends) => {
    const h = await ashLane();
    await addTestChild(context.db, h.householdId);
    await suspend(h.robin.id);
    await suspend(h.sam.id);
    const send = vi.fn((name: string, job: object) => Promise.resolve(`${name} ${typeof job}`));
    const queue = { send } as unknown as JobQueue;
    const { householdId: household } = h;
    await ends({ ...context, queue }, { account: h.sam.id, household }, now);
    await ends(
      { ...context, queue },
      { account: h.robin.id, household },
      { ...now, preview: true },
    );
    expect(send).not.toHaveBeenCalled();
    await ends({ ...context, queue }, { account: h.robin.id, household }, now);
    const mia = (await h.people()).find(({ name }) => name === 'Mia');
    expect(send.mock.calls.map(([name, job]) => [name, job])).toEqual([
      [
        'household-closed-email',
        {
          household,
          member: mia?.id,
          closedAt: context.clock.now().toString({ smallestUnit: 'millisecond' }),
        },
      ],
    ]);
  });

  it('leaves the day a household was closed as it was', async () => {
    const h = await ashLane();
    await suspend(h.robin.id);
    await suspend(h.sam.id);
    const { householdId: household } = h;
    expect(await closePausedHousehold(context, { household }, { preview: false })).toMatchObject({
      ok: true,
    });
    const closed = () =>
      inHousehold(context.db, household, (tx) =>
        tx.select({ at: households.closedAt }).from(households),
      );
    const before = await closed();
    expect(before[0]?.at).not.toBeNull();
    const later = { now: () => context.clock.now().add({ hours: 72 }) };
    for (const { id: account } of [h.robin, h.sam]) {
      expect(await deleteByOperator({ ...context, clock: later }, { account }, now)).toMatchObject({
        ok: true,
      });
    }
    expect(await closed()).toEqual(before);
  });

  it('refuses an account that isn’t suspended, or whose suspension is lifted meanwhile', async () => {
    const { id: account } = await newAccount();
    const refused = { ok: false, error: 'not-suspended' };
    const erase = () => deleteByOperator(context, { account }, now);
    expect(await erase()).toEqual(refused);
    await suspend(account);
    expect(await asLifted(account, erase)).toEqual(refused);
    expect(await isThere(account)).toBe(true);
  });
});

describe('the data of a suspended account', () => {
  it('is what the app’s own file holds, without an export kept or an e-mail', async () => {
    const h = await ashLane();
    const { id: account, email } = h.robin;
    const using = { ...context, templateName: () => 'Bins' };
    expect(await exportByOperator(using, { account })).toEqual({
      ok: false,
      error: 'not-suspended',
    });
    await suspend(account);
    expect(await exportByOperator(using, { account })).toMatchObject({
      ok: true,
      data: { account: { email }, households: [{ name: 'Ash Lane' }] },
    });
    expect(await context.db.$count(dataExports, eq(dataExports.accountId, account))).toBe(0);
    expect(await context.db.$count(accountEmails, eq(accountEmails.accountId, account))).toBe(0);
    await liftSuspension(context, { account });
    expect(await exportByOperator(using, { account })).toMatchObject({ ok: false });
  });
});

describe('the data of a managed account (ADR-0012 §6, clarification)', () => {
  const using = () => ({ ...context, templateName: () => 'Bins' });

  it('is given for its guardian, suspended or not, as far as a guardian may see it', async () => {
    const h = await ashLane();
    const { id: guardian } = h.robin;
    const account = await addTestChild(context.db, h.householdId, [guardian]);
    for (const suspended of [false, true]) {
      if (suspended) await suspend(account);
      const result = await exportByOperator(using(), { account, guardian });
      expect(result).toMatchObject({
        ok: true,
        data: { account: { name: 'Mia', managed: true }, households: [{ name: 'Ash Lane' }] },
      });
      expect(JSON.stringify(result)).not.toMatch(/@|burdens/);
      // Never without saying for whom.
      expect(await exportByOperator(using(), { account })).toEqual({
        ok: false,
        error: 'guardian-needed',
      });
    }
    expect(await context.db.$count(dataExports, eq(dataExports.accountId, account))).toBe(0);
    expect(await context.db.$count(accountEmails, eq(accountEmails.accountId, account))).toBe(0);
  });

  it('is refused for anyone who doesn’t guard it, also in the same household', async () => {
    const [h, other] = [await ashLane(), await ashLane()];
    const account = await addTestChild(context.db, h.householdId, [h.robin.id]);
    const refusal = { ok: false, error: 'not-guardian' };
    for (const guardian of [h.sam.id, other.robin.id, account, 'Robin']) {
      expect(await exportByOperator(using(), { account, guardian })).toEqual(refusal);
    }
    // Nor is an adult's for someone who says they are.
    await suspend(h.sam.id);
    const sams = { account: h.sam.id, guardian: h.robin.id };
    expect(await exportByOperator(using(), sams)).toEqual(refusal);
  });

  it('waits while the guardian’s own account is suspended (ADR-0018 §8)', async () => {
    const h = await ashLane();
    const { id: guardian } = h.robin;
    const account = await addTestChild(context.db, h.householdId, [guardian, h.sam.id]);
    await suspend(guardian);
    expect(await exportByOperator(using(), { account, guardian })).toEqual({
      ok: false,
      error: 'guardian-suspended',
    });
    // Neither does another guardian wait for it, nor a guardian whose suspension is lifted.
    expect(await exportByOperator(using(), { account, guardian: h.sam.id })).toMatchObject({
      ok: true,
    });
    await liftSuspension(context, { account: guardian });
    expect(await exportByOperator(using(), { account, guardian })).toMatchObject({ ok: true });
  });

  it('is refused once the child has taken the account over', async () => {
    const h = await ashLane();
    const { id: guardian } = h.robin;
    const account = await addTestChild(context.db, h.householdId, [guardian]);
    await context.db.delete(accountGuardians).where(eq(accountGuardians.childId, account));
    await context.db
      .update(accounts)
      .set({ managed: false, email: 'mia@example.org' })
      .where(eq(accounts.id, account));
    expect(await exportByOperator(using(), { account, guardian })).toEqual({
      ok: false,
      error: 'not-guardian',
    });
    expect(await exportByOperator(using(), { account })).toEqual({
      ok: false,
      error: 'not-suspended',
    });
  });

  it('is whole, and their own, for an adult whose account is still managed (ADR-0010 §7)', async () => {
    const account = await managedTestAccount(context.db);
    await context.db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, account));
    expect(await exportByOperator(using(), { account })).toMatchObject({
      ok: true,
      data: { account: { managed: true, email: null }, signIns: [] },
    });
  });

  it('doesn’t come with leaving a household, which a child can’t (ADR-0010 §10)', async () => {
    const h = await ashLane();
    const account = await addTestChild(context.db, h.householdId, [h.robin.id]);
    const { householdId: household } = h;
    expect(await leaveForSuspended(context, { account, household }, now)).toEqual({
      ok: false,
      error: 'not-suspended',
    });
    await suspend(account);
    expect(await leaveForSuspended(context, { account, household }, now)).toEqual({
      ok: false,
      error: 'not-allowed',
    });
  });
});

describe('deleting a managed account (ADR-0033, ADR-0018 §6)', () => {
  it('needs no suspension, whatever guardians it has, and leaves the profile', async () => {
    const h = await ashLane();
    const { householdId: household } = h;
    for (const guardians of [[], [h.robin.id], [h.robin.id, h.sam.id]]) {
      const account = await addTestChild(context.db, household, guardians);
      const result = {
        ...{ ok: true, accountId: account },
        households: [{ household, closes: false, newHead: null }],
        // The account's guardians here keep guarding the profile (ADR-0010 §10).
        unguarded: guardians.length === 0 ? 1 : 0,
        guardians: guardians.toSorted(),
      };
      expect(await deleteByOperator(context, { account }, { ...now, preview: true })).toEqual(
        result,
      );
      expect(await isThere(account)).toBe(true);
      expect(await deleteByOperator(context, { account }, now)).toEqual(result);
      expect(await isThere(account)).toBe(false);
    }
    const left = await inHousehold(context.db, household, (tx) =>
      tx.select({ account: members.accountId }).from(members).where(eq(members.role, 'child')),
    );
    expect(left).toEqual([{ account: null }, { account: null }, { account: null }]);
  });

  it('is refused once the child made it their own meanwhile', async () => {
    const h = await ashLane();
    const account = await addTestChild(context.db, h.householdId, []);
    const took = { managed: false, email: `mia-${account}@example.org` };
    const takenOver = await asChanged(
      (tx) => tx.update(accounts).set(took).where(eq(accounts.id, account)),
      () => deleteByOperator(context, { account }, now),
    );
    expect(takenOver).toEqual({ ok: false, error: 'not-suspended' });
    expect(await isThere(account)).toBe(true);
  });
});
