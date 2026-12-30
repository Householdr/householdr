import { createHash, randomBytes } from 'node:crypto';
import {
  accounts,
  assignments,
  calendarAddresses,
  households,
  members,
  suspensions,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { addTask } from '../tasks/add-task';
import { managedTestAccount } from '../testing';
import { isChildAnywhere } from './child-account';
import { ownCalendar, type CalendarEntry } from './own-calendar';

// Someone's own tasks at a private address (ADR-0041), on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const week = '2026-10-12';

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, member)));
  if (!row?.accountId) throw new Error('No account');
  return row.accountId;
};

/** Gives `member` an address, and returns its token. */
const address = async (h: PlannedHousehold, member: string) => {
  const token = randomBytes(32).toString('base64url');
  await db.insert(calendarAddresses).values({
    accountId: await accountOf(h, member),
    tokenHash: createHash('sha256').update(token).digest('base64url'),
    madeOn: '2026-10-08',
  });
  return token;
};

/** Gives everything in the plan to `member`. */
const giveAll = (h: PlannedHousehold, member: string) =>
  h.inIt((tx) => tx.update(assignments).set({ memberId: member }));

/** Adds cooking on Wednesday evening, from 14 October, which rolls over if nobody does it. */
const cook = async (h: PlannedHousehold, frequency: string) => {
  const added = await addTask(h.head, {
    name: 'Cook',
    duration: 45,
    frequency,
    start: '2026-10-14',
    onMiss: 'roll over',
    when: 'set',
    fromDay: 0,
    fromTime: '17:00',
    toDay: 0,
    toTime: '18:30',
  });
  if (!added.ok) throw new Error(JSON.stringify(added));
};

const drafted = async (h: PlannedHousehold, of = week) => {
  const made = await draftPlan(h.scheduler, { week: of });
  if (!made.ok) throw new Error(made.error);
};
const publish = async (h: PlannedHousehold, of = week) => {
  const published = await publishPlan(h.scheduler, { week: of });
  if (!published.ok) throw new Error(published.error);
};

/** A household with a published plan for next week, whose one task, any time that week, is Alex's. */
const planned = async (options?: Parameters<typeof plannedHousehold>[1]) => {
  const h = await plannedHousehold(db, options);
  await h.task('Dust', 15, 'weekly', week);
  await drafted(h);
  await giveAll(h, h.alex);
  await publish(h);
  return h;
};

const seenBy = async (h: PlannedHousehold, token: unknown) =>
  (await ownCalendar({ db, clock: h.clock }, token))?.entries ?? null;

/** An entry as text: its kind, its tasks, and when. */
const shown = (entry: CalendarEntry) => {
  const tasks = entry.kind === 'week' ? entry.tasks : [entry.task];
  const names = tasks.map(({ name }) => name).sort();
  return `${entry.kind} ${names.join('+')} ${entry.start.toString()} ${entry.end.toString()}`;
};

describe('ownCalendar (ADR-0041 §1)', () => {
  it('shows a task at set times for its window, one with a deadline until it, and the rest together', async () => {
    const h = await plannedHousehold(db);
    await h.task('Dust', 15, 'weekly', week);
    await h.task('Vacuum', 30, 'weekly', week);
    await h.oneOff('Return the books', 10, '2026-10-13', { deadline: '2026-10-15' });
    await cook(h, 'weekly');
    await drafted(h);
    await giveAll(h, h.alex);
    await publish(h);
    const entries = await seenBy(h, await address(h, h.alex));
    expect(entries?.map(shown).sort()).toEqual([
      'days Return the books 2026-10-12 2026-10-16',
      'times Cook 2026-10-14T17:00:00+02:00[Europe/Brussels] 2026-10-14T18:30:00+02:00[Europe/Brussels]',
      'week Dust+Vacuum 2026-10-12 2026-10-19',
    ]);
    expect(entries?.every(({ household }) => household === null)).toBe(true);
    // Each under an id of its own.
    expect(new Set(entries?.map(({ id }) => id)).size).toBe(3);
  });

  it('shows one that comes several times a week on its days (ADR-0038 §1)', async () => {
    const h = await plannedHousehold(db);
    await h.task('Dust', 15, 'weekly', week);
    await h.task('Dinner', 30, 'daily', week);
    await cook(h, 'weekly');
    await drafted(h);
    await giveAll(h, h.alex);
    await publish(h);
    const token = await address(h, h.alex);
    const times =
      'times Cook 2026-10-14T17:00:00+02:00[Europe/Brussels] 2026-10-14T18:30:00+02:00[Europe/Brussels]';
    const entries = await seenBy(h, token);
    expect(entries?.map(shown).sort()).toEqual([
      ...[12, 13, 14, 15, 16, 17, 18].map(
        (day) => `days Dinner 2026-10-${String(day)} 2026-10-${String(day + 1)}`,
      ),
      times,
      'week Dust 2026-10-12 2026-10-19',
    ]);
    expect(new Set(entries?.map(({ id }) => id)).size).toBe(9);
  });

  it('shows one counted from when it was last done from the day it is due (ADR-0004 §8)', async () => {
    const h = await plannedHousehold(db);
    await h.task('Dust', 15, 'weekly', week);
    await h.sinceLastDone('Laundry', 30, { count: 9, unit: 'days' }, '2026-10-15');
    await h.sinceLastDone('Oven', 30, { count: 9, unit: 'days' }, week);
    await drafted(h);
    await giveAll(h, h.alex);
    await publish(h);
    expect((await seenBy(h, await address(h, h.alex)))?.map(shown).sort()).toEqual([
      'days Laundry 2026-10-15 2026-10-19',
      'week Dust+Oven 2026-10-12 2026-10-19',
    ]);
  });

  it('puts one at set times that was carried over with those of any time that week', async () => {
    const h = await plannedHousehold(db);
    await cook(h, 'biweekly');
    await drafted(h);
    await publish(h);
    h.clock.advance(Temporal.Duration.from({ hours: 11 * 24 }));
    await drafted(h, '2026-10-19');
    await giveAll(h, h.alex);
    await publish(h, '2026-10-19');
    const entries = await seenBy(h, await address(h, h.alex));
    expect(entries?.map(shown)).toEqual(['week Cook 2026-10-19 2026-10-26']);
  });

  it('keeps an entry’s id, and has only what is theirs, whoever else has tasks', async () => {
    const h = await planned();
    const [alex, robin] = [await address(h, h.alex), await address(h, h.robin)];
    const before = await seenBy(h, alex);
    expect(before?.map(shown)).toEqual(['week Dust 2026-10-12 2026-10-19']);
    expect(await seenBy(h, alex)).toEqual(before);
    expect(await seenBy(h, robin)).toEqual([]);
    await giveAll(h, h.robin);
    expect(await seenBy(h, alex)).toEqual([]);
    expect((await seenBy(h, robin))?.map(shown)).toEqual(['week Dust 2026-10-12 2026-10-19']);
  });

  it('leaves a draft out, also for a head, who sees it on the page', async () => {
    const h = await plannedHousehold(db);
    await h.task('Dust', 15, 'weekly', week);
    await drafted(h);
    await giveAll(h, h.robin);
    const token = await address(h, h.robin);
    expect(await seenBy(h, token)).toEqual([]);
    await publish(h);
    expect(await seenBy(h, token)).toHaveLength(1);
  });

  it('names the households of someone in more than one, and drops one they left or that closed', async () => {
    const [ash, birch] = [await planned(), await planned()];
    const alex = await accountOf(ash, ash.alex);
    await birch.inIt(async (tx) => {
      await tx.update(households).set({ name: 'Birch Road' });
      await tx.update(members).set({ accountId: alex }).where(eq(members.id, birch.alex));
    });
    const token = await address(ash, ash.alex);
    const names = async () => (await seenBy(ash, token))?.map(({ household }) => household).sort();
    expect(await names()).toEqual(['Ash Lane', 'Birch Road']);
    await birch.inIt((tx) => tx.update(households).set({ closedAt: new Date() }));
    expect(await names()).toEqual([null]);
    await ash.inIt((tx) =>
      tx
        .update(members)
        .set({ accountId: null, leftAt: new Date() })
        .where(eq(members.id, ash.alex)),
    );
    expect(await names()).toEqual([]);
  });

  it('doesn’t count as opening the household or using the account (§2)', async () => {
    const h = await planned();
    const token = await address(h, h.alex);
    const long = '2026-01-01';
    await h.inIt((tx) => tx.update(households).set({ lastOpenedOn: long }));
    const alex = await accountOf(h, h.alex);
    await db.update(accounts).set({ lastUsedOn: long }).where(eq(accounts.id, alex));
    expect(await seenBy(h, token)).toHaveLength(1);
    const [household] = await h.inIt((tx) =>
      tx.select({ on: households.lastOpenedOn }).from(households),
    );
    const [account] = await db
      .select({ on: accounts.lastUsedOn })
      .from(accounts)
      .where(eq(accounts.id, alex));
    expect([household?.on, account?.on]).toEqual([long, long]);
  });
});

describe('an address that doesn’t work (ADR-0041 §2, §3)', () => {
  it('is one that was never made or has ended, or isn’t one at all', async () => {
    const h = await planned();
    const token = await address(h, h.alex);
    expect(await seenBy(h, token)).not.toBeNull();
    await db.delete(calendarAddresses);
    const never = randomBytes(32).toString('base64url');
    for (const wrong of [token, never, '', `${never}\0`, undefined]) {
      expect(await seenBy(h, wrong)).toBeNull();
    }
  });

  it('is one of a child, also when they turn out to be one later', async () => {
    const h = await planned();
    const token = await address(h, h.alex);
    expect(await seenBy(h, token)).toHaveLength(1);
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2014-03-02' })
        .where(eq(members.id, h.alex)),
    );
    expect(await seenBy(h, token)).toBeNull();
  });

  it('is one of a child’s account in no household, managed or their own, until they are 18', async () => {
    const h = await planned();
    const accountId = await accountOf(h, h.alex);
    const token = await address(h, h.alex);
    const set = (birthDate: string | null) =>
      db.update(accounts).set({ birthDate }).where(eq(accounts.id, accountId));
    await set('2012-03-02');
    expect(await seenBy(h, token)).toBeNull();
    await set(null);
    expect(await seenBy(h, token)).toHaveLength(1);
    const mia = await managedTestAccount(db);
    expect(await isChildAnywhere(db, mia)).toBe(true);
    // At 18 it has no birth date any more, but stays managed until they take it over.
    await db.update(accounts).set({ birthDate: null }).where(eq(accounts.id, mia));
    expect(await isChildAnywhere(db, mia)).toBe(true);
  });

  it('is one of someone suspended, until that is lifted', async () => {
    const h = await planned();
    const token = await address(h, h.alex);
    const accountId = await accountOf(h, h.alex);
    await db
      .insert(suspensions)
      .values({ accountId, reason: 'misuse', caseNumber: '1', suspendedAt: new Date() });
    expect(await seenBy(h, token)).toBeNull();
    await db.update(suspensions).set({ endedAt: new Date() });
    expect(await seenBy(h, token)).toHaveLength(1);
  });

  it('goes with the account', async () => {
    const h = await planned();
    await address(h, h.alex);
    const accountId = await accountOf(h, h.alex);
    await h.inIt((tx) => tx.update(members).set({ accountId: null }).where(eq(members.id, h.alex)));
    await db.delete(accounts).where(eq(accounts.id, accountId));
    const left = await db.$count(calendarAddresses, eq(calendarAddresses.accountId, accountId));
    expect(left).toBe(0);
  });
});
