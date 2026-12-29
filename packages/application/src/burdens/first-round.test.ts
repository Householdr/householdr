import {
  accounts,
  activityLog,
  comparisons,
  households,
  inHousehold,
  members,
  notifications,
  passkeys,
  tasks,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHousehold } from '../households/create-household';
import { membership } from '../households/membership';
import { addTask } from '../tasks/add-task';
import { settableClock } from '../testing';
import { answerComparison } from './answer-comparison';
import { answerFirstRound, firstRounds, skipFirstRound, viewFirstRound } from './first-round';

// A member's first round of the comparison game (ADR-0007 §4), on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

let next = 0;
const newAccount = async (name: string) => {
  const [account] = await db
    .insert(accounts)
    .values({ name, email: `${name}-${String(++next)}@example.org`, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!account) throw new Error('No account');
  return account.id;
};

/**
 * A household in Brussels and its founding head with two factors, as the guard finds them, with
 * draws that keep each pair in the order the domain gives it.
 */
const founded = async (name = 'Ash Lane') => {
  const account = await newAccount('robin');
  await db.insert(passkeys).values({
    userId: account,
    publicKey: 'a-key',
    credentialID: `credential-${String(++next)}`,
    counter: 0,
    deviceType: 'singleDevice',
    backedUp: false,
  });
  const result = await createHousehold(
    {
      db,
      actor: { account, twoFactor: true },
      account: { id: account, managed: false, guardians: [] },
    },
    {
      name,
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!result.ok) throw new Error(`Not created: ${result.error}`);
  const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
  const member = await membership({ db, clock }, account, result.householdId);
  if (!member) throw new Error('Not a member');
  const random = { next: () => 0 };
  // Out of setup, as once a head started it (ADR-0007 §2).
  await inHousehold(db, result.householdId, (tx) =>
    tx.update(households).set({ firstPlanWeek: '2026-10-05' }),
  );
  return { db, clock, random, householdId: result.householdId, member };
};
type Context = Awaited<ReturnType<typeof founded>>;

/** Another member of `head`'s household, with an account of their own, as the guard finds them. */
const joined = async (head: Context, role: 'adult' | 'child' = 'adult') => {
  const account = await newAccount('sam');
  await inHousehold(db, head.householdId, (tx) =>
    tx.insert(members).values({
      householdId: head.householdId,
      name: 'Sam',
      role,
      birthDate: role === 'child' ? '2014-05-01' : null,
      accountId: account,
    }),
  );
  const member = await membership(head, account, head.householdId);
  if (!member) throw new Error('Not a member');
  return { ...head, member };
};

/** Adds weekly tasks, or as often as said, and returns their ids by name. */
const withTasks = async (head: Context, ...tasks: (string | [string, string])[]) => {
  const ids: Record<string, string> = {};
  for (const task of tasks) {
    const [name, frequency] = typeof task === 'string' ? [task, 'weekly'] : task;
    const result = await addTask(head, { name, duration: 20, frequency, onMiss: 'roll over' });
    if (!result.ok) throw new Error(`Not added: ${result.error}`);
    ids[name] = result.taskId;
  }
  return ids;
};

const isFirstRoundOffered = async (context: Context) => (await firstRounds(context)).offered;
const viewed = async (context: Context, input: unknown = {}) => {
  const result = await viewFirstRound(context, input);
  if (!result.ok) throw new Error(`Not viewed: ${result.error}`);
  return result;
};
/** Answers what the round asks next: the first of the two tasks is harder. */
const answerNext = async (context: Context) => {
  const { next: asked } = await viewed(context);
  if (!asked) throw new Error('Nothing asked');
  const pair = asked.pair.map((task) => task.id);
  expect(await answerFirstRound(context, { tasks: pair, harder: pair[0] })).toEqual({ ok: true });
  return pair;
};
const answersIn = (householdId: string) =>
  inHousehold(db, householdId, (tx) => tx.select().from(comparisons));
const names = (count: number) => Array.from({ length: count }, (_, i) => `Task ${String(i)}`);

describe('a member’s first round (ADR-0007 §4)', () => {
  it('is offered until they answered its ten questions, and then says it is over', async () => {
    const head = await founded();
    await joined(head);
    await withTasks(head, ...names(6));
    const asked: string[] = [];
    for (let question = 1; question <= 10; question++) {
      expect(await isFirstRoundOffered(head)).toBe(true);
      expect((await viewed(head)).next).toMatchObject({ question, questions: 10 });
      asked.push((await answerNext(head)).sort().join());
    }
    expect(new Set(asked).size).toBe(10);
    expect(await isFirstRoundOffered(head)).toBe(false);
    expect(await viewed(head)).toEqual({
      ok: true,
      household: 'Ash Lane',
      player: 'Robin',
      skipped: 0,
      next: null,
    });
    expect(await answersIn(head.householdId)).toHaveLength(10);
  });

  it('ends once every pair is answered, and more tasks don’t bring it back', async () => {
    const head = await founded();
    await withTasks(head, 'Dishes', 'Ironing');
    expect((await viewed(head)).next).toMatchObject({ question: 1, questions: 1 });
    await answerNext(head);
    expect((await viewed(head)).next).toBeNull();
    await withTasks(head, 'Vacuum', 'Windows');
    expect(await isFirstRoundOffered(head)).toBe(false);
  });

  it('isn’t offered during setup, nor with fewer than two tasks', async () => {
    const head = await founded();
    await joined(head);
    const nothing = { ok: false, error: 'nothing-to-ask' };
    await withTasks(head, 'Dishes');
    expect(await isFirstRoundOffered(head)).toBe(false);
    expect(await viewFirstRound(head, {})).toEqual(nothing);
    const { Ironing } = await withTasks(head, 'Ironing');
    expect(await isFirstRoundOffered(head)).toBe(true);
    const pair = (await viewed(head)).next?.pair.map(({ id }) => id);
    await inHousehold(db, head.householdId, (tx) =>
      tx.update(households).set({ firstPlanWeek: null }),
    );
    expect(await isFirstRoundOffered(head)).toBe(false);
    expect(await viewFirstRound(head, {})).toEqual(nothing);
    expect(await answerFirstRound(head, { tasks: pair, harder: Ironing })).toEqual({ ok: true });
    expect(await answersIn(head.householdId)).toEqual([]);
  });

  it('is offered to someone alone only once someone joins (ADR-0036 §5)', async () => {
    const head = await founded();
    await withTasks(head, 'Dishes', 'Ironing');
    expect(await isFirstRoundOffered(head)).toBe(false);
    await joined(head);
    expect(await isFirstRoundOffered(head)).toBe(true);
  });

  it('asks another pair after a skip, which records nothing, also after an answer', async () => {
    const head = await founded();
    await withTasks(head, ...names(6));
    const pairAt = async (skipped: number) =>
      (await viewed(head, { skipped })).next?.pair.map(({ id }) => id).sort();
    const skipped = await pairAt(0);
    const other = await pairAt(1);
    expect(other).not.toEqual(skipped);
    expect(await answersIn(head.householdId)).toEqual([]);
    await answerFirstRound(head, { tasks: other, harder: other?.[0] });
    expect(await pairAt(1)).not.toEqual(skipped);
    expect(await viewFirstRound(head, { skipped: -1 })).toEqual({ ok: false, error: 'invalid' });
  });

  it('isn’t offered again once skipped, and keeps the answers given', async () => {
    const head = await founded();
    await withTasks(head, ...names(6));
    await answerNext(head);
    expect(await skipFirstRound(head)).toEqual({ ok: true });
    expect(await isFirstRoundOffered(head)).toBe(false);
    expect((await viewed(head)).next).toBeNull();
    expect(await answersIn(head.householdId)).toHaveLength(1);
  });

  it('counts the answers given in the game itself', async () => {
    const head = await founded();
    const { Dishes = '', Ironing = '' } = await withTasks(head, 'Dishes', 'Ironing', 'Vacuum');
    await answerComparison(head, { tasks: [Dishes, Ironing], harder: Ironing });
    expect((await viewed(head)).next).toMatchObject({ question: 2, questions: 3 });
  });

  it('counts an answer sent twice at once a single time', async () => {
    const head = await founded();
    const { Dishes, Ironing } = await withTasks(head, 'Dishes', 'Ironing', 'Vacuum');
    const answer = { tasks: [Dishes, Ironing], harder: Ironing };
    expect(
      await Promise.all([answerFirstRound(head, answer), answerFirstRound(head, answer)]),
    ).toEqual([{ ok: true }, { ok: true }]);
    expect(await answersIn(head.householdId)).toMatchObject([
      { memberId: head.member.id, harderTaskId: Ironing, easierTaskId: Dishes },
    ]);
  });

  it('refuses what isn’t two tasks the game compares, one of them chosen', async () => {
    const head = await founded();
    const { Dishes, Ironing, Vacuum } = await withTasks(head, 'Dishes', 'Ironing', 'Vacuum');
    const elsewhere = await withTasks(await founded('Birch Court'), 'Windows');
    await inHousehold(db, head.householdId, (tx) =>
      tx.update(tasks).set({ removed: true }).where(eq(tasks.name, 'Vacuum')),
    );
    for (const [pair, harder] of [
      [[Dishes, Dishes], Dishes],
      [[Dishes, Ironing], null],
      [[Dishes, elsewhere.Windows], Dishes],
      [[Dishes, Vacuum], Dishes],
    ]) {
      expect(await answerFirstRound(head, { tasks: pair, harder })).toEqual({
        ok: false,
        error: 'invalid',
      });
    }
    expect(await answersIn(head.householdId)).toEqual([]);
  });

  it('tells nobody: no notification and nothing in the activity log (ADR-0003 §5)', async () => {
    const head = await founded();
    await withTasks(head, 'Dishes', 'Ironing');
    const told = () =>
      inHousehold(db, head.householdId, async (tx) => [
        await tx.select().from(notifications).orderBy(notifications.id),
        await tx.select().from(activityLog).orderBy(activityLog.id),
      ]);
    const before = await told();
    await answerNext(head);
    await skipFirstRound(head);
    expect(await told()).toEqual(before);
  });
});

describe('whose first round it is (TEST-4)', () => {
  it('is each member’s own, in each household: head, adult and child', async () => {
    const head = await founded();
    await withTasks(head, 'Dishes', 'Ironing');
    const withoutTwoFactors = { ...head, member: { ...head.member, twoFactor: false } };
    const adult = await joined(head);
    const child = await joined(head, 'child');
    await answerNext(withoutTwoFactors);
    expect(await isFirstRoundOffered(head)).toBe(false);
    expect(await isFirstRoundOffered(adult)).toBe(true);
    await skipFirstRound(adult);
    expect(await isFirstRoundOffered(child)).toBe(true);
    await answerNext(child);
    expect((await answersIn(head.householdId)).map(({ memberId }) => memberId)).toEqual([
      head.member.id,
      child.member.id,
    ]);
    // Another household is another first round.
    const elsewhere = await founded('Birch Court');
    await joined(elsewhere);
    await withTasks(elsewhere, 'Windows', 'Oven');
    expect(await isFirstRoundOffered(elsewhere)).toBe(true);
  });

  it('is refused to a profile without an account, which never acts for itself', async () => {
    const head = await founded();
    await joined(head);
    const { Dishes, Ironing } = await withTasks(head, 'Dishes', 'Ironing');
    const profile = { ...head, member: { ...head.member, hasAccount: false } };
    const refused = { ok: false, error: 'not-allowed' };
    expect(await isFirstRoundOffered(profile)).toBe(false);
    expect(await viewFirstRound(profile, {})).toEqual(refused);
    expect(await answerFirstRound(profile, { tasks: [Dishes, Ironing], harder: Dishes })).toEqual(
      refused,
    );
    expect(await skipFirstRound(profile)).toEqual(refused);
    expect(await isFirstRoundOffered(head)).toBe(true);
  });
});

describe('a child without an account, on a device a head hands over (ADR-0007 §4, ADR-0010 §7)', () => {
  /** Adds a profile without an account to `head`'s household, and returns its member's ID. */
  const profile = async (head: Context, role: 'adult' | 'child' = 'child') => {
    const [row] = await inHousehold(db, head.householdId, (tx) =>
      tx
        .insert(members)
        .values({
          householdId: head.householdId,
          name: 'Mia',
          role,
          birthDate: role === 'child' ? '2018-05-01' : null,
        })
        .returning({ id: members.id }),
    );
    if (!row) throw new Error('No profile');
    return row.id;
  };
  const refused = { ok: false, error: 'not-allowed' };

  it('plays as themselves, and the head sees only that it was done', async () => {
    const head = await founded();
    const mia = await profile(head);
    expect(await firstRounds(head)).toEqual({ offered: false, children: [] });
    const { Dishes, Ironing } = await withTasks(head, 'Dishes', 'Ironing');
    expect(await firstRounds(head)).toEqual({
      offered: true,
      children: [{ child: mia, done: false }],
    });
    expect(await viewed(head, { member: mia })).toMatchObject({
      player: 'Mia',
      next: { question: 1, questions: 1 },
    });
    const answer = { member: mia, tasks: [Dishes, Ironing], harder: Ironing };
    expect(await answerFirstRound(head, answer)).toEqual({ ok: true });
    expect(await answersIn(head.householdId)).toMatchObject([
      { memberId: mia, harderTaskId: Ironing, easierTaskId: Dishes },
    ]);
    // The head's own round is untouched, and nothing says what Mia answered.
    expect(await firstRounds(head)).toEqual({
      offered: true,
      children: [{ child: mia, done: true }],
    });
    expect(await viewed(head, { member: mia })).toEqual({
      ok: true,
      household: 'Ash Lane',
      player: 'Mia',
      skipped: 0,
      next: null,
    });
    // Once it is done, nothing can be added to it.
    await withTasks(head, 'Vacuum');
    expect(await answerFirstRound(head, { ...answer, harder: Dishes })).toEqual({ ok: true });
    expect(await answersIn(head.householdId)).toHaveLength(1);
  });

  it('is for heads with two factors only, and only for such a child', async () => {
    const head = await founded();
    const { Dishes, Ironing } = await withTasks(head, 'Dishes', 'Ironing');
    const mia = await profile(head);
    const grown = await profile(head, 'adult');
    const adult = await joined(head);
    const child = await joined(head, 'child');
    const answer = { tasks: [Dishes, Ironing], harder: Ironing };
    const withoutTwoFactors = { ...head, member: { ...head.member, twoFactor: false } };
    for (const [context, member] of [
      [withoutTwoFactors, mia],
      [adult, mia],
      [child, mia],
      [head, grown],
      [head, adult.member.id],
      [head, child.member.id],
      [adult, head.member.id],
    ] as const) {
      expect(await viewFirstRound(context, { member })).toEqual(refused);
      expect(await answerFirstRound(context, { ...answer, member })).toEqual(refused);
    }
    expect((await firstRounds(head)).children).toEqual([{ child: mia, done: false }]);
    for (const context of [withoutTwoFactors, adult, child]) {
      expect((await firstRounds(context)).children).toEqual([]);
    }
    expect(await answersIn(head.householdId)).toEqual([]);
  });

  it('is nothing to another household, nor once the child was removed (TEST-4)', async () => {
    const head = await founded();
    const { Dishes, Ironing } = await withTasks(head, 'Dishes', 'Ironing');
    const mia = await profile(head);
    const birch = await founded('Birch Court');
    await joined(birch);
    await withTasks(birch, 'Windows', 'Oven');
    const missing = { ok: false, error: 'not-found' };
    const answer = { member: mia, tasks: [Dishes, Ironing], harder: Ironing };
    expect(await viewFirstRound(birch, { member: mia })).toEqual(missing);
    expect(await answerFirstRound(birch, answer)).toEqual(missing);
    expect(await firstRounds(birch)).toEqual({ offered: true, children: [] });
    await inHousehold(db, head.householdId, (tx) =>
      tx.update(members).set({ leftAt: new Date() }).where(eq(members.id, mia)),
    );
    expect(await viewFirstRound(head, { member: mia })).toEqual(missing);
    expect(await answerFirstRound(head, answer)).toEqual(missing);
    expect((await firstRounds(head)).children).toEqual([]);
    expect(await viewFirstRound(head, { member: 'mia' })).toEqual({ ok: false, error: 'invalid' });
  });

  it('tells nobody: no notification and nothing in the activity log (ADR-0003 §5)', async () => {
    const head = await founded();
    const { Dishes, Ironing } = await withTasks(head, 'Dishes', 'Ironing');
    const member = await profile(head);
    const told = () =>
      inHousehold(db, head.householdId, async (tx) => [
        await tx.select().from(notifications).orderBy(notifications.id),
        await tx.select().from(activityLog).orderBy(activityLog.id),
      ]);
    const before = await told();
    await answerFirstRound(head, { member, tasks: [Dishes, Ironing], harder: Ironing });
    expect(await told()).toEqual(before);
  });
});
