import {
  accounts,
  activityLog,
  awayPeriods,
  householdPaused,
  households,
  members,
  startedHouseholds,
  suspensions,
  type Database,
  type SuspensionReason,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { recordingLogger } from '../testing';
import { deleteClosedHouseholds } from './closed-households';
import { acceptInvitation, openInvitation } from './invitations';
import { membership } from './membership';
import { closePausedHousehold, inviteHeadAgain } from './paused-households';
import { resumeInHouseholds, suspendInHouseholds } from './suspension';

// What the operator does for a paused household (ADR-0030 §4), on a real database (TEST-11).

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

const notPaused = { ok: false, error: 'not-paused' };

const newAccount = async () => {
  const [row] = await db
    .insert(accounts)
    .values({
      name: 'robin again',
      email: `again-${crypto.randomUUID()}@example.org`,
      emailVerified: true,
      culture: 'en-BE',
    })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  return row.id;
};

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({ id: accounts.id, email: accounts.email })
      .from(members)
      .innerJoin(accounts, eq(accounts.id, members.accountId))
      .where(eq(members.id, member)),
  );
  if (!row) throw new Error('No account.');
  return row;
};

const suspend = async (h: PlannedHousehold, member: string, reason: SuspensionReason) => {
  const { id: accountId } = await accountOf(h, member);
  const suspendedAt = new Date(h.clock.now().epochMilliseconds);
  await db.transaction(async (tx) => {
    await tx.insert(suspensions).values({ accountId, reason, caseNumber: '1', suspendedAt });
    await suspendInHouseholds(tx, h.clock, accountId);
  });
};

/** Robin's household, paused: Alex and then Robin, its head, were suspended. */
const paused = async (reason: SuspensionReason = 'lost-access') => {
  const h = await plannedHousehold(db);
  await suspend(h, h.alex, 'taken-over');
  await suspend(h, h.robin, reason);
  const robin = await accountOf(h, h.robin);
  const context = { db, clock: h.clock };
  return { h, robin, context, head: { household: h.householdId, email: robin.email } };
};

const isPaused = (h: PlannedHousehold) => h.inIt((tx) => householdPaused(tx, h.householdId));

describe('inviting the head of a paused household again (ADR-0030 §4)', () => {
  it('gives another account the profile and the head role, and the household resumes', async () => {
    const { h, context, head } = await paused();
    const invited = await inviteHeadAgain(context, head);
    if (!invited.ok) throw new Error(`Not invited: ${invited.error}`);
    expect(await isPaused(h)).toBe(true);
    h.clock.advance({ hours: 48 });
    const account = await newAccount();
    expect(await acceptInvitation({ ...context, queue }, account, invited.token)).toEqual({
      ok: true,
      householdId: h.householdId,
    });
    expect((await accountOf(h, h.robin)).id).toBe(account);
    expect(await isPaused(h)).toBe(false);
    expect(await startedHouseholds(db)).toContain(h.householdId);
    // Head, who acts as one once they have two factors (ADR-0010 §3).
    expect(await membership(context, account, h.householdId)).toEqual({
      id: h.robin,
      role: 'head',
      hasAccount: true,
      twoFactor: false,
    });
    // The days it was paused count as away, and nothing in the log says who did what.
    const away = await h.inIt((tx) => tx.select().from(awayPeriods));
    expect(away).toMatchObject([{ firstDay: '2026-10-08' }]);
    expect(await h.inIt((tx) => tx.select().from(activityLog))).toEqual([]);
    // The link works once.
    expect(
      await acceptInvitation({ ...context, queue }, await newAccount(), invited.token),
    ).toEqual({ ok: false, error: 'expired' });
  });

  it('is only for a suspended head of a paused household, and not after misuse', async () => {
    const { h, context, head } = await paused();
    const alex = await accountOf(h, h.alex);
    expect(await inviteHeadAgain(context, { ...head, email: alex.email })).toEqual({
      ok: false,
      error: 'not-head',
    });
    for (const household of [crypto.randomUUID(), 'not a household', undefined]) {
      expect(await inviteHeadAgain(context, { ...head, household })).toEqual(notPaused);
    }
    const misused = await paused('misuse');
    expect(await inviteHeadAgain(misused.context, misused.head)).toEqual({
      ok: false,
      error: 'misuse',
    });
    const goesOn = await plannedHousehold(db);
    const { email } = await accountOf(goesOn, goesOn.robin);
    expect(
      await inviteHeadAgain({ db, clock: goesOn.clock }, { household: goesOn.householdId, email }),
    ).toEqual(notPaused);
  });

  it('stops working once the household resumed in another way', async () => {
    const { h, robin, context, head } = await paused();
    const invited = await inviteHeadAgain(context, head);
    if (!invited.ok) throw new Error(`Not invited: ${invited.error}`);
    await db.transaction((tx) =>
      resumeInHouseholds(tx, h.clock, robin.id, async () => {
        await tx
          .update(suspensions)
          .set({ endedAt: new Date(h.clock.now().epochMilliseconds) })
          .where(eq(suspensions.accountId, robin.id));
      }),
    );
    expect(await openInvitation(context, invited.token)).toBeNull();
    expect(
      await acceptInvitation({ ...context, queue }, await newAccount(), invited.token),
    ).toEqual({ ok: false, error: 'expired' });
    expect((await accountOf(h, h.robin)).id).toBe(robin.id);
  });
});

describe('closing a paused household (ADR-0030 §4)', () => {
  it('says since when it is paused, and is deleted 14 days later like any closed one', async () => {
    const { h, context } = await paused();
    const household = h.householdId;
    const since = h.clock.now();
    h.clock.advance({ hours: 180 * 24 });
    for (const preview of [true, true, false]) {
      expect(await closePausedHousehold(context, { household }, { preview })).toEqual({
        ok: true,
        since,
        closed: false,
      });
    }
    expect(await closePausedHousehold(context, { household }, { preview: false })).toEqual(
      notPaused,
    );
    const left = () => h.inIt((tx) => tx.select({ id: households.id }).from(households));
    await deleteClosedHouseholds({ ...context, logger: recordingLogger() });
    expect(await left()).toHaveLength(1);
    h.clock.advance({ hours: 15 * 24 });
    await deleteClosedHouseholds({ ...context, logger: recordingLogger() });
    expect(await left()).toEqual([]);
  });

  it('refuses one that goes on', async () => {
    const h = await plannedHousehold(db);
    const input = { household: h.householdId };
    expect(await closePausedHousehold({ db, clock: h.clock }, input, { preview: false })).toEqual(
      notPaused,
    );
  });
});
