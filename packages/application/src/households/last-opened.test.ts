import { households, members, suspensions, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { lastOpenedOn } from '../testing';
import { agreeToDeletion } from './delete-household';
import { householdAccess } from './membership';
import { restoreHousehold } from './restore-household';
import { resumeInHouseholds, suspendInHouseholds } from './suspension';

// The day a household was last opened (ADR-0012 §2, §5, clarifications), on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.account) throw new Error('No account.');
  return row.account;
};

const lastOpened = (h: PlannedHousehold) => lastOpenedOn(db, h.householdId);

/** A household last opened on 1 September 2026; the clock reads 8 October 2026, 08:00 in UTC. */
const unopened = async (options?: Parameters<typeof plannedHousehold>[1]) => {
  const h = await plannedHousehold(db, options);
  await h.inIt((tx) => tx.update(households).set({ lastOpenedOn: '2026-09-01' }));
  const [robin, alex] = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
  const visit = (account: string, opens = true) =>
    householdAccess({ db, clock: h.clock }, account, h.householdId, { opens });
  return { h, robin, alex, visit };
};

const setSuspended = async (h: PlannedHousehold, accountId: string) => {
  await db.transaction(async (tx) => {
    const suspendedAt = new Date(h.clock.now().epochMilliseconds);
    await tx
      .insert(suspensions)
      .values({ accountId, reason: 'taken-over', caseNumber: '1', suspendedAt });
    await suspendInHouseholds(tx, h.clock, accountId);
  });
};

const lift = (h: PlannedHousehold, accountId: string) =>
  db.transaction((tx) =>
    resumeInHouseholds(tx, h.clock, accountId, async () => {
      await tx
        .update(suspensions)
        .set({ endedAt: new Date(h.clock.now().epochMilliseconds) })
        .where(eq(suspensions.accountId, accountId));
    }),
  );

describe('the day a household was last opened (ADR-0012 §2, clarification)', () => {
  it('is the day any member with an account gets in, in UTC', async () => {
    const { h, alex, visit } = await unopened();
    expect(await visit(alex)).toMatchObject({ id: h.alex, role: 'adult' });
    expect(await lastOpened(h)).toBe('2026-10-08');
    // 01:30 the next day in Brussels, still the same one in UTC.
    h.clock.advance({ hours: 15, minutes: 30 });
    await visit(alex);
    expect(await lastOpened(h)).toBe('2026-10-08');
    h.clock.advance({ minutes: 30 });
    await visit(alex);
    expect(await lastOpened(h)).toBe('2026-10-09');
  });

  it('is written once a day', async () => {
    const { h, robin, alex, visit } = await unopened();
    const written = async () => {
      const { rows } = await h.inIt((tx) => tx.execute('select xmin::text from households'));
      return rows;
    };
    await visit(alex);
    const first = await written();
    await visit(alex);
    await visit(robin);
    expect(await written()).toEqual(first);
  });

  it('stays when nobody opens it: someone who isn’t a member, or an open page checked again', async () => {
    const { h, robin, visit } = await unopened();
    const other = await unopened();
    expect(await visit(other.robin)).toBeNull();
    expect(await visit(robin, false)).toMatchObject({ id: h.robin });
    expect(await lastOpened(h)).toBe('2026-09-01');
  });

  it('doesn’t make a page wait while the household is held: the next request keeps it', async () => {
    const { h, robin, visit } = await unopened();
    await h.inIt(async (tx) => {
      await tx.select({ id: households.id }).from(households).for('no key update');
      expect(await visit(robin)).toMatchObject({ id: h.robin });
    });
    expect(await lastOpened(h)).toBe('2026-09-01');
    await visit(robin);
    expect(await lastOpened(h)).toBe('2026-10-08');
  });

  it('is kept by several members at once', async () => {
    const { h, robin, alex, visit } = await unopened();
    await Promise.all([visit(robin), visit(alex), visit(robin), visit(alex)]);
    expect(await lastOpened(h)).toBe('2026-10-08');
  });
});

describe('inactivity after nobody could open the household (ADR-0012 §5, clarification)', () => {
  it.each(['2026-10-12', null])('starts again when a pause ends, started %s', async (started) => {
    const { h, robin, alex } = await unopened({ started });
    await setSuspended(h, alex);
    await setSuspended(h, robin);
    h.clock.advance({ hours: 90 * 24 });
    await lift(h, robin);
    expect(await lastOpened(h)).toBe('2027-01-06');
  });

  it('goes on when a suspension that didn’t pause it ends', async () => {
    const { h, alex } = await unopened();
    await setSuspended(h, alex);
    h.clock.advance({ hours: 90 * 24 });
    await lift(h, alex);
    expect(await lastOpened(h)).toBe('2026-09-01');
  });

  it('starts again when a head restores it', async () => {
    const { h, robin } = await unopened();
    const head = { ...h.head, recentSignIn: true };
    expect(await agreeToDeletion(head, { step: 'start-closes' })).toMatchObject({ closed: true });
    h.clock.advance({ hours: 24 });
    const restoring = { db, clock: h.clock, account: robin };
    expect(await restoreHousehold(restoring, h.householdId)).toEqual({ ok: true });
    expect(await lastOpened(h)).toBe('2026-10-09');
  });
});
