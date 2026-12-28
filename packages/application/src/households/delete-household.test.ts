import {
  accounts,
  activityLog,
  assignments,
  households,
  members,
  notifications,
  suspensions,
  type Database,
} from '@householdr/db';
import { idleQueue, testDatabase } from '@householdr/db/testing';
import { asc, eq, ne } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountDeletionOf, deleteAccount } from '../accounts/delete-account';
import { closedQuestions } from '../notifications/about';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { agreeToDeletion, cancelHouseholdDeletion, householdDeletionOf } from './delete-household';
import { leaveHousehold, leaveOptions } from './leave';
import { membership, viewHousehold, type HouseholdContext } from './membership';
import { stepDown, stepDownOptions } from './step-down';
import { answerHeadRole } from './succession';
import { suspendInHouseholds } from './suspension';

// Deleting a household by its heads (ADR-0012 §6, clarifications), on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

type Agreeing = Parameters<typeof agreeToDeletion>[0];

const recent = (context: HouseholdContext): Agreeing => ({
  queue: idleQueue,
  ...context,
  recentSignIn: true,
});

/** Robin and Alex, both heads with two factors, and each as they act. */
async function twoHeads() {
  const h = await plannedHousehold(db);
  await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
  const alex = recent({ ...h.adult, member: { ...h.adult.member, role: 'head', twoFactor: true } });
  return { h, robin: recent(h.head), alex };
}

const closedAt = async (h: PlannedHousehold) => {
  const [row] = await h.inIt((tx) => tx.select({ at: households.closedAt }).from(households));
  return row?.at ?? null;
};

const isClosed = async (h: PlannedHousehold) => (await closedAt(h)) !== null;

/** What the activity log says, oldest first: the action and who did it. */
const logged = (h: PlannedHousehold) =>
  h.inIt(async (tx) => {
    const rows = await tx
      .select({ action: activityLog.action, actor: activityLog.actorId })
      .from(activityLog)
      .orderBy(asc(activityLog.at), asc(activityLog.id));
    return rows.map(({ action, actor }) => [action, actor]);
  });

const told = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx
      .select({
        member: notifications.memberId,
        pushAfter: notifications.pushAfter,
        emailAfter: notifications.emailAfter,
      })
      .from(notifications)
      .where(eq(notifications.kind, 'deletion.started')),
  );

/** Agrees from a page opened just before. */
const agree = async (context: Agreeing) => {
  const page = await householdDeletionOf(context);
  return agreeToDeletion(context, { step: page.ok ? page.step : 'start' });
};

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.account) throw new Error('No account.');
  return row.account;
};

describe('agreeToDeletion (ADR-0012 §6, clarification)', () => {
  it('closes the household at once for its only head', async () => {
    const h = await plannedHousehold(db);
    const robin = recent(h.head);
    expect(await householdDeletionOf(robin)).toEqual({
      ok: true,
      household: 'Ash Lane',
      started: false,
      agreed: false,
      waitsFor: [],
      step: 'start-closes',
      confirm: false,
    });
    expect(await agreeToDeletion(robin, { step: 'start-closes' })).toEqual({
      ok: true,
      closed: true,
    });
    expect(await closedAt(h)).toEqual(new Date('2026-10-08T08:00:00Z'));
    expect(await logged(h)).toEqual([['deletion.started', h.robin]]);
    // Nobody opens it any more, and the other members aren't told.
    expect(await told(h)).toEqual([]);
    const account = await accountOf(h, h.robin);
    expect(await membership({ db, clock: h.clock }, account, h.householdId)).toBeNull();
    // Sent twice, the second finds a household it can no longer act in.
    expect(await agreeToDeletion(robin, { step: 'start-closes' })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
  });

  it('waits for every other head, whom it tells, and closes once the last one agrees', async () => {
    const { h, robin, alex } = await twoHeads();
    expect(await householdDeletionOf(robin)).toMatchObject({ waitsFor: ['Alex'], step: 'start' });
    expect(await agree(robin)).toEqual({ ok: true, closed: false });
    expect(await isClosed(h)).toBe(false);
    const now = new Date('2026-10-08T08:00:00Z');
    expect(await told(h)).toEqual([{ member: h.alex, pushAfter: now, emailAfter: now }]);
    // The household's page asks the other head, and says to this one that it waits.
    const asked = { deletion: { agreed: false, mayAct: true } };
    expect(await viewHousehold(robin)).toMatchObject({ deletion: { agreed: true, mayAct: true } });
    expect(await viewHousehold(alex)).toMatchObject(asked);
    expect(await householdDeletionOf(robin)).toMatchObject({ agreed: true, waitsFor: ['Alex'] });
    // Agreeing again changes nothing (CODE-19).
    expect(await agree(robin)).toEqual({ ok: true, closed: false });
    expect(await householdDeletionOf(alex)).toMatchObject({ waitsFor: [], step: 'confirm-closes' });
    h.clock.advance({ hours: 1 });
    expect(await agree(alex)).toEqual({ ok: true, closed: true });
    expect(await closedAt(h)).toEqual(new Date('2026-10-08T09:00:00Z'));
    expect(await logged(h)).toEqual([
      ['deletion.started', h.robin],
      ['deletion.confirmed', h.alex],
    ]);
    expect(await told(h)).toHaveLength(1);
  });

  it('asks whoever becomes head meanwhile too', async () => {
    const { h, robin, alex } = await twoHeads();
    const sam = await h.inIt(async (tx) => {
      const [row] = await tx
        .insert(members)
        .values({ householdId: h.householdId, name: 'Sam', role: 'adult' })
        .returning({ id: members.id });
      if (!row) throw new Error('No Sam.');
      return row.id;
    });
    await agree(robin);
    const page = await householdDeletionOf(alex);
    await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, sam)));
    // The page Alex saw said that the household closes.
    expect(await agreeToDeletion(alex, { step: page.ok && page.step })).toEqual({
      ok: false,
      error: 'changed',
    });
    expect(await agree(alex)).toEqual({ ok: true, closed: false });
    expect(await householdDeletionOf(alex)).toMatchObject({ waitsFor: ['Sam'] });
  });

  it('needs a recent sign-in, and what the page sends', async () => {
    const h = await plannedHousehold(db);
    const old = { ...h.head, recentSignIn: false };
    expect(await householdDeletionOf(old)).toMatchObject({ confirm: true });
    expect(await agree(old)).toEqual({ ok: false, error: 'not-recent' });
    expect(await agreeToDeletion(recent(h.head), {})).toEqual({ ok: false, error: 'invalid' });
    expect(await isClosed(h)).toBe(false);
  });

  it('is only for heads with two factors, in their own household', async () => {
    const { h, robin, alex } = await twoHeads();
    const child = { ...h.adult.member, role: 'child' as const };
    const contexts = [
      recent(h.adult),
      recent({ ...h.adult, member: child }),
      recent({ ...alex, member: { ...alex.member, twoFactor: false } }),
      // A head of another household, and one who stepped down since the request came in.
      recent({ ...(await twoHeads()).robin, householdId: h.householdId }),
    ];
    for (const context of contexts) {
      const refused = { ok: false, error: 'not-allowed' };
      expect(await householdDeletionOf(context)).toEqual(refused);
      expect(await agreeToDeletion(context, { step: 'start' })).toEqual(refused);
      expect(await cancelHouseholdDeletion(context)).toEqual(refused);
    }
    expect(await logged(h)).toEqual([]);
    // A head without two factors is told that it waits for them.
    await agree(robin);
    const alexWithout = { ...alex, member: { ...alex.member, twoFactor: false } };
    const waiting = { deletion: { agreed: false, mayAct: false } };
    expect(await viewHousehold(alexWithout)).toMatchObject(waiting);
    // Members who aren't heads see it in the activity log only (ADR-0018 §5).
    await h.inIt((tx) => tx.update(members).set({ role: 'adult' }).where(eq(members.id, h.alex)));
    expect(await viewHousehold(h.adult)).toMatchObject({ deletion: null });
  });

  it('starts once when two heads start at the same moment (TEST-10)', async () => {
    const { h, robin, alex } = await twoHeads();
    const results = await Promise.all(
      [robin, alex].map((context) => agreeToDeletion(context, { step: 'start' })),
    );
    // The second would have closed it, which its page didn't say.
    expect(results.map(({ ok }) => ok).sort()).toEqual([false, true]);
    expect(await isClosed(h)).toBe(false);
    expect(await logged(h)).toHaveLength(1);
  });
});

describe('cancelHouseholdDeletion (ADR-0012 §6, clarification)', () => {
  it('lets any head cancel it, without a recent sign-in, after which it starts anew', async () => {
    const { h, robin, alex } = await twoHeads();
    await agree(robin);
    h.clock.advance({ minutes: 1 });
    expect(await cancelHouseholdDeletion({ ...alex, ...{ recentSignIn: false } })).toEqual({
      ok: true,
    });
    // With none to cancel, nothing is logged.
    expect(await cancelHouseholdDeletion(robin)).toEqual({ ok: true });
    expect(await logged(h)).toEqual([
      ['deletion.started', h.robin],
      ['deletion.cancelled', h.alex],
    ]);
    expect(await householdDeletionOf(alex)).toMatchObject({ started: false, step: 'start' });
    // What was still waiting to be sent about it is dropped (ADR-0014 §2, clarification).
    const dropped = await h.inIt(async (tx) => {
      const rows = await tx.select().from(notifications);
      return closedQuestions(tx, rows, h.clock.now());
    });
    expect(dropped.size).toBe(1);
  });

  it('either cancels it or finds it closed when the last head agrees at that moment', async () => {
    const { h, robin, alex } = await twoHeads();
    await agree(robin);
    const [cancelled, agreed] = await Promise.all([
      cancelHouseholdDeletion(robin),
      agreeToDeletion(alex, { step: 'confirm-closes' }),
    ]);
    expect(cancelled.ok).toBe(!agreed.ok);
    expect(await isClosed(h)).toBe(agreed.ok);
  });
});

describe('a head who goes while the household is being deleted (ADR-0012 §6, clarification)', () => {
  it('closes it as the only one who hasn’t agreed leaves, still shown as they chose', async () => {
    const { h, robin, alex } = await twoHeads();
    await agree(robin);
    expect(await leaveOptions(alex)).toMatchObject({ expected: 'agreed', successors: null });
    const stale = await leaveHousehold(alex, { shownAs: 'name', expected: '' });
    expect(stale).toEqual({ ok: false, error: 'changed' });
    expect(await leaveHousehold(alex, { shownAs: 'name', expected: 'agreed' })).toEqual({
      ok: true,
      closed: true,
    });
    expect(await isClosed(h)).toBe(true);
    const rows = await h.inIt((tx) =>
      tx
        .select({
          name: members.name,
          showsName: members.showsName,
          agreed: members.agreedToDelete,
        })
        .from(members)
        .orderBy(asc(members.name)),
    );
    // A member with nothing to keep is gone; Robin can restore it.
    expect(rows).toContainEqual({ name: 'Robin', showsName: false, agreed: true });
  });

  it('either starts it or sees the other head leave when both happen at once (TEST-10)', async () => {
    const { h, robin, alex } = await twoHeads();
    // Each page said that the household stays, so whoever comes second changes nothing.
    const [agreed, left] = await Promise.all([
      agreeToDeletion(robin, { step: 'start' }),
      leaveHousehold(alex, { shownAs: 'name', expected: '' }),
    ]);
    expect(agreed.ok).toBe(!left.ok);
    expect(agreed.ok ? left : agreed).toEqual({ ok: false, error: 'changed' });
    expect(await isClosed(h)).toBe(false);
  });

  it('waits with closing it for 7 days after a recovery with a code (ADR-0030 §2)', async () => {
    const { h, robin, alex } = await twoHeads();
    await agree(robin);
    const recoveredAt = new Date('2026-10-08T07:00:00Z');
    const waitsUntil = new Date('2026-10-15T07:00:00Z');
    const account = await accountOf(h, h.alex);
    await db.update(accounts).set({ recoveredAt, waitsUntil }).where(eq(accounts.id, account));
    const waits = { ok: false, error: 'recovery-wait' };
    expect(await leaveHousehold(alex, { shownAs: 'name', expected: 'agreed' })).toEqual(waits);
    expect(await stepDown(alex, { expected: 'closes' })).toEqual(waits);
    expect(await isClosed(h)).toBe(false);
    // Leaving as the only head who agreed closes nothing, so it can be done at once.
    await cancelHouseholdDeletion(robin);
    await agree(alex);
    expect(await leaveHousehold(alex, { shownAs: 'name', expected: '' })).toEqual({ ok: true });
  });

  it('lets it lapse when the only one who agreed leaves', async () => {
    const { h, robin, alex } = await twoHeads();
    await agree(robin);
    expect(await leaveOptions(robin)).toMatchObject({ expected: '' });
    await leaveHousehold(robin, { shownAs: 'former member', expected: '' });
    expect(await isClosed(h)).toBe(false);
    expect(await householdDeletionOf(alex)).toMatchObject({ started: false });
  });

  it('closes it as the only one who hasn’t agreed steps down, which the page says', async () => {
    const { h, robin, alex } = await twoHeads();
    await agree(robin);
    expect(await stepDownOptions(alex)).toMatchObject({ expected: 'closes' });
    expect(await stepDown(alex, { expected: 'at once' })).toEqual({ ok: false, error: 'changed' });
    expect(await stepDown(alex, { expected: 'closes' })).toEqual({
      ok: true,
      waits: false,
      closed: true,
    });
    expect(await isClosed(h)).toBe(true);
  });

  it('lets it lapse when the only one who agreed steps down', async () => {
    const { h, robin, alex } = await twoHeads();
    await agree(robin);
    expect(await stepDown(robin, { expected: 'at once' })).toEqual({ ok: true, waits: false });
    expect(await isClosed(h)).toBe(false);
    expect(await householdDeletionOf(alex)).toMatchObject({
      started: false,
      step: 'start-closes',
    });
  });

  it('cancels it when someone declines being head, which says nothing of closing', async () => {
    const { h, robin, alex } = await twoHeads();
    await h.inIt((tx) => tx.update(members).set({ namedHead: true }).where(eq(members.id, h.alex)));
    await agree(robin);
    expect(await answerHeadRole(alex, { answer: 'decline' })).toEqual({ ok: true });
    expect(await isClosed(h)).toBe(false);
    expect(await householdDeletionOf(robin)).toMatchObject({ started: false });
  });

  it('cancels it when a head is suspended, whether or not they had agreed', async () => {
    for (const whose of ['robin', 'alex'] as const) {
      const { h, robin, alex } = await twoHeads();
      await agree(robin);
      const accountId = await accountOf(h, h[whose]);
      await db.transaction(async (tx) => {
        const suspendedAt = new Date(h.clock.now().epochMilliseconds);
        await tx
          .insert(suspensions)
          .values({ accountId, reason: 'taken-over', caseNumber: '1', suspendedAt });
        await suspendInHouseholds(tx, h.clock, accountId);
      });
      expect(await isClosed(h)).toBe(false);
      const other = whose === 'robin' ? alex : robin;
      expect(await householdDeletionOf(other)).toMatchObject({ started: false, waitsFor: [] });
    }
  });
});

describe('deleting an account (ADR-0010 §10, ADR-0012 §6, clarifications)', () => {
  const deleting = async (h: PlannedHousehold, member: string) => ({
    db,
    clock: h.clock,
    queue: idleQueue,
    account: await accountOf(h, member),
    recentSignIn: true,
    holdAccount: () => Promise.resolve('held' as const),
  });
  const remove = async (context: Awaited<ReturnType<typeof deleting>>) => {
    const page = await accountDeletionOf(context);
    if (!page.ok) throw new Error('No page.');
    const { expected } = page;
    return deleteAccount(context, { shownAs: 'former member', expected });
  };

  it('closes a household every other head agreed to delete, which its page says', async () => {
    const { h, robin } = await twoHeads();
    await agree(robin);
    const context = await deleting(h, h.alex);
    expect(await accountDeletionOf(context)).toMatchObject({
      households: [{ household: 'Ash Lane', closes: false, agreed: true, nextHead: null }],
    });
    expect(await remove(context)).toEqual({ ok: true });
    expect(await isClosed(h)).toBe(true);
  });

  it('only ends the membership in a household that is closed already', async () => {
    const h = await plannedHousehold(db);
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    expect((await draftPlan(h.head, { week: '2026-10-12' })).ok).toBe(true);
    await agree(recent(h.head));
    const closed = await closedAt(h);
    h.clock.advance({ hours: 5 });
    expect(await remove(await deleting(h, h.robin))).toEqual({ ok: true });
    // Alex isn't made head, and it closed when it did. The draft no longer counts on Robin.
    expect(
      await h.inIt((tx) =>
        tx.select({ role: members.role }).from(members).where(ne(members.id, h.robin)),
      ),
    ).toEqual([{ role: 'adult' }]);
    const drafted = await h.inIt((tx) =>
      tx.selectDistinct({ member: assignments.memberId }).from(assignments),
    );
    expect(drafted).toEqual([{ member: h.alex }]);
    expect(await closedAt(h)).toEqual(closed);
  });

  it('clears what closing clears, in a household that is closed already', async () => {
    const h = await plannedHousehold(db, { started: '2026-10-05', startedNow: true });
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    expect((await draftPlan(h.head, { week: '2026-10-05' })).ok).toBe(true);
    const plan = await h.plan('2026-10-05');
    await publishPlan(h.head, { week: '2026-10-05', version: plan?.version });
    await h.inIt((tx) => tx.update(assignments).set({ memberId: h.robin }));
    await agree(recent(h.head));
    const closed = await closedAt(h);
    h.clock.advance({ hours: 1 });
    expect(await remove(await deleting(h, h.robin))).toEqual({ ok: true });
    const kept = await h.inIt((tx) =>
      tx
        .selectDistinct({ member: assignments.memberId, on: assignments.unlistedOn })
        .from(assignments),
    );
    // Whatever could still be done went to Alex.
    expect(kept).toContainEqual({ member: h.alex, on: null });
    expect(kept.filter(({ on }) => on !== null)).toEqual([]);
    expect(await closedAt(h)).toEqual(closed);
  });

  it('can still be done once the week of the household’s only draft is over', async () => {
    const h = await plannedHousehold(db);
    await h.task('Dishes', 20, 'daily', '2026-10-12');
    expect((await draftPlan(h.head, { week: '2026-10-12' })).ok).toBe(true);
    await agree(recent(h.head));
    // Monday 19 October, still within the 14 days.
    h.clock.advance({ hours: 11 * 24 });
    for (const member of [h.robin, h.alex]) {
      expect(await remove(await deleting(h, member))).toEqual({ ok: true });
    }
    const accountsLeft = await h.inIt((tx) =>
      tx.select({ account: members.accountId }).from(members),
    );
    // The draft isn't made again and names them, so their records stay, without an account.
    expect(accountsLeft).toEqual([{ account: null }, { account: null }]);
  });
});
