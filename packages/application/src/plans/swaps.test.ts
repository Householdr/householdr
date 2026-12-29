import {
  accounts,
  activityLog,
  assignments,
  comparisons,
  members,
  notifications,
  occurrences,
  plans,
  swaps,
  taskConstraints,
  tasks,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { wholePoints } from '@householdr/domain';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { householdBurdens } from '../burdens/household-burdens';
import { reportUnavailable } from '../availability/unavailability';
import { completeOccurrence } from '../completions/complete-occurrence';
import { undoCompletion } from '../completions/undo-completion';
import { endMembership } from '../households/end-membership';
import { membership } from '../households/membership';
import { releasePassed } from '../households/suspension';
import { draftPlan } from './draft-plan';
import { moveAssignment } from './move-assignment';
import { planningOf } from './planning';
import { publishPlan } from './publish-plan';
import { answerSwap, proposeSwap, withdrawSwap } from './swaps';
import { plannedHousehold, type PlannedHousehold } from './testing';
import { viewPlan } from './view-plan';

// Swaps between members (ADR-0002 §5), on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// The week of Monday 12 October 2026.
const week = '2026-10-12';

/**
 * A household with three chores any day of the week, its plan for `week` published and under
 * way: the clock reads Wednesday 14 October.
 */
const published = async () => {
  const h = await plannedHousehold(db);
  await h.task('Vacuum', 30, 'weekly', '2026-10-14');
  await h.task('Bathroom', 45, 'weekly', '2026-10-16');
  await h.task('Laundry', 60, 'weekly', '2026-10-13');
  await draftPlan(h.scheduler, { week });
  await publishPlan(h.scheduler, { week });
  h.clock.advance({ hours: 6 * 24 });
  return h;
};

/** The assignments of `week` by member name, with their ids, tasks and reasons. */
const assigned = async (h: PlannedHousehold) => {
  const rows = await h.inIt((tx) =>
    tx
      .select({ id: assignments.id, member: assignments.memberId, reason: assignments.reason })
      .from(assignments)
      .orderBy(assignments.id),
  );
  const of = (member: string) => rows.filter((row) => row.member === member);
  return { robin: of(h.robin), alex: of(h.alex) };
};

/** One of Alex's assignments in the plan of the week starting on `weekStart`. */
const alexs = async (h: PlannedHousehold, weekStart: string) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({ id: assignments.id, occurrence: assignments.occurrenceId })
      .from(assignments)
      .innerJoin(plans, eq(plans.id, assignments.planId))
      .where(and(eq(plans.weekStart, weekStart), eq(assignments.memberId, h.alex)))
      .orderBy(assignments.id),
  );
  if (!row) throw new Error('Alex has nothing');
  return row;
};

/** Whether another connection waits for a lock that the one with process id `pid` holds. */
const waitsFor = async (pid: number) => {
  const { rows } = await db.execute<{ waiting: boolean }>(
    sql`select exists (select 1 from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))) as waiting`,
  );
  return rows[0]?.waiting === true;
};

/** The task that `assignment` is of. */
const taskOf = async (h: PlannedHousehold, assignment: string) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({ id: occurrences.taskId })
      .from(assignments)
      .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
      .where(eq(assignments.id, assignment)),
  );
  if (!row) throw new Error('No task');
  return row.id;
};

/** Excludes `memberId` from the task that `assignment` is of. */
const exclude = async (h: PlannedHousehold, assignment: string, memberId: string) => {
  const taskId = await taskOf(h, assignment);
  await h.inIt((tx) =>
    tx
      .insert(taskConstraints)
      .values({ householdId: h.householdId, taskId, memberId, constraint: 'excluded' }),
  );
};

/** Everything a swap could change, or tell someone of, as stored: in one order, to compare it. */
const everything = (h: PlannedHousehold) =>
  h.inIt(async (tx) => ({
    swaps: await tx.select().from(swaps).orderBy(swaps.id),
    assignments: await tx.select().from(assignments).orderBy(assignments.id),
    plans: await tx.select().from(plans).orderBy(plans.id),
    notifications: await tx.select().from(notifications).orderBy(notifications.id),
    activity: await tx.select().from(activityLog).orderBy(activityLog.id),
  }));

describe('swaps (ADR-0002 §5)', () => {
  it('hands an occurrence off once the other accepts, showing each their own balance first', async () => {
    const h = await published();
    const { alex } = await assigned(h);
    const [give] = alex;
    if (!give) throw new Error('Alex has nothing');
    const proposed = await proposeSwap(h.adult, { from: h.alex, give: give.id, to: h.robin });
    if (!proposed.ok) throw new Error(proposed.error);
    const view = await viewPlan(h.head);
    if (!view.ok) throw new Error('Not viewed');
    const [swap] = view.swaps;
    expect(swap).toMatchObject({ mayAnswer: true, take: null, from: { id: h.alex } });
    // Robin goes ahead, Alex behind, each by what it costs them.
    expect((swap?.balance?.after ?? 0) - (swap?.balance?.now ?? 0)).toBeGreaterThan(0);
    const own = await viewPlan(h.adult);
    const [offered] = own.ok ? own.swaps : [];
    expect((offered?.balance?.after ?? 0) - (offered?.balance?.now ?? 0)).toBeLessThan(0);
    expect(await answerSwap(h.head, { swap: proposed.swapId, accept: true })).toEqual({ ok: true });
    const after = await assigned(h);
    expect(after.robin).toContainEqual({ id: give.id, member: h.robin, reason: 'swapped' });
    // Answered once: a second answer finds nothing waiting.
    expect(await answerSwap(h.head, { swap: proposed.swapId, accept: true })).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('shows an effect at the member’s own burden, whole, and nothing of the other’s (ADR-0003 §5)', async () => {
    const h = await published();
    const { alex, robin } = await assigned(h);
    const [give] = alex;
    const [take] = robin;
    if (!give || !take) throw new Error('Not both have one');
    const taskOf = async (assignment: string) => {
      const row = await h.inIt((tx) =>
        tx
          .select({ id: tasks.id, duration: tasks.duration })
          .from(assignments)
          .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
          .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
          .where(eq(assignments.id, assignment)),
      );
      if (!row[0]) throw new Error('No task');
      return row[0];
    };
    const [given, taken] = [await taskOf(give.id), await taskOf(take.id)];
    const proposed = await proposeSwap(h.adult, {
      from: h.alex,
      give: give.id,
      to: h.robin,
      take: take.id,
    });
    if (!proposed.ok) throw new Error(proposed.error);
    /** The swaps as the plan shows them to `context`. */
    const seen = async (context: typeof h.head) => {
      const view = await viewPlan(context);
      if (!view.ok) throw new Error('Not viewed');
      return view.swaps;
    };
    const [alexs, robins] = [await seen(h.adult), await seen(h.head)];
    // Robin finds the task offered harder than their own, every time they are asked, after the plan
    // was published: so their own still costs what it does in the plan (ADR-0003 §4).
    await h.inIt((tx) =>
      tx.insert(comparisons).values(
        Array.from({ length: 5 }, () => ({
          householdId: h.householdId,
          memberId: h.robin,
          harderTaskId: given.id,
          easierTaskId: taken.id,
          answeredAt: new Date('2026-10-14T08:00:00Z'),
        })),
      ),
    );
    // That changes what Robin sees, and nothing that Alex does.
    expect(await seen(h.adult)).toEqual(alexs);
    const after = await seen(h.head);
    expect(after).not.toEqual(robins);
    const burdenOf = await h.inIt((tx) =>
      householdBurdens(tx, Temporal.PlainDate.from('2026-10-14')),
    );
    const cost = (task: typeof given) => task.duration * burdenOf(task.id, h.robin);
    expect(cost(taken)).not.toBe(taken.duration);
    expect(after).toEqual([
      {
        id: proposed.swapId,
        from: { id: h.alex, name: 'Alex' },
        to: { id: h.robin, name: 'Robin' },
        give: give.id,
        take: take.id,
        balance: { now: 0, after: wholePoints(cost(given) - taken.duration) },
        mayAnswer: true,
        mayWithdraw: false,
      },
    ]);
  });

  it('trades one occurrence for another, or changes nothing when declined', async () => {
    const h = await published();
    const { robin, alex } = await assigned(h);
    const [give] = alex;
    const [take] = robin;
    if (!give || !take) throw new Error('Not both have one');
    const declined = await proposeSwap(h.adult, {
      from: h.alex,
      give: give.id,
      to: h.robin,
      take: take.id,
    });
    if (!declined.ok) throw new Error(declined.error);
    // Offered once at a time.
    expect(await proposeSwap(h.adult, { from: h.alex, give: give.id, to: h.robin })).toEqual({
      ok: false,
      error: 'already-proposed',
    });
    expect(await answerSwap(h.head, { swap: declined.swapId, accept: false })).toEqual({
      ok: true,
    });
    expect(await assigned(h)).toEqual({ robin, alex });
    const traded = await proposeSwap(h.adult, {
      from: h.alex,
      give: give.id,
      to: h.robin,
      take: take.id,
    });
    if (!traded.ok) throw new Error(traded.error);
    await answerSwap(h.head, { swap: traded.swapId, accept: true });
    const after = await assigned(h);
    expect(after.robin.map((a) => a.id)).toContain(give.id);
    expect(after.alex.map((a) => a.id)).toContain(take.id);
  });

  it('takes the same offer sent twice as one', async () => {
    const h = await published();
    const { robin, alex } = await assigned(h);
    const [give] = alex;
    const [take] = robin;
    if (!give || !take) throw new Error('Not both have one');
    for (const choice of [{ to: h.robin }, { to: h.robin, take: take.id }]) {
      const offer = { from: h.alex, give: give.id, ...choice };
      const first = await proposeSwap(h.adult, offer);
      if (!first.ok) throw new Error(first.error);
      const before = await everything(h);
      expect(await proposeSwap(h.adult, offer)).toEqual(first);
      expect(await everything(h)).toEqual(before);
      // Once it is answered, offering it again is a new offer.
      await answerSwap(h.head, { swap: first.swapId, accept: false });
      const again = await proposeSwap(h.adult, offer);
      if (!again.ok) throw new Error(again.error);
      expect(again.swapId).not.toBe(first.swapId);
      await answerSwap(h.head, { swap: again.swapId, accept: false });
    }
  });

  it('shows a swap nobody answered until its week is over (ADR-0002 §5, clarification)', async () => {
    const h = await published();
    const { robin, alex } = await assigned(h);
    const [give] = alex;
    const [take] = robin;
    if (!give || !take) throw new Error('Not both have one');
    const input = { from: h.alex, give: give.id, to: h.robin, take: take.id };
    const proposed = await proposeSwap(h.adult, input);
    if (!proposed.ok) throw new Error(proposed.error);
    const shown = async (context: PlannedHousehold['head']) => {
      const view = await viewPlan(context);
      if (!view.ok) throw new Error('Not viewed');
      return view.swaps.map(({ id }) => id);
    };
    // Sunday 18 October, 23:59 in Brussels, and a minute later.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-18T21:59:00Z')));
    for (const context of [h.head, h.adult])
      expect(await shown(context)).toEqual([proposed.swapId]);
    h.clock.advance({ minutes: 1 });
    for (const context of [h.head, h.adult]) expect(await shown(context)).toEqual([]);
  });

  it('is for the members themselves, or a head for a profile, which is logged (ADR-0018 §5)', async () => {
    const h = await published();
    const { robin, alex } = await assigned(h);
    const [give] = alex;
    const [own] = robin;
    if (!give || !own) throw new Error('Not both have one');
    // A head doesn't offer another adult's occurrence, nor answer for them.
    expect(await proposeSwap(h.head, { from: h.alex, give: give.id, to: h.robin })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    const proposed = await proposeSwap(h.head, { from: h.robin, give: own.id, to: h.alex });
    if (!proposed.ok) throw new Error(proposed.error);
    expect(await answerSwap(h.head, { swap: proposed.swapId, accept: true })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    // Once Alex is a profile without an account, a head acts for them, and it is logged.
    await h.inIt((tx) => tx.update(members).set({ accountId: null }).where(eq(members.id, h.alex)));
    expect(await answerSwap(h.head, { swap: proposed.swapId, accept: true })).toEqual({ ok: true });
    const logged = await h.inIt((tx) =>
      tx.select({ action: activityLog.action, subject: activityLog.subjectId }).from(activityLog),
    );
    expect(logged).toEqual([{ action: 'swap.answered', subject: h.alex }]);
  });

  it('shows no balance to a head who only acts for the profiles in it (ADR-0003 §5)', async () => {
    const h = await published();
    const [give] = (await assigned(h)).alex;
    if (!give) throw new Error('Alex has nothing');
    // Alex is a profile without an account now, and so is Sam.
    const [sam] = await h.inIt(async (tx) => {
      await tx.update(members).set({ accountId: null }).where(eq(members.id, h.alex));
      return tx
        .insert(members)
        .values({ householdId: h.householdId, name: 'Sam', role: 'adult' })
        .returning({ id: members.id });
    });
    if (!sam) throw new Error('No Sam');
    const proposed = await proposeSwap(h.head, { from: h.alex, give: give.id, to: sam.id });
    expect(proposed.ok).toBe(true);
    const view = await viewPlan(h.head);
    expect(view.ok && view.swaps).toMatchObject([{ mayAnswer: true, balance: null }]);
  });

  it.each(['adult', 'head'] as const)(
    'is between its two members, not for another %s',
    async (role) => {
      const h = await published();
      const [give] = (await assigned(h)).alex;
      if (!give) throw new Error('Alex has nothing');
      const [account] = await db
        .insert(accounts)
        .values({ name: 'sam', email: `sam-${crypto.randomUUID()}@example.org`, culture: 'en-BE' })
        .returning({ id: accounts.id });
      if (!account) throw new Error('No account');
      await h.inIt((tx) =>
        tx
          .insert(members)
          .values({ householdId: h.householdId, name: 'Sam', role, accountId: account.id }),
      );
      const sam = await membership(h.head, account.id, h.householdId);
      if (!sam) throw new Error('No Sam');
      const proposed = await proposeSwap(h.adult, { from: h.alex, give: give.id, to: h.robin });
      expect(proposed.ok).toBe(true);
      expect(await viewPlan(h.head)).toMatchObject({ ok: true, swaps: [{ mayAnswer: true }] });
      const seen = await viewPlan({ ...h.head, member: { ...sam, twoFactor: true } });
      expect(seen.ok && seen.swaps).toEqual([]);
    },
  );

  it.each([
    [
      'done already',
      async (h: PlannedHousehold) => {
        const { occurrence } = await alexs(h, week);
        expect(await completeOccurrence(h.adult, { occurrence })).toMatchObject({ ok: true });
        return week;
      },
    ],
    [
      'in a draft',
      async (h: PlannedHousehold) => {
        await draftPlan(h.scheduler, { week: '2026-10-19' });
        return '2026-10-19';
      },
    ],
    [
      'in a week that is over',
      (h: PlannedHousehold) => {
        // Monday 19 October, the day after the week's last.
        h.clock.advance({ hours: 5 * 24 });
        return Promise.resolve(week);
      },
    ],
  ])('refuses one %s, and changes nothing', async (_, prepare) => {
    const h = await published();
    const { id: give } = await alexs(h, await prepare(h));
    const before = await everything(h);
    expect(await proposeSwap(h.adult, { from: h.alex, give, to: h.robin })).toEqual({
      ok: false,
      error: 'not-swappable',
    });
    expect(await everything(h)).toEqual(before);
  });

  it('refuses what isn’t theirs, or another household’s (TEST-4)', async () => {
    const h = await published();
    const elsewhere = await published();
    const [theirs] = (await assigned(elsewhere)).alex;
    const [own] = (await assigned(h)).robin;
    if (!theirs || !own) throw new Error('Nothing to swap');
    expect(await proposeSwap(h.adult, { from: h.alex, give: theirs.id, to: h.robin })).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(await proposeSwap(h.adult, { from: h.alex, give: own.id, to: h.robin })).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(await proposeSwap(h.adult, { from: h.alex, give: own.id, to: h.alex })).toEqual({
      ok: false,
      error: 'invalid',
    });
  });

  it('offers nothing to a former member (ADR-0005 §4)', async () => {
    const h = await published();
    const [own] = (await assigned(h)).robin;
    if (!own) throw new Error('Robin has nothing');
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ leftAt: new Date(), accountId: null, sharePercent: null })
        .where(eq(members.id, h.alex)),
    );
    expect(await proposeSwap(h.head, { from: h.robin, give: own.id, to: h.alex })).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('waits for a member leaving at the same moment, then offers them nothing (ADR-0019 §6)', async () => {
    const h = await published();
    const [own] = (await assigned(h)).robin;
    if (!own) throw new Error('Robin has nothing');
    let proposing: ReturnType<typeof proposeSwap> | undefined;
    await h.inIt(async (tx) => {
      // Alex leaves as leaving does, under the household's planning lock, and hasn't committed yet.
      const planning = await planningOf(tx, { lock: true });
      const now = h.clock.now();
      await endMembership(tx, { householdId: h.householdId, planning, now }, h.alex, {
        showsName: true,
      });
      const {
        rows: [self],
      } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      if (!self) throw new Error('No process id');
      // Robin proposes meanwhile: the proposal waits for the leave, where finishing first would
      // leave a swap waiting with a former member.
      const proposal = { settled: false };
      proposing = proposeSwap(h.head, { from: h.robin, give: own.id, to: h.alex }).finally(() => {
        proposal.settled = true;
      });
      while (!proposal.settled && !(await waitsFor(self.pid))) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(proposal.settled).toBe(false);
    });
    expect(await proposing).toEqual({ ok: false, error: 'not-found' });
  });
});

describe('withdrawing a swap (ADR-0002 §5, clarification)', () => {
  /** That household, with Alex's offer to Robin of one of Alex's chores, which waits. */
  const offered = async () => {
    const h = await published();
    const [give] = (await assigned(h)).alex;
    if (!give) throw new Error('Alex has nothing');
    const offer = { from: h.alex, give: give.id, to: h.robin };
    const proposed = await proposeSwap(h.adult, offer);
    if (!proposed.ok) throw new Error(proposed.error);
    return { h, offer, swap: proposed.swapId };
  };

  it('closes the offer of whoever proposed it, who can offer the same again, and tells nobody', async () => {
    const { h, offer, swap } = await offered();
    const before = await everything(h);
    const view = await viewPlan(h.adult);
    expect(view.ok && view.swaps).toMatchObject([{ mayAnswer: false, mayWithdraw: true }]);
    expect(await withdrawSwap(h.adult, { swap })).toEqual({ ok: true });
    const after = await everything(h);
    expect(after.swaps).toMatchObject([{ id: swap, status: 'void' }]);
    expect({ ...after, swaps: [] }).toEqual({ ...before, swaps: [] });
    for (const context of [h.head, h.adult]) {
      const plan = await viewPlan(context);
      expect(plan.ok && plan.swaps).toEqual([]);
    }
    // It can neither be answered nor withdrawn any more.
    const gone = { ok: false, error: 'not-found' };
    expect(await answerSwap(h.head, { swap, accept: true })).toEqual(gone);
    expect(await withdrawSwap(h.adult, { swap })).toEqual(gone);
    expect(await proposeSwap(h.adult, offer)).toMatchObject({ ok: true });
  });

  it('is for the proposer, or a head for a profile, which is logged (ADR-0018 §5)', async () => {
    const { h, swap } = await offered();
    // Robin, a head and the one it is offered to, answers it instead.
    const view = await viewPlan(h.head);
    expect(view.ok && view.swaps).toMatchObject([{ mayAnswer: true, mayWithdraw: false }]);
    const before = await everything(h);
    const refused = { ok: false, error: 'not-allowed' };
    expect(await withdrawSwap(h.head, { swap })).toEqual(refused);
    expect(await everything(h)).toEqual(before);
    // Once Alex is a profile without an account, a head acts for them, and it is logged.
    await h.inIt((tx) => tx.update(members).set({ accountId: null }).where(eq(members.id, h.alex)));
    expect(await withdrawSwap(h.head, { swap })).toEqual({ ok: true });
    const logged = await h.inIt((tx) =>
      tx.select({ action: activityLog.action, subject: activityLog.subjectId }).from(activityLog),
    );
    expect(logged).toEqual([{ action: 'swap.withdrawn', subject: h.alex }]);
  });

  it('is for a child with an account themself, not for a head (ADR-0010 §7)', async () => {
    const { h, swap } = await offered();
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2014-10-13' })
        .where(eq(members.id, h.alex)),
    );
    const refused = { ok: false, error: 'not-allowed' };
    expect(await withdrawSwap(h.head, { swap })).toEqual(refused);
    const child = { ...h.adult, member: { ...h.adult.member, role: 'child' as const } };
    const view = await viewPlan(child);
    expect(view.ok && view.swaps).toMatchObject([{ mayAnswer: false, mayWithdraw: true }]);
    expect(await withdrawSwap(child, { swap })).toEqual({ ok: true });
    const logged = await h.inIt((tx) => tx.select({ id: activityLog.id }).from(activityLog));
    expect(logged).toEqual([]);
  });

  it('finds nothing of another household, or that isn’t a swap (TEST-4)', async () => {
    const { h, swap } = await offered();
    const elsewhere = await published();
    const before = await everything(h);
    const gone = { ok: false, error: 'not-found' };
    expect(await withdrawSwap(elsewhere.head, { swap })).toEqual(gone);
    expect(await withdrawSwap(h.adult, { swap: crypto.randomUUID() })).toEqual(gone);
    expect(await withdrawSwap(h.adult, { swap: 'dishes' })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(await everything(h)).toEqual(before);
  });
});

describe('an offer whose task is done or changes hands (ADR-0002 §5, clarification)', () => {
  /**
   * That household, with a chore of Alex's offered to Robin for one of Robin's, which waits, and
   * what completing, moving and answering need of it.
   */
  const trading = async () => {
    const h = await published();
    const rows = await h.inIt((tx) =>
      tx
        .select({
          id: assignments.id,
          member: assignments.memberId,
          occurrence: assignments.occurrenceId,
          version: assignments.version,
        })
        .from(assignments),
    );
    const give = rows.find(({ member }) => member === h.alex);
    const take = rows.find(({ member }) => member === h.robin);
    if (!give || !take) throw new Error('Not both have one');
    const offer = { from: h.alex, give: give.id, to: h.robin, take: take.id };
    const proposed = await proposeSwap(h.adult, offer);
    if (!proposed.ok) throw new Error(proposed.error);
    return { h, give, take, offer, swap: proposed.swapId };
  };
  type Trading = Awaited<ReturnType<typeof trading>>;

  /** Expects that the offer is gone for both, as one withdrawn, and that nobody was told of it. */
  const expectClosed = async ({ h, swap }: Trading) => {
    const { swaps, notifications } = await everything(h);
    expect(swaps).toMatchObject([{ id: swap, status: 'void' }]);
    expect(swaps[0]?.answeredAt).toBeInstanceOf(Date);
    expect(
      notifications.map(({ kind }) => kind).filter((kind) => kind.startsWith('swap.')),
    ).toEqual(['swap.proposed']);
    for (const context of [h.head, h.adult]) {
      const plan = await viewPlan(context);
      expect(plan.ok && plan.swaps).toEqual([]);
    }
    const gone = { ok: false, error: 'not-found' };
    expect(await answerSwap(h.head, { swap, accept: true })).toEqual(gone);
    expect(await withdrawSwap(h.adult, { swap })).toEqual(gone);
  };

  it('closes as its proposer does the task, and stays closed when that is undone', async () => {
    const t = await trading();
    const done = await completeOccurrence(t.h.adult, { occurrence: t.give.occurrence });
    if (!done.ok) throw new Error(done.error);
    await expectClosed(t);
    expect(await undoCompletion(t.h.adult, { completion: done.completionId })).toEqual({
      ok: true,
    });
    await expectClosed(t);
    expect(await proposeSwap(t.h.adult, t.offer)).toMatchObject({ ok: true });
  });

  it('closes as the task asked for in return is done', async () => {
    const t = await trading();
    expect(await completeOccurrence(t.h.head, { occurrence: t.take.occurrence })).toMatchObject({
      ok: true,
    });
    await expectClosed(t);
  });

  it('closes as a head marks it done for them, on the last day of its week', async () => {
    const t = await trading();
    t.h.clock.advance(t.h.clock.now().until(Temporal.Instant.from('2026-10-18T18:00:00Z')));
    expect(
      await completeOccurrence(t.h.head, { occurrence: t.give.occurrence, doers: [t.h.alex] }),
    ).toMatchObject({ ok: true });
    await expectClosed(t);
  });

  it('closes as a child does it, before anyone approved that (ADR-0006 §4)', async () => {
    const t = await trading();
    await t.h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2014-10-13', needsApproval: true })
        .where(eq(members.id, t.h.alex)),
    );
    const child = { ...t.h.adult, member: { ...t.h.adult.member, role: 'child' as const } };
    expect(await completeOccurrence(child, { occurrence: t.give.occurrence })).toMatchObject({
      ok: true,
    });
    const credits = await t.h.inIt((tx) => tx.query.completionCredits.findMany());
    expect(credits).toMatchObject([{ approval: 'pending' }]);
    await expectClosed(t);
  });

  it('closes when they can’t today, and whoever has the task now can offer it', async () => {
    const t = await trading();
    expect(await reportUnavailable(t.h.adult, { member: t.h.alex, lastDay: '2026-10-18' })).toEqual(
      { ok: true },
    );
    await expectClosed(t);
    expect(
      await proposeSwap(t.h.head, { from: t.h.robin, give: t.give.id, to: t.h.alex }),
    ).toMatchObject({ ok: true });
  });

  it.each(['give', 'take'] as const)('closes as a head moves what it would %s', async (side) => {
    const t = await trading();
    const to = side === 'give' ? t.h.robin : t.h.alex;
    const { id: assignment, version } = t[side];
    expect(await moveAssignment(t.h.head, { assignment, version, member: to })).toEqual({
      ok: true,
    });
    await expectClosed(t);
  });

  it('closes as its task becomes nobody’s, its time over while the household was paused', async () => {
    const t = await trading();
    const now = t.h.clock.now();
    await t.h.inIt(async (tx) => {
      await tx
        .update(assignments)
        .set({ windowEnd: new Date(now.epochMilliseconds) })
        .where(eq(assignments.id, t.give.id));
      await releasePassed(tx, { since: now.subtract({ hours: 24 }), now });
    });
    await expectClosed(t);
  });

  it('leaves an offer of another task waiting', async () => {
    const t = await trading();
    const rows = await everything(t.h);
    const other = rows.assignments.find(({ id }) => id !== t.give.id && id !== t.take.id);
    expect(await completeOccurrence(t.h.head, { occurrence: other?.occurrenceId })).toMatchObject({
      ok: true,
    });
    expect((await everything(t.h)).swaps).toMatchObject([{ status: 'pending' }]);
  });
});

describe('swaps of a task that isn’t for someone (ADR-0001 §3, ADR-0002 §5, clarification)', () => {
  /** A published plan, with a task of Alex's and one of Robin's to swap. */
  const swappable = async () => {
    const h = await published();
    const { robin, alex } = await assigned(h);
    const [give] = alex;
    const [take] = robin;
    if (!give || !take) throw new Error('Not both have one');
    const trade = { from: h.alex, give: give.id, to: h.robin, take: take.id };
    return { h, give: give.id, take: take.id, trade };
  };

  it('refuses the proposer one they are excluded from', async () => {
    const { h, take, trade } = await swappable();
    await exclude(h, take, h.alex);
    const before = await everything(h);
    expect(await proposeSwap(h.adult, trade)).toEqual({ ok: false, error: 'not-for-them' });
    expect(await everything(h)).toEqual(before);
  });

  it('refuses a child under the minimum age, unless a head allows it', async () => {
    const { h, take, trade } = await swappable();
    const taskId = await taskOf(h, take);
    // Alex is 11 on the week's first day, and 12 a day later.
    await h.inIt(async (tx) => {
      await tx
        .update(members)
        .set({ role: 'child', birthDate: '2014-10-13' })
        .where(eq(members.id, h.alex));
      await tx.update(tasks).set({ minimumAge: 12 }).where(eq(tasks.id, taskId));
    });
    expect(await proposeSwap(h.adult, trade)).toEqual({ ok: false, error: 'not-for-them' });
    await h.inIt((tx) =>
      tx.insert(taskConstraints).values({
        householdId: h.householdId,
        taskId,
        memberId: h.alex,
        constraint: 'allowed',
      }),
    );
    expect(await proposeSwap(h.adult, trade)).toMatchObject({ ok: true });
  });

  it('refuses whoever accepts one they are excluded from, and shows the proposer nothing of it', async () => {
    const { h, give } = await swappable();
    await exclude(h, give, h.robin);
    // Offering it says nothing: only heads see constraints, and Alex isn't one.
    const proposed = await proposeSwap(h.adult, { from: h.alex, give, to: h.robin });
    if (!proposed.ok) throw new Error(proposed.error);
    const before = await everything(h);
    const seen = await viewPlan(h.adult);
    expect(await answerSwap(h.head, { swap: proposed.swapId, accept: true })).toEqual({
      ok: false,
      error: 'not-for-them',
    });
    // As if nobody had answered: no state, date, version, notification or entry differs.
    expect(await everything(h)).toEqual(before);
    expect(await viewPlan(h.adult)).toEqual(seen);
    expect(await answerSwap(h.head, { swap: proposed.swapId, accept: false })).toEqual({
      ok: true,
    });
  });

  it('closes one whose proposer was excluded since, as for any other reason', async () => {
    const { h, take, trade } = await swappable();
    const proposed = await proposeSwap(h.adult, trade);
    if (!proposed.ok) throw new Error(proposed.error);
    await exclude(h, take, h.alex);
    const before = await assigned(h);
    expect(await answerSwap(h.head, { swap: proposed.swapId, accept: true })).toEqual({
      ok: false,
      error: 'gone',
    });
    expect(await assigned(h)).toEqual(before);
    const after = await everything(h);
    expect(after.swaps).toMatchObject([{ status: 'void' }]);
    expect(after.notifications).toContainEqual(
      expect.objectContaining({ memberId: h.alex, kind: 'swap.closed' }),
    );
  });
});
