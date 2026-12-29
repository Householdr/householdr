import {
  accounts,
  areas,
  assignments,
  awayPeriods,
  households,
  ledgerEntries,
  members,
  schedules,
  taskConstraints,
  tasks,
  type Database,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAwayPeriod, removeAwayPeriod } from '../availability/absences';
import { completeOccurrence } from '../completions/complete-occurrence';
import { undoCompletion } from '../completions/undo-completion';
import { addAdult } from '../households/add-adult';
import { addChild } from '../households/add-child';
import { invite } from '../households/invitations';
import { leaveHousehold, leaveOptions } from '../households/leave';
import { removeMember } from '../households/remove-member';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { forgetListedReminders } from '../notifications/expired';
import { morningEmailFailed, queueDueEmails } from '../notifications/morning-email';
import { changeShare } from '../shares/shares';
import { addTask } from '../tasks/add-task';
import { editTask } from '../tasks/edit-task';
import { removeTask } from '../tasks/remove-task';
import { lockWaits, recordingLogger, settableFlags } from '../testing';
import { draftPlan } from './draft-plan';
import { moveAssignment } from './move-assignment';
import { planningOf } from './planning';
import { publishPlan } from './publish-plan';
import { answerSwap, proposeSwap, withdrawSwap } from './swaps';
import { plannedHousehold, type PlannedHousehold } from './testing';

// What the household's planning lock makes wait, and what it lets through (`planningOf`), on a real
// database (TEST-10, TEST-11). Each test holds a row until what it started waits, so the overlap is
// always the same.

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const week = '2026-10-12';
const blocked = (count: number) => expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(count);

/** Robin's household with Kim, an adult without an account. */
const withKim = async () => {
  const h = await plannedHousehold(db);
  const [added] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({
        householdId: h.householdId,
        name: 'Kim',
        role: 'adult',
        joinedAt: new Date('2026-10-01T00:00:00Z'),
      })
      .returning({ id: members.id }),
  );
  if (!added) throw new Error('No Kim');
  return { ...h, kim: added.id, recent: { ...h.head, recentSignIn: true } };
};

/**
 * That household with one weekly chore, given to `whose` in the plan published for `week`, on
 * Wednesday 14 October.
 */
const published = async (whose: 'robin' | 'kim') => {
  const h = await withKim();
  await h.task('Vacuum', 30, 'weekly', '2026-10-14');
  await draftPlan(h.scheduler, { week });
  const member = whose === 'kim' ? h.kim : h.robin;
  await h.inIt((tx) => tx.update(assignments).set({ memberId: member, cost: 30 }));
  await publishPlan(h.scheduler, { week });
  h.clock.advance({ hours: 6 * 24 });
  const [chore] = await h.inIt((tx) => tx.select().from(assignments));
  if (!chore) throw new Error('No assignment');
  return { ...h, chore };
};

/**
 * What `first` and `second` come to, started in that order while `hold` keeps a row from them, each
 * once the one before waits.
 */
const overlapping = async (
  h: PlannedHousehold,
  hold: (tx: Transaction) => Promise<unknown>,
  first: () => Promise<unknown>,
  second: () => Promise<unknown>,
) => {
  let both!: Promise<PromiseSettledResult<unknown>[]>;
  await h.inIt(async (tx) => {
    await hold(tx);
    const one = first();
    both = Promise.allSettled([one]);
    await blocked(1);
    both = Promise.allSettled([one, second()]);
    await blocked(2);
  });
  return both;
};

/** Holds the household so that even what only refers to it waits. */
const holdHousehold = (tx: Transaction) => tx.select().from(households).for('update');
const holdMember = (id: string) => (tx: Transaction) =>
  tx.select().from(members).where(eq(members.id, id)).for('update');
const holdAssignment = (id: string) => (tx: Transaction) =>
  tx.select().from(assignments).where(eq(assignments.id, id)).for('update');

const done = { status: 'fulfilled', value: { ok: true } };

describe('the morning e-mails’ lists wait for a change to the household (ADR-0014 §5)', () => {
  const flags = settableFlags();
  const lists = (h: PlannedHousehold) => ({
    db,
    clock: h.clock,
    flags,
    pushOffered: false,
    logger: recordingLogger(),
  });
  /** `work` and Robin leaving, with an assignment and a member that both change. */
  const leaving = async (work: (h: Awaited<ReturnType<typeof published>>) => Promise<unknown>) => {
    const h = await published('robin');
    return overlapping(
      h,
      holdHousehold,
      () => leaveHousehold(h.head, { shownAs: 'name' }),
      () => work(h),
    );
  };

  it('planning the first ones', async () => {
    const queue = { send: () => Promise.resolve(null) } as unknown as JobQueue;
    const both = await leaving((h) => queueDueEmails({ ...lists(h), queue }));
    expect(both.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
  });

  it('giving one back that couldn’t be sent', async () => {
    const both = await leaving((h) =>
      morningEmailFailed(lists(h), {
        household: h.householdId,
        member: h.robin,
        taken: [],
        listed: [h.chore.occurrenceId],
        overview: false,
        summaries: [],
      }),
    );
    expect(both.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
  });

  it('forgetting what they no longer need', async () => {
    const both = await leaving((h) => forgetListedReminders(lists(h)));
    expect(both.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
  });
});

describe('two changes to one member at the same moment never deadlock', () => {
  const moved = (h: Awaited<ReturnType<typeof published>>, to: string) =>
    moveAssignment(h.head, { assignment: h.chore.id, version: h.chore.version, member: to });

  it('moving a task to a profile, and making its invitation link', async () => {
    const h = await published('robin');
    const both = await overlapping(
      h,
      holdHousehold,
      () => moved(h, h.kim),
      () => invite(h.head, { member: h.kim }),
    );
    expect(both).toMatchObject([done, done]);
  });

  it('changing a profile’s share, and making its invitation link', async () => {
    const h = await published('robin');
    const both = await overlapping(
      h,
      holdHousehold,
      () => changeShare(h.head, { member: h.kim, percent: 50, version: 1 }),
      () => invite(h.head, { member: h.kim }),
    );
    expect(both).toMatchObject([done, done]);
  });

  it('moving a task off a profile, and removing it', async () => {
    const h = await published('kim');
    const both = await overlapping(
      h,
      holdMember(h.alex),
      () => moved(h, h.alex),
      () => removeMember(h.recent, { member: h.kim }),
    );
    expect(both).toMatchObject([done, done]);
  });

  /** Robin offers the chore to Kim, whom Robin then answers for. */
  const offered = async () => {
    const h = await published('robin');
    const swap = await proposeSwap(h.head, { from: h.robin, give: h.chore.id, to: h.kim });
    if (!swap.ok) throw new Error(swap.error);
    return { ...h, accept: () => answerSwap(h.head, { swap: swap.swapId, accept: true }) };
  };

  it('changing a profile’s share, and accepting a swap for it', async () => {
    const h = await offered();
    const both = await overlapping(
      h,
      holdHousehold,
      () => changeShare(h.head, { member: h.kim, percent: 50, version: 1 }),
      h.accept,
    );
    expect(both).toMatchObject([done, done]);
  });

  it('accepting a swap for a profile, and removing it', async () => {
    const h = await offered();
    const both = await overlapping(h, holdAssignment(h.chore.id), h.accept, () =>
      removeMember(h.recent, { member: h.kim }),
    );
    expect(both).toMatchObject([done, done]);
  });
});

describe('the last head and another adult leaving at the same moment (ADR-0018 §2, clarification)', () => {
  // From pages opened before either left, unless said otherwise.
  const robinLeaves = (h: PlannedHousehold, successor = '') =>
    leaveHousehold(h.head, { shownAs: 'name', successor, expected: h.alex });
  const alexLeaves = (h: PlannedHousehold, expected = '') =>
    leaveHousehold(h.adult, { shownAs: 'name', expected });
  const changed = { status: 'fulfilled', value: { ok: false, error: 'changed' } };
  /** Alex leaves from the page as it is shown again, as head by now. */
  const alexLeavesAgain = async (h: PlannedHousehold) => {
    const options = await leaveOptions(h.adult);
    return alexLeaves(h, options.ok ? options.expected : '');
  };
  /** Who is in the household now. */
  const current = (h: PlannedHousehold) =>
    h.inIt((tx) =>
      tx
        .select({ name: members.name, role: members.role })
        .from(members)
        .where(isNull(members.leftAt)),
    );
  /** What `first` and then `second` come to, their pages being open, and who and what is left. */
  const bothLeaving = async (
    h: PlannedHousehold,
    first = () => robinLeaves(h),
    second = () => alexLeaves(h),
  ) => {
    const both = await overlapping(h, holdHousehold, first, second);
    const left = await current(h);
    const [household] = await h.inIt((tx) =>
      tx.select({ closedAt: households.closedAt }).from(households),
    );
    return { both, left, closed: household?.closedAt instanceof Date };
  };

  /** A household that Sam, an adult with an account, joined after Alex. */
  const withSam = async () => {
    const h = await plannedHousehold(db);
    const [sam] = await db
      .insert(accounts)
      .values({ name: 'Sam', email: `sam-${crypto.randomUUID()}@example.org`, culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!sam) throw new Error('No account');
    await h.inIt((tx) =>
      tx.insert(members).values({
        householdId: h.householdId,
        name: 'Sam',
        role: 'adult',
        accountId: sam.id,
        joinedAt: new Date('2026-10-02T00:00:00Z'),
      }),
    );
    return h;
  };

  it('passes the role on to the adult with an account who stays', async () => {
    const h = await withSam();
    const both = await bothLeaving(h);
    // Alex's page didn't say so, as Robin was still head: it does now.
    expect(both).toMatchObject({ both: [done, changed], closed: false });
    expect(both.left).toContainEqual({ name: 'Alex', role: 'head' });
    expect(await alexLeavesAgain(h)).toEqual({ ok: true });
    expect(await current(h)).toEqual([{ name: 'Sam', role: 'head' }]);
  });

  it('passes it on from whom the last head named, who leaves right after them', async () => {
    const h = await withSam();
    expect(await bothLeaving(h, () => robinLeaves(h, h.alex))).toMatchObject({
      both: [done, changed],
      closed: false,
    });
    expect(await alexLeavesAgain(h)).toEqual({ ok: true });
    expect(await current(h)).toEqual([{ name: 'Sam', role: 'head' }]);
  });

  it('keeps the last head, to choose again, when whom they name leaves right before them', async () => {
    const h = await withSam();
    const both = await bothLeaving(
      h,
      () => alexLeaves(h),
      () => robinLeaves(h, h.alex),
    );
    expect(both).toMatchObject({
      both: [done, { status: 'fulfilled', value: { ok: false, error: 'successor' } }],
      closed: false,
    });
    expect(both.left).toHaveLength(2);
    expect(both.left).toContainEqual({ name: 'Robin', role: 'head' });
    expect(both.left).toContainEqual({ name: 'Sam', role: 'adult' });
  });

  it('closes the household when no adult with an account stays', async () => {
    // Kim, who stays, has none.
    const h = await withKim();
    const leaving = bothLeaving(
      h,
      () => robinLeaves(h),
      () => alexLeaves(h, 'closes'),
    );
    expect(await leaving).toMatchObject({
      both: [done, { status: 'fulfilled', value: { ok: true, closed: true } }],
      left: [{ name: 'Kim', role: 'adult' }],
      closed: true,
    });
  });

  it('closes nothing before whoever leaves last was warned of it', async () => {
    const h = await withKim();
    const both = await bothLeaving(h);
    expect(both).toMatchObject({
      both: [done, changed],
      closed: false,
    });
    expect(both.left).toContainEqual({ name: 'Alex', role: 'head' });
    // Once warned, it goes through.
    expect(await alexLeavesAgain(h)).toEqual({ ok: true, closed: true });
  });
});

describe('a task’s rule for a profile never deadlocks with another change to it (ADR-0001 §3)', () => {
  /** A chore only Kim does, before any plan, and what makes it one Kim never does. */
  const ruled = async () => {
    const h = await withKim();
    const taskId = await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    const rule = (constraint: 'bound' | 'excluded', version: number) =>
      editTask(h.head, {
        ...{ taskId, version, name: 'Vacuum', duration: 30, onMiss: 'roll over' },
        ...{ frequency: 'weekly', start: '2026-10-14' },
        constraints: [{ memberId: h.kim, constraint }],
      });
    expect(await rule('bound', 1)).toEqual({ ok: true });
    return { ...h, exclude: () => rule('excluded', 2) };
  };
  const rules = (h: PlannedHousehold) =>
    h.inIt((tx) => tx.select({ constraint: taskConstraints.constraint }).from(taskConstraints));

  it('making its first invitation link', async () => {
    const h = await ruled();
    const both = await overlapping(h, holdHousehold, h.exclude, () =>
      invite(h.head, { member: h.kim }),
    );
    expect(both).toMatchObject([done, done]);
    expect(await rules(h)).toEqual([{ constraint: 'excluded' }]);
  });

  it('removing it, which deletes the rule with it, as nothing else keeps it', async () => {
    const h = await ruled();
    const both = await overlapping(
      h,
      (tx) => tx.select().from(taskConstraints).for('update'),
      h.exclude,
      () => removeMember(h.recent, { member: h.kim }),
    );
    expect(both).toMatchObject([done, done]);
    expect(await rules(h)).toEqual([]);
  });

  it('removing someone who was in a plan, whose rules go though their record stays', async () => {
    const h = await published('robin');
    const [task] = await h.inIt((tx) => tx.select().from(tasks));
    if (!task) throw new Error('No task');
    const both = await overlapping(
      h,
      // Its row is held, so the change has read who may be bound, but written nothing yet.
      (tx) => tx.select().from(tasks).where(eq(tasks.id, task.id)).for('update'),
      () =>
        editTask(h.head, {
          ...{ taskId: task.id, version: task.version, name: task.name, duration: 30 },
          ...{ frequency: 'weekly', start: '2026-10-14', onMiss: 'roll over' },
          constraints: [{ memberId: h.kim, constraint: 'bound' }],
        }),
      () => removeMember(h.recent, { member: h.kim }),
    );
    expect(both).toMatchObject([done, done]);
    expect(await rules(h)).toEqual([]);
  });
});

describe('a schedule stays for a task that joins it (ADR-0004 §1)', () => {
  it('while the task it was made for is removed', async () => {
    const h = await plannedHousehold(db);
    const out = await h.task('Put the bins out', 5, 'weekly', '2026-10-14');
    const [area] = await h.inIt((tx) =>
      tx
        .insert(areas)
        .values({ householdId: h.householdId, name: 'Kitchen' })
        .returning({ id: areas.id }),
    );
    if (!area) throw new Error('No area');
    const both = await overlapping(
      h,
      // Its area is held, so the new task is there, but not for anyone else yet.
      (tx) => tx.select().from(areas).where(eq(areas.id, area.id)).for('update'),
      () =>
        addTask(h.head, {
          ...{ name: 'Bring the bins in', duration: 5, areaId: area.id },
          ...{ frequency: 'shared', sharedWith: out, onMiss: 'roll over' },
        }),
      () => removeTask(h.head, { taskId: out, version: 1 }),
    );
    expect(both).toMatchObject([done, done]);
    const [schedule, ...others] = await h.inIt((tx) => tx.select().from(schedules));
    expect(others).toEqual([]);
    expect(
      await h.inIt((tx) =>
        tx.select({ name: tasks.name, scheduleId: tasks.scheduleId }).from(tasks),
      ),
    ).toEqual([{ name: 'Bring the bins in', scheduleId: schedule?.id }]);
  });
});

describe('a week settles with what was done in it (ADR-0002 §1)', () => {
  /** The changes the settlement makes to the three balances, lowest first. */
  const changes = async (h: PlannedHousehold) => {
    const entries = await h.inIt((tx) => tx.select().from(ledgerEntries));
    return entries.map(({ change }) => change).toSorted((a, b) => a - b);
  };
  const settling = (h: PlannedHousehold) => () => {
    h.clock.advance({ hours: 5 * 24 });
    return settlePlanWeek(h.scheduler, { week });
  };

  it('counts a completion on its way as the week is settled', async () => {
    const h = await published('robin');
    const both = await overlapping(
      h,
      holdMember(h.robin),
      () => completeOccurrence(h.head, { occurrence: h.chore.occurrenceId }),
      settling(h),
    );
    expect(both).toMatchObject([done, done]);
    // Robin did 30 points, of which each owes a third.
    expect(await changes(h)).toEqual([-10, -10, 20]);
  });

  it('doesn’t count one being undone as the week is settled', async () => {
    const h = await published('kim');
    const completed = await completeOccurrence(h.head, {
      occurrence: h.chore.occurrenceId,
      doers: [h.kim],
    });
    if (!completed.ok) throw new Error(completed.error);
    const both = await overlapping(
      h,
      holdMember(h.robin),
      () => undoCompletion(h.head, { completion: completed.completionId }),
      settling(h),
    );
    expect(both).toMatchObject([done, done]);
    expect(await changes(h)).toEqual([0, 0, 0]);
  });
});

describe('what drafting and settling count on waits for them', () => {
  /** What `change` comes to, started while a plan is made for 2 hours. */
  const during = async <T>(h: PlannedHousehold, change: () => Promise<T>) => {
    let changing!: Promise<T>;
    await h.inIt(async (tx) => {
      await planningOf(tx, { lock: true });
      changing = change();
      await blocked(1);
      h.clock.advance({ hours: 2 });
    });
    return changing;
  };

  it('a new member joins after the draft made meanwhile (ADR-0002 §1, clarification)', async () => {
    const h = await plannedHousehold(db);
    const adding = [
      () => addAdult(h.head, { name: 'Sam', informed: true }),
      () =>
        addChild(
          { ...h.head, consentText: { text: 'I consent.', language: 'en' } },
          { name: 'Kim', birthDate: '2016-03-01', consent: true },
        ),
    ];
    for (const add of adding) {
      const added = await during(h, add);
      if (!added.ok) throw new Error(added.error);
      const [member] = await h.inIt((tx) =>
        tx.select().from(members).where(eq(members.id, added.memberId)),
      );
      expect(member?.joinedAt.getTime()).toBe(h.clock.now().epochMilliseconds);
    }
  });

  it('the household is marked away, and home again, after it', async () => {
    const h = await plannedHousehold(db);
    const days = { firstDay: '2026-10-20', lastDay: '2026-10-22' };
    const added = await during(h, () => addAwayPeriod(h.head, days));
    if (!added.ok) throw new Error(added.error);
    expect(await during(h, () => removeAwayPeriod(h.head, { period: added.periodId }))).toEqual({
      ok: true,
    });
    expect(await h.inIt((tx) => tx.select().from(awayPeriods))).toEqual([]);
  });
});

describe('withdrawing a swap while it is answered (ADR-0002 §5, clarification, ADR-0019 §6)', () => {
  /** Kim, a profile for whom Robin acts, is offered Robin's chore. */
  const offered = async () => {
    const h = await published('robin');
    const proposed = await proposeSwap(h.head, { from: h.robin, give: h.chore.id, to: h.kim });
    if (!proposed.ok) throw new Error(proposed.error);
    const swap = proposed.swapId;
    /** How the swap ended, and who has the chore. */
    const outcome = () =>
      h.inIt(async (tx) => ({
        swaps: (await tx.query.swaps.findMany()).map(({ status }) => status),
        chores: (await tx.query.assignments.findMany()).map(({ memberId }) => memberId),
      }));
    return {
      h,
      outcome,
      accept: () => answerSwap(h.head, { swap, accept: true }),
      withdraw: () => withdrawSwap(h.head, { swap }),
    };
  };
  const late = { status: 'fulfilled', value: { ok: false, error: 'not-found' } };

  it('moves nothing when it was withdrawn first', async () => {
    const { h, outcome, accept, withdraw } = await offered();
    expect(await overlapping(h, holdHousehold, withdraw, accept)).toEqual([done, late]);
    expect(await outcome()).toEqual({ swaps: ['void'], chores: [h.robin] });
  });

  it('stays accepted when it was accepted first', async () => {
    const { h, outcome, accept, withdraw } = await offered();
    expect(await overlapping(h, holdHousehold, accept, withdraw)).toEqual([done, late]);
    expect(await outcome()).toEqual({ swaps: ['accepted'], chores: [h.kim] });
  });
});

describe('doing an offered task while the offer is answered (ADR-0002 §5, clarification, ADR-0019 §6)', () => {
  /** Robin's chore, offered to Kim, for whom Robin answers. */
  const offered = async () => {
    const h = await published('robin');
    const proposed = await proposeSwap(h.head, { from: h.robin, give: h.chore.id, to: h.kim });
    if (!proposed.ok) throw new Error(proposed.error);
    const outcome = () =>
      h.inIt(async (tx) => ({
        swaps: (await tx.query.swaps.findMany()).map(({ status }) => status),
        chores: (await tx.query.assignments.findMany()).map(({ memberId }) => memberId),
        done: (await tx.query.occurrences.findMany()).map(({ status }) => status),
      }));
    return {
      h,
      outcome,
      accept: () => answerSwap(h.head, { swap: proposed.swapId, accept: true }),
      complete: () => completeOccurrence(h.head, { occurrence: h.chore.occurrenceId }),
    };
  };

  it('moves nothing when it was done first', async () => {
    const { h, outcome, accept, complete } = await offered();
    expect(await overlapping(h, holdHousehold, complete, accept)).toMatchObject([
      done,
      { status: 'fulfilled', value: { ok: false, error: 'not-found' } },
    ]);
    expect(await outcome()).toEqual({ swaps: ['void'], chores: [h.robin], done: ['done'] });
  });

  it('stays accepted when it was accepted first', async () => {
    const { h, outcome, accept, complete } = await offered();
    expect(await overlapping(h, holdHousehold, accept, complete)).toMatchObject([done, done]);
    expect(await outcome()).toEqual({ swaps: ['accepted'], chores: [h.kim], done: ['done'] });
  });
});
