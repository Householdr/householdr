import { assignments, members, plans, type Database } from '@householdr/db';
import { announcements, idleQueue, testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addAbsence } from './availability/absences';
import { reportUnavailable } from './availability/unavailability';
import { answerComparison } from './burdens/answer-comparison';
import { approveCompletion, setApproval } from './completions/approval';
import { completeOccurrence } from './completions/complete-occurrence';
import { undoCompletion } from './completions/undo-completion';
import type { HouseholdContext } from './households/context';
import { leaveHousehold, leaveOptions } from './households/leave';
import { removeMember } from './households/remove-member';
import { changeHouseholdSettings, householdSettings } from './households/settings';
import { startHousehold } from './households/start-household';
import { draftPlan } from './plans/draft-plan';
import { moveAssignment } from './plans/move-assignment';
import { publishPlan } from './plans/publish-plan';
import { answerSwap, proposeSwap, withdrawSwap } from './plans/swaps';
import { plannedHousehold, type PlannedHousehold } from './plans/testing';
import { addOneOff } from './tasks/add-one-off';
import { removeTask } from './tasks/remove-task';

// Which changes open pages hear of, as a listener on a real database hears them, and which they
// never do (ADR-0019 §1–§2 with its clarification, CODE-15, TEST-11). Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
let listening: Awaited<ReturnType<typeof announcements>>;
beforeAll(async () => {
  let url: string;
  ({ db, url, close } = await testDatabase());
  listening = await announcements(url);
});
afterAll(async () => {
  await listening.close();
  await close();
});

/** What `work` announces, checking that it went through. */
const announced = (work: () => Promise<{ ok: boolean }>) =>
  listening.during(async () => {
    expect(await work()).toMatchObject({ ok: true });
  });

// The household's clock reads Thursday 8 October 2026, 10:00 in Brussels, in its first week.
const thisWeek = '2026-10-05';
const nextWeek = '2026-10-12';

/** Robin and Alex, with the dishes every day from today, all Alex's in this week's plan. */
async function household({ publish = true } = {}) {
  const h = await plannedHousehold(db, { started: thisWeek, startedNow: true });
  const dishes = await h.task('Dishes', 20, 'daily', '2026-10-08');
  const drafted = await draftPlan(h.scheduler, { week: thisWeek });
  if (!drafted.ok) throw new Error('Not drafted');
  await h.inIt((tx) => tx.update(assignments).set({ memberId: h.alex, reason: 'bound' }));
  if (publish) await publishPlan(h.scheduler, { week: thisWeek });
  return { ...h, dishes };
}

/** Alex's assignments in the plan of this week, earliest first, and their occurrences. */
const assigned = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx
      .select({
        id: assignments.id,
        occurrence: assignments.occurrenceId,
        version: assignments.version,
      })
      .from(assignments)
      .innerJoin(plans, eq(plans.id, assignments.planId))
      .where(eq(plans.weekStart, thisWeek))
      .orderBy(assignments.windowStart, assignments.id),
  );

const firstOf = async (h: PlannedHousehold) => {
  const [first] = await assigned(h);
  if (!first) throw new Error('Nothing assigned');
  return first;
};

/** Alex offers Robin their first task. */
const offer = async (h: PlannedHousehold) => {
  const { id } = await firstOf(h);
  const result = await proposeSwap(h.adult, { from: h.alex, give: id, to: h.robin });
  if (!result.ok) throw new Error(`Not proposed: ${result.error}`);
  return result.swapId;
};

const recently = (context: HouseholdContext) => ({ ...context, recentSignIn: true });

describe('what open pages hear of (ADR-0019 §1)', () => {
  it('a task done, and undone, with whose action it was', async () => {
    const h = await household();
    const { occurrence } = await firstOf(h);
    let completion = '';
    expect(
      await announced(async () => {
        const result = await completeOccurrence(h.adult, { occurrence });
        if (result.ok) completion = result.completionId;
        return result;
      }),
    ).toEqual([{ household: h.householdId, type: 'completion', by: h.alex }]);
    // The same tap again changes nothing, so nobody hears of it.
    expect(await announced(() => completeOccurrence(h.adult, { occurrence }))).toEqual([]);
    expect(await announced(() => undoCompletion(h.head, { completion }))).toEqual([
      { household: h.householdId, type: 'completion', by: h.robin },
    ]);
  });

  it('what waited approved: by a head, by marking it done again, or by turning approval off', async () => {
    const h = await household();
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2016-03-01' })
        .where(eq(members.id, h.alex)),
    );
    const child: HouseholdContext = { ...h.adult, member: { ...h.adult.member, role: 'child' } };
    const set = (on: boolean) => announced(() => setApproval(h.head, { member: h.alex, on }));
    const [first, second, third] = await assigned(h);
    const wait = async (occurrence?: string) => {
      const result = await completeOccurrence(child, { occurrence });
      if (!result.ok) throw new Error(`Not done: ${result.error}`);
      return result.completionId;
    };
    const heard = [{ household: h.householdId, type: 'completion', by: h.robin }];

    // Turned on, or off again with nothing waiting, no task changed.
    expect(await set(true)).toEqual([]);
    expect(await set(false)).toEqual([]);
    await set(true);

    const completion = await wait(first?.occurrence);
    const approve = () => announced(() => approveCompletion(h.head, { completion }));
    expect(await approve()).toEqual(heard);
    // Approved already, so nothing changes.
    expect(await approve()).toEqual([]);

    await wait(second?.occurrence);
    const again = { occurrence: second?.occurrence, doers: [h.alex] };
    expect(await announced(() => completeOccurrence(h.head, again))).toEqual(heard);

    await wait(third?.occurrence);
    expect(await set(false)).toEqual(heard);
  });

  it('a draft made by the scheduler, then published by it, by nobody', async () => {
    const h = await household();
    const types = async (work: () => Promise<{ ok: boolean }>) =>
      (await announced(work)).map(({ type, by }) => ({ type, by }));
    expect(await types(() => draftPlan(h.scheduler, { week: nextWeek }))).toEqual([
      { type: 'draft', by: null },
    ]);
    // Drafted once already, so nothing changes.
    expect(await types(() => draftPlan(h.scheduler, { week: nextWeek }))).toEqual([]);
    expect(await types(() => publishPlan(h.scheduler, { week: nextWeek }))).toEqual([
      { type: 'plan', by: null },
    ]);
    expect(await types(() => publishPlan(h.scheduler, { week: nextWeek }))).toEqual([]);
  });

  it('a head’s move: in a draft, only as a draft; in a published plan, as the plan', async () => {
    for (const publish of [false, true]) {
      const h = await household({ publish });
      const { id, version } = await firstOf(h);
      const move = { assignment: id, version, member: h.robin };
      expect(await announced(() => moveAssignment(h.head, move))).toEqual([
        { household: h.householdId, type: publish ? 'plan' : 'draft', by: h.robin },
      ]);
    }
  });

  it('a swap accepted, as nothing but a change of the plan', async () => {
    const h = await household();
    const swap = await offer(h);
    expect(await announced(() => answerSwap(h.head, { swap, accept: true }))).toEqual([
      { household: h.householdId, type: 'plan', by: h.robin },
    ]);
  });

  it('“I can’t today” that moves tasks, never whose or why; not one that moves none', async () => {
    const h = await household();
    const report = (context: HouseholdContext, member: string) => () =>
      reportUnavailable(context, { member, lastDay: '2026-10-11' });
    // Robin has nothing to move.
    expect(await announced(report(h.head, h.robin))).toEqual([]);
    const other = await household();
    expect(await announced(report(other.adult, other.alex))).toEqual([
      { household: other.householdId, type: 'plan', by: other.alex },
    ]);
  });

  it('a one-off added to this week’s plan, and a task taken out of plans and drafts', async () => {
    const h = await household();
    const shelf = {
      name: 'Shelf',
      duration: 30,
      date: '2026-10-09',
      onMiss: 'roll over',
    };
    expect((await announced(() => addOneOff(h.adult, shelf))).map(({ type }) => type)).toEqual([
      'plan',
    ]);
    await draftPlan(h.scheduler, { week: nextWeek });
    const removed = await announced(() => removeTask(h.head, { taskId: h.dishes, version: 1 }));
    expect(removed.map(({ type }) => type).sort()).toEqual(['draft', 'plan']);
  });

  it('the household’s settings, and its start', async () => {
    const h = await household();
    const current = await householdSettings(h.head);
    if (!current.ok) throw new Error('No settings');
    const change = (name: string, version: number) =>
      announced(() => changeHouseholdSettings(h.head, { ...current.settings, name, version }));
    const { name, version } = current.settings;
    expect(await change('Elm Lane', version)).toEqual([
      { household: h.householdId, type: 'household', by: h.robin },
    ]);
    // Saved as it was, nothing changed.
    expect(name).not.toBe('Elm Lane');
    expect(await change('Elm Lane', version + 1)).toEqual([]);

    const fresh = await plannedHousehold(db, { started: null });
    await fresh.task('Dishes', 20, 'daily', '2026-10-08');
    const started = await announced(() => startHousehold(fresh.head, { when: 'now' }));
    expect(started.map(({ type }) => type)).toEqual(['household', 'draft']);
  });

  it('a member a head removed, whose tasks go to others', async () => {
    const h = await household();
    const heard = await announced(() =>
      removeMember({ ...recently(h.head), queue: idleQueue }, { member: h.alex }),
    );
    expect(heard).toEqual([
      { household: h.householdId, type: 'plan', by: h.robin },
      { household: h.householdId, type: 'draft', by: h.robin },
    ]);
  });
});

describe('what they never hear of (ADR-0019 §1, clarification)', () => {
  it('nothing when someone leaves, though their tasks go to others and drafts are made again', async () => {
    const h = await household();
    await draftPlan(h.scheduler, { week: nextWeek });
    const options = await leaveOptions(h.adult);
    if (!options.ok) throw new Error('May not leave');
    const { expected } = options;
    const heard = await announced(() =>
      leaveHousehold(h.adult, { shownAs: 'former member', expected }),
    );
    expect(heard).toEqual([]);
    const plan = await h.plan(thisWeek);
    expect(plan?.rows.some((row) => row.member === 'Robin')).toBe(true);
  });

  it('nothing of a swap offered, declined or withdrawn, which is between two members', async () => {
    const h = await household();
    let swap = '';
    expect(
      await listening.during(async () => {
        swap = await offer(h);
      }),
    ).toEqual([]);
    expect(await announced(() => answerSwap(h.head, { swap, accept: false }))).toEqual([]);
    const again = await offer(h);
    expect(await announced(() => withdrawSwap(h.adult, { swap: again }))).toEqual([]);
  });

  it('nothing of days away planned, or of an answer in the comparison game', async () => {
    const h = await household();
    const away = { member: h.alex, firstDay: '2026-10-20', lastDay: '2026-10-21' };
    expect(await announced(() => addAbsence(h.adult, away))).toEqual([]);
    const vacuum = await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    const answer = { tasks: [h.dishes, vacuum], harder: vacuum };
    expect(await announced(() => answerComparison(h.adult, answer))).toEqual([]);
  });

  it('nothing of a change that was refused or rolled back', async () => {
    const h = await household();
    const { id, version } = await firstOf(h);
    const move = { assignment: id, version: version + 1, member: h.robin };
    expect(
      await listening.during(async () => {
        expect(await moveAssignment(h.head, move)).toEqual({ ok: false, error: 'conflict' });
        const undone = h.inIt(async (tx) => {
          const inTx = { ...h.adult, db: tx as unknown as Database };
          const { occurrence } = await firstOf(h);
          expect(await completeOccurrence(inTx, { occurrence })).toMatchObject({ ok: true });
          throw new Error('Undo it all');
        });
        await expect(undone).rejects.toThrow('Undo it all');
      }),
    ).toEqual([]);
  });
});
