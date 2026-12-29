import { accounts, headProposals, members, passkeys, type Database } from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq, ne } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannedHousehold } from '../plans/testing';
import { alsoGuardian, managedTestAccount } from '../testing';
import { invite } from './invitations';
import { membership, viewHousehold, type HouseholdContext } from './membership';
import { proposeHead } from './propose-head';
import { removeMember } from './remove-member';
import { viewMember } from './view-member';

// What a member may do on another's page, or on their own (ADR-0049 §6), on a real database (TEST-11).
// It is 8 October 2026, in Belgium, where the consent age is 13.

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

const passkey = (userId: string) =>
  db.insert(passkeys).values({
    ...{ userId, publicKey: 'a-key', credentialID: crypto.randomUUID(), counter: 0 },
    ...{ deviceType: 'singleDevice', backedUp: false },
  });

const newAccount = async (name: string) => {
  const email = `${crypto.randomUUID()}@example.org`;
  const [row] = await db
    .insert(accounts)
    .values({ name, email, emailVerified: true, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  return row.id;
};

/**
 * Robin's household, started and with two tasks to compare, with a member of every kind: Alex, an
 * adult; Kim, another head; Sam, an adult without an account, and Pat, who had one; the children Mia
 * (8) and Noa (13), whom Robin added; and Lou, a child with a managed account that Alex guards.
 */
const home = async () => {
  const h = await plannedHousehold(db);
  await h.task('Dishes', 20, 'daily', '2026-10-12');
  await h.task('Windows', 30, 'weekly', '2026-10-12');
  const accountOf = async (id: string) => {
    const [row] = await h.inIt((tx) =>
      tx.select({ account: members.accountId }).from(members).where(eq(members.id, id)),
    );
    if (!row?.account) throw new Error('No account');
    return row.account;
  };
  const [robins, alexs] = [await accountOf(h.robin), await accountOf(h.alex)];
  const add = async (values: Partial<typeof members.$inferInsert> & { name: string }) => {
    const [row] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values({ role: 'adult', ...values, householdId: h.householdId })
        .returning({ id: members.id }),
    );
    if (!row) throw new Error('No member');
    return row.id;
  };
  const child = async (name: string, birthDate: string) => {
    const id = await add({ name, role: 'child', birthDate });
    await alsoGuardian(db, { householdId: h.householdId, child: id, account: robins });
    return id;
  };
  const kims = await newAccount('Kim');
  await passkey(kims);
  const lous = await managedTestAccount(db, { birthDate: '2016-05-01', guardians: [alexs] });
  const ids = {
    robin: h.robin,
    alex: h.alex,
    kim: await add({ name: 'Kim', role: 'head', accountId: kims, hadAccount: true }),
    sam: await add({ name: 'Sam' }),
    pat: await add({ name: 'Pat', hadAccount: true }),
    mia: await child('Mia', '2018-03-01'),
    noa: await child('Noa', '2013-10-08'),
    lou: await add({
      ...{ name: 'Lou', role: 'child', birthDate: '2016-05-01' },
      ...{ accountId: lous, hadAccount: true },
    }),
  };
  const as = async (account: string) => {
    const member = await membership({ db, clock: h.clock }, account, h.householdId);
    if (!member) throw new Error('Not a member');
    return { ...h.head, member, children: true };
  };
  return { h, ids, robins, alexs, lous, as };
};
type Home = Awaited<ReturnType<typeof home>>;
type Reader = HouseholdContext & { children: boolean };

/** What `reader` may do on the page of `member`, in words, or why they can't open it. */
const page = async (reader: Reader, member: string) => {
  const result = await viewMember(reader, { member });
  if (!result.ok) return result.error;
  const { member: seen, correction, device } = result;
  return Object.entries({
    'own page': result.own,
    name: correction !== null,
    'role and birth date': correction?.details,
    'ask the guardians': correction?.guarded,
    'usual days': result.usualDays,
    invite: seen.invitable,
    propose: seen.proposable,
    withdraw: seen.headProposal !== null,
    account: seen.unlinkable,
    'invite again': result.invitableAgain,
    'link an account': result.accountToLink,
    'set up a device': device === 'set-up',
    'has the consent age': device === 'consent-age',
    'first round': result.firstRound === 'offered',
    'did the first round': result.firstRound === 'done',
    remove: seen.removable,
    delete: result.deletable,
  })
    .filter(([, may]) => may)
    .map(([action]) => action);
};

const pages = async (reader: Reader, ids: Home['ids']) => {
  const all: Partial<Record<keyof Home['ids'], Awaited<ReturnType<typeof page>>>> = {};
  for (const name of Object.keys(ids) as (keyof Home['ids'])[]) {
    all[name] = await page(reader, ids[name]);
  }
  return all;
};

const nobody = Object.fromEntries(
  ['robin', 'alex', 'kim', 'sam', 'pat', 'mia', 'noa', 'lou'].map((name) => [name, 'not-allowed']),
);
const ownPage = ['own page', 'name', 'usual days'];

describe('a member’s page (ADR-0049 §6)', () => {
  it('has all that a head may do for each kind of member', async () => {
    const { ids, robins, as } = await home();
    const profile = ['name', 'role and birth date', 'usual days'];
    expect(await pages(await as(robins), ids)).toEqual({
      robin: ownPage,
      alex: ['propose', 'account', 'invite again', 'remove'],
      kim: 'not-allowed',
      sam: [...profile, 'invite', 'remove', 'delete'],
      pat: [...profile, 'invite', 'remove'],
      mia: [...profile, 'set up a device', 'first round', 'remove', 'delete'],
      noa: [...profile, 'invite', 'has the consent age', 'first round', 'remove', 'delete'],
      lou: ['usual days', 'account', 'remove'],
    });
  });

  it('is only their own for an adult and a child', async () => {
    const { ids, alexs, lous, as } = await home();
    expect(await pages(await as(alexs), ids)).toEqual({ ...nobody, alex: ownPage });
    expect(await pages(await as(lous), ids)).toEqual({ ...nobody, lou: ownPage });
  });

  it('is only their own for a guardian who isn’t a head, also with two factors', async () => {
    const { h, ids, alexs, as } = await home();
    await passkey(alexs);
    await alsoGuardian(db, { householdId: h.householdId, child: ids.mia, account: alexs });
    const reader = await as(alexs);
    expect(reader.member.twoFactor).toBe(true);
    expect(await pages(reader, ids)).toEqual({ ...nobody, alex: ownPage });
  });

  it('is only their own for a head without two factors', async () => {
    const { ids, robins, as } = await home();
    await db.delete(passkeys).where(eq(passkeys.userId, robins));
    expect(await pages(await as(robins), ids)).toEqual({ ...nobody, robin: ownPage });
  });

  it('is only their own for a head for 7 days after a recovery with a code', async () => {
    const { h, ids, robins, as } = await home();
    const at = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);
    const now = h.clock.now();
    await db
      .update(accounts)
      .set({ recoveredAt: at(now), waitsUntil: at(now.add({ hours: 7 * 24 })) })
      .where(eq(accounts.id, robins));
    expect(await pages(await as(robins), ids)).toEqual({ ...nobody, robin: ownPage });
    h.clock.advance({ hours: 7 * 24 });
    expect(await page(await as(robins), ids.sam)).toContain('remove');
  });

  it('can be opened exactly where the household’s page leads to it', async () => {
    const { ids, robins, alexs, lous, as } = await home();
    for (const account of [robins, alexs, lous]) {
      const reader = await as(account);
      const household = await viewHousehold(reader);
      if (!household.ok) throw new Error(household.error);
      expect(household.members).toHaveLength(Object.keys(ids).length);
      for (const member of household.members) {
        const result = await viewMember(reader, { member: member.id });
        expect(result.ok, member.name).toBe(member.openable);
        if (result.ok) expect(result.member).toEqual(member);
      }
    }
  });

  it('has a head who isn’t a guardian set up no device, and ask no one else’s consent', async () => {
    const { h, ids, as } = await home();
    const [kim] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, ids.kim)));
    const reader = await as(kim?.accountId ?? '');
    const mia = await page(reader, ids.mia);
    expect(mia).toContain('ask the guardians');
    expect(mia).toContain('first round');
    expect(mia).not.toContain('set up a device');
    expect(await page(reader, ids.noa)).not.toContain('has the consent age');
  });

  it('offers a head an account they guard to link, until it is in the household', async () => {
    const { h, ids, robins, lous, as } = await home();
    const reader = await as(robins);
    expect(await page(reader, ids.mia)).not.toContain('link an account');
    const elsewhere = await managedTestAccount(db, { guardians: [robins] });
    expect(await page(reader, ids.mia)).toContain('link an account');
    // Never to a child with an account, or to an adult.
    expect(await page(reader, ids.lou)).not.toContain('link an account');
    expect(await page(reader, ids.sam)).not.toContain('link an account');
    await h.inIt((tx) =>
      tx.update(members).set({ accountId: elsewhere }).where(eq(members.accountId, lous)),
    );
    expect(await page(reader, ids.mia)).not.toContain('link an account');
  });

  it('has nothing about accounts for children until they are released', async () => {
    const { ids, robins, as } = await home();
    await managedTestAccount(db, { guardians: [robins] });
    const reader = { ...(await as(robins)), children: false };
    const profile = ['name', 'role and birth date', 'usual days', 'first round'];
    expect(await page(reader, ids.mia)).toEqual([...profile, 'remove', 'delete']);
    expect(await page(reader, ids.noa)).toEqual([...profile, 'remove', 'delete']);
  });

  it('shows heads a proposal that waits, for either of them to withdraw', async () => {
    const { h, ids, robins, alexs, as } = await home();
    await proposeHead({ ...h.head, recentSignIn: true }, { member: ids.alex });
    const [asked] = await h.inIt((tx) => tx.select().from(headProposals));
    const [kim] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, ids.kim)));
    for (const account of [robins, kim?.accountId ?? '']) {
      const result = await viewMember(await as(account), { member: ids.alex });
      expect(result).toMatchObject({
        member: { proposable: false, headProposal: { id: asked?.id, stepsDown: false } },
      });
    }
    expect(await viewMember(await as(alexs), { member: ids.alex })).toMatchObject({
      member: { headProposal: null },
    });
  });

  it('shows heads until when an invitation link works, and nothing once it has expired', async () => {
    const { h, ids, robins, as } = await home();
    const reader = await as(robins);
    const link = await invite(reader, { member: ids.sam });
    if (!link.ok) throw new Error(link.error);
    const until = async () => {
      const result = await viewMember(reader, { member: ids.sam });
      return result.ok && result.member.invitationExpiresAt;
    };
    expect(await until()).toEqual(link.expiresAt);
    h.clock.advance({ hours: 7 * 24 });
    expect(await until()).toBeNull();
  });

  it('says that a child did their first round, never what they answered', async () => {
    const { h, ids, robins, as } = await home();
    await h.inIt((tx) =>
      tx.update(members).set({ firstRoundOver: true }).where(eq(members.id, ids.mia)),
    );
    const mia = await page(await as(robins), ids.mia);
    expect(mia).toContain('did the first round');
    expect(mia).not.toContain('first round');
  });

  it('leaves out usual days in a household of one (ADR-0036 §2)', async () => {
    const { h, ids, robins, as } = await home();
    await h.inIt((tx) => tx.delete(members).where(ne(members.id, ids.robin)));
    expect(await page(await as(robins), ids.robin)).toEqual(['own page', 'name']);
  });

  it('is there for nobody who isn’t in the household now', async () => {
    const { h, ids, robins, as } = await home();
    const reader = await as(robins);
    const other = await plannedHousehold(db);
    for (const member of [other.alex, crypto.randomUUID(), 'mia', undefined]) {
      expect(await viewMember(reader, { member })).toEqual({ ok: false, error: 'not-found' });
    }
    await removeMember({ ...h.head, recentSignIn: true, queue }, { member: ids.sam });
    expect(await page(reader, ids.sam)).toBe('not-found');
  });
});
