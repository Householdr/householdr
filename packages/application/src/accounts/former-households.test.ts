import { activityLog, households, members, notifications, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leaveHousehold } from '../households/leave';
import { removeMember } from '../households/remove-member';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { changeShownAs, formerHouseholdsOf } from './former-households';

// The households an account has left, on its own page (ADR-0018 §2, clarifications), on a real
// database (TEST-11) with a clock the tests set (TEST-2).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const newId = () => crypto.randomUUID();

/** The account of member `id` of `h`. */
const accountOf = async (h: PlannedHousehold, id: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, id)),
  );
  if (!row?.account) throw new Error('No account');
  return row.account;
};

/** Member `id` of `h` as it is kept. */
const memberOf = async (h: PlannedHousehold, id: string) => {
  const [row] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, id)));
  if (!row) throw new Error('No member');
  return row;
};

/** A household with a published plan, so that whoever leaves it stays in its history. */
const withHistory = async () => {
  const h = await plannedHousehold(db, { started: '2026-10-05', startedNow: true });
  await h.task('Vacuum', 30, 'daily', '2026-10-08');
  expect(await draftPlan(h.head, { week: '2026-10-05' })).toMatchObject({ ok: true });
  const plan = await h.plan('2026-10-05');
  await publishPlan(h.head, { week: '2026-10-05', version: plan?.version });
  return h;
};

/** Such a household, which Alex left, and Alex's account. */
const leftBy = async (shownAs: 'former member' | 'name' = 'former member') => {
  const h = await withHistory();
  const alex = { db, account: await accountOf(h, h.alex) };
  expect(await leaveHousehold(h.adult, { shownAs })).toEqual({ ok: true });
  return { h, alex };
};

const listed = async (context: { db: Database; account: string }) => {
  const result = await formerHouseholdsOf(context);
  if (!result.ok) throw new Error(result.error);
  return result.households;
};

describe('formerHouseholdsOf (ADR-0018 §2, clarifications)', () => {
  it('lists a household the account left, by its name and how it shows the person', async () => {
    const { h, alex } = await leftBy();
    expect(await listed(alex)).toEqual([
      {
        householdId: h.householdId,
        member: h.alex,
        household: 'Ash Lane',
        closed: false,
        name: 'Alex',
        leftOn: '2026-10-08',
        shownAs: 'former member',
        version: 2,
      },
    ]);
    expect(await listed((await leftBy('name')).alex)).toMatchObject([{ shownAs: 'name' }]);
  });

  it('lists one they were removed from, as “Former member” until they choose', async () => {
    const h = await withHistory();
    const alex = { db, account: await accountOf(h, h.alex) };
    expect(await removeMember({ ...h.head, recentSignIn: true }, { member: h.alex })).toEqual({
      ok: true,
    });
    expect(await listed(alex)).toMatchObject([{ member: h.alex, shownAs: 'former member' }]);
  });

  it('leaves out the households it is in, and those of others', async () => {
    const { h } = await leftBy();
    expect(await listed({ db, account: await accountOf(h, h.robin) })).toEqual([]);
  });

  it('lists one that closed since, as closed, until it is deleted', async () => {
    const { h, alex } = await leftBy();
    const before = await listed(alex);
    await h.inIt((tx) => tx.update(households).set({ closedAt: new Date() }));
    expect(await listed(alex)).toEqual(before.map((one) => ({ ...one, closed: true })));
    // A page opened before it closed can still send a choice.
    expect(
      await changeShownAs(alex, { ...before[0], household: h.householdId, shownAs: 'name' }),
    ).toEqual({ ok: true });
    await h.inIt((tx) => tx.delete(households));
    expect(await listed(alex)).toEqual([]);
  });

  it('lists each time they left, the last first, also once they are back in it', async () => {
    const { h, alex } = await leftBy('name');
    await h.inIt((tx) =>
      tx.insert(members).values([
        {
          ...{ householdId: h.householdId, name: 'Lex', role: 'adult' },
          ...{ formerAccountId: alex.account, leftAt: new Date('2026-11-02T23:30:00Z') },
        },
        { householdId: h.householdId, name: 'Al', role: 'adult', accountId: alex.account },
      ]),
    );
    // In the household's days: half past midnight on the 3rd in Brussels.
    expect(await listed(alex)).toMatchObject([
      { name: 'Lex', leftOn: '2026-11-03', shownAs: 'former member' },
      { name: 'Alex', leftOn: '2026-10-08', shownAs: 'name' },
    ]);
  });

  it('lists several households by name', async () => {
    const { alex } = await leftBy();
    for (const name of ['Zinc Yard', 'birch Close']) {
      const { h } = await leftBy();
      await h.inIt(async (tx) => {
        await tx.update(households).set({ name });
        await tx
          .update(members)
          .set({ formerAccountId: alex.account })
          .where(eq(members.id, h.alex));
      });
    }
    expect((await listed(alex)).map(({ household }) => household)).toEqual([
      'Ash Lane',
      'birch Close',
      'Zinc Yard',
    ]);
  });
});

describe('changeShownAs (ADR-0018 §2, clarifications)', () => {
  /** What changing Alex's choice sends. */
  const choice = (h: PlannedHousehold, fields: object = {}) => ({
    ...{ household: h.householdId, member: h.alex, shownAs: 'name', version: 2 },
    ...fields,
  });

  it('shows them under their name, and as “Former member” again', async () => {
    const { h, alex } = await leftBy();
    expect(await changeShownAs(alex, choice(h))).toEqual({ ok: true });
    expect(await listed(alex)).toMatchObject([{ shownAs: 'name', version: 3 }]);
    expect(await changeShownAs(alex, choice(h, { shownAs: 'former member', version: 3 }))).toEqual({
      ok: true,
    });
    expect(await listed(alex)).toMatchObject([{ shownAs: 'former member', version: 4 }]);
  });

  it('changes nothing else, and tells the household nothing', async () => {
    const { h, alex } = await leftBy();
    const before = await memberOf(h, h.alex);
    const told = () =>
      h.inIt(async (tx) => [
        await tx.select().from(activityLog),
        await tx.select().from(notifications),
        await tx.select().from(members).where(eq(members.id, h.robin)),
      ]);
    const quiet = await told();
    await changeShownAs(alex, choice(h));
    expect(await memberOf(h, h.alex)).toEqual({ ...before, showsName: true, version: 3 });
    expect(await told()).toEqual(quiet);
  });

  it('never overwrites a choice saved since from another device (ADR-0019 §5)', async () => {
    const { h, alex } = await leftBy();
    await changeShownAs(alex, choice(h));
    expect(await changeShownAs(alex, choice(h, { shownAs: 'former member' }))).toEqual({
      ok: false,
      error: 'conflict',
      current: (await listed(alex))[0],
    });
    expect(await listed(alex)).toMatchObject([{ shownAs: 'name', version: 3 }]);
  });

  it('is done already when the choice sent is the one saved since', async () => {
    const { h, alex } = await leftBy();
    await changeShownAs(alex, choice(h));
    expect(await changeShownAs(alex, choice(h))).toEqual({ ok: true });
    expect(await listed(alex)).toMatchObject([{ shownAs: 'name', version: 3 }]);
    // Nor is it a change with the version it has now, so another page stays up to date.
    expect(await changeShownAs(alex, choice(h, { version: 3 }))).toEqual({ ok: true });
    expect(await listed(alex)).toMatchObject([{ shownAs: 'name', version: 3 }]);
  });

  it('refuses a choice that is neither, or none', async () => {
    const { h, alex } = await leftBy();
    for (const fields of [
      { shownAs: 'nobody' },
      { shownAs: undefined },
      { version: Number('x') },
    ]) {
      expect(await changeShownAs(alex, choice(h, fields))).toEqual({ ok: false, error: 'invalid' });
    }
    expect(await listed(alex)).toMatchObject([{ shownAs: 'former member', version: 2 }]);
  });

  it('finds only the account’s own past membership', async () => {
    const { h, alex } = await leftBy();
    const other = await leftBy();
    const notFound = { ok: false, error: 'not-found' };
    // Someone else's, one it still has, and ones that don't match or don't exist.
    expect(await changeShownAs(other.alex, choice(h))).toEqual(notFound);
    const robin = { db, account: await accountOf(h, h.robin) };
    expect(await changeShownAs(robin, choice(h, { member: h.robin, version: 1 }))).toEqual(
      notFound,
    );
    for (const fields of [
      { household: other.h.householdId },
      { household: newId() },
      { household: 'none' },
      { member: newId() },
      { member: undefined },
    ]) {
      expect(await changeShownAs(alex, choice(h, fields))).toEqual(notFound);
    }
    expect(await memberOf(h, h.alex)).toMatchObject({ showsName: false, version: 2 });
    await h.inIt((tx) => tx.delete(households));
    expect(await changeShownAs(alex, choice(h))).toEqual(notFound);
  });
});
