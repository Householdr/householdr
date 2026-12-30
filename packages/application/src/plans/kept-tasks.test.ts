import { assignments, completions, members, tasks, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { draftPlan } from './draft-plan';
import { keptTasks, sendTicked, type KeptTask } from './kept-tasks';
import { publishPlan } from './publish-plan';
import { plannedHousehold } from './testing';

// What a device keeps of someone's own tasks, and what they ticked on it without a connection
// (ADR-0050 §2, §5), on a real database (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const week = '2026-10-12';
const nextWeek = '2026-10-19';

/**
 * Ash Lane on Tuesday 13 October: Dust is Alex's in its published week, as are what they do `daily` and
 * Laundry, due on `dueOn`, and Vacuum is Robin's.
 */
const household = async ({ daily, dueOn }: { daily?: string; dueOn?: string } = {}) => {
  const h = await plannedHousehold(db);
  await h.task('Dust', 15, 'weekly', week);
  await h.task('Vacuum', 15, 'weekly', week);
  if (daily) await h.task(daily, 15, 'daily', week);
  if (dueOn) await h.sinceLastDone('Laundry', 30, { count: 3, unit: 'days' }, dueOn);
  const publish = async (of: string) => {
    const made = await draftPlan(h.scheduler, { week: of });
    if (!made.ok) throw new Error(made.error);
    for (const { id, task } of await planned())
      await give(id, task === 'Vacuum' ? h.robin : h.alex);
    const published = await publishPlan(h.scheduler, { week: of });
    if (!published.ok) throw new Error(published.error);
  };
  const planned = async () => {
    const names = await h.inIt((tx) => tx.select().from(tasks));
    const rows = await h.inIt((tx) => tx.query.occurrences.findMany());
    return rows.map(({ id, taskId }) => ({
      id,
      task: names.find((task) => task.id === taskId)?.name,
    }));
  };
  const give = (occurrence: string, memberId: string) =>
    h.inIt((tx) =>
      tx.update(assignments).set({ memberId }).where(eq(assignments.occurrenceId, occurrence)),
    );
  await publish(week);
  h.clock.advance({ hours: 5 * 24 });
  const accountOf = async (member: string) => {
    const [row] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, member)));
    if (!row?.accountId) throw new Error('No account');
    return row.accountId;
  };
  const context = { db, clock: h.clock };
  const [alex, robin] = [await accountOf(h.alex), await accountOf(h.robin)];
  const idOf = async (name: string) =>
    (await planned()).find(({ task }) => task === name)?.id ?? '';
  const [dust, vacuum] = [await idOf('Dust'), await idOf('Vacuum')];
  const { householdId } = h.head;
  return {
    ...h,
    ...{ context, dust, vacuum, publish, give, householdId },
    kept: async (account = alex) =>
      (await keptTasks(context, account)).map(({ tasks: list }) =>
        list.map(({ task, done }) => [task.name, done]),
      ),
    copy: () => keptTasks(context, alex),
    send: (occurrence = dust, account = alex, of = householdId) =>
      sendTicked(context, account, [{ household: of, occurrence }]),
    robinsAccount: robin,
    done: async () =>
      (await h.inIt((tx) => tx.select().from(completions))).map(({ loggedBy }) => loggedBy),
  };
};

const notFound = { done: false, result: { ok: false, error: 'not-found' } };

describe('keptTasks (ADR-0050 §2)', () => {
  it('has only their own tasks of this week, and until when it goes on', async () => {
    const h = await household();
    const [copy] = await h.copy();
    expect(copy).toMatchObject({ id: h.householdId, tasks: [{ occurrence: h.dust, done: false }] });
    expect(copy?.tasks).toHaveLength(1);
    // Monday 19 October starts in Brussels.
    expect(copy?.ends?.toString()).toBe('2026-10-18T22:00:00Z');
    // Nothing of anyone else is anywhere in it.
    const text = JSON.stringify(copy);
    for (const other of ['Vacuum', 'Robin', h.robin, h.alex]) expect(text).not.toContain(other);
    expect(await h.kept(h.robinsAccount)).toEqual([[['Vacuum', false]]]);
  });

  it('says where each stands on every day it can be shown, for the plan’s order that day (§4)', async () => {
    const h = await household({ daily: 'Table' });
    const days = async () => {
      const [copy] = await h.copy();
      const placesOf = (wanted: (task: KeptTask) => boolean) =>
        copy?.tasks.find(wanted)?.places.map((place) => place.in);
      return {
        days: copy?.days.map(String),
        any: placesOf(({ task }) => task.name === 'Dust'),
        one: placesOf(
          ({ task, date }) => task.name === 'Table' && date.toString() === '2026-10-14',
        ),
      };
    };
    expect(await days()).toEqual({
      days: ['2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16'],
      any: ['can wait', 'can wait', 'can wait', 'can wait'],
      one: ['later', 'today', 'earlier', 'earlier'],
    });
    // Its week ends before the copy is too old.
    h.clock.advance({ hours: 4 * 24 });
    expect(await days()).toMatchObject({ days: ['2026-10-17', '2026-10-18'] });
  });

  it('has one counted from when it was last done for later until it is due (ADR-0004 §8)', async () => {
    const h = await household({ dueOn: '2026-10-15' });
    const [copy] = await h.copy();
    const laundry = copy?.tasks.find(({ task }) => task.name === 'Laundry');
    expect(laundry).toMatchObject({ dueOn: Temporal.PlainDate.from('2026-10-15'), anyTime: false });
    const places = laundry?.places.map((place) => place.in);
    expect(places).toEqual(['later', 'later', 'can wait', 'can wait']);
  });

  it('leaves out next week, also once that is published', async () => {
    const h = await household();
    h.clock.advance({ hours: 4 * 24 });
    await h.publish(nextWeek);
    expect(await h.kept()).toEqual([[['Dust', false]]]);
  });

  it('has a household without a plan this week, with nothing in it', async () => {
    const h = await household();
    h.clock.advance({ hours: 14 * 24 });
    expect(await h.copy()).toMatchObject([{ id: h.householdId, ends: null, tasks: [] }]);
  });

  it('has what they did, but not what someone else did for them', async () => {
    const h = await household();
    expect(await completeOccurrence(h.adult, { occurrence: h.dust })).toMatchObject({ ok: true });
    expect(await h.kept()).toEqual([[['Dust', true]]]);
    const other = await household();
    const done = await completeOccurrence(other.head, { occurrence: other.dust });
    expect(done).toMatchObject({ ok: true });
    expect(await other.kept()).toEqual([[]]);
  });

  it('has nothing of a household they left', async () => {
    const h = await household();
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ leftAt: new Date(), accountId: null, sharePercent: null })
        .where(eq(members.id, h.alex)),
    );
    expect(await h.kept()).toEqual([]);
    expect(await h.send()).toMatchObject([{ task: null, ...notFound }]);
  });
});

describe('sendTicked (ADR-0050 §5)', () => {
  it('marks it done by them, and sent twice changes nothing more', async () => {
    const h = await household();
    for (let twice = 0; twice < 2; twice++) {
      expect(await h.send()).toMatchObject([{ task: { name: 'Dust' }, done: true }]);
      expect(await h.done()).toEqual([h.alex]);
    }
  });

  it('never picks up a task that went to someone else meanwhile', async () => {
    const h = await household();
    await h.give(h.dust, h.robin);
    expect(await h.send()).toMatchObject([{ task: { name: 'Dust' }, ...notFound }]);
    expect(await h.done()).toEqual([]);
  });

  it('says so when someone else did it meanwhile', async () => {
    const h = await household();
    await completeOccurrence(h.head, { occurrence: h.dust });
    expect(await h.send()).toMatchObject([{ done: false, result: { error: 'already-done' } }]);
    expect(await h.done()).toEqual([h.robin]);
  });

  it('refuses one whose week is over, whenever it was ticked', async () => {
    const h = await household();
    h.clock.advance({ hours: 14 * 24 });
    expect(await h.send()).toMatchObject([{ done: false, result: { ok: false } }]);
    expect(await h.done()).toEqual([]);
  });

  it('finds nothing of a household they aren’t in, nor its name', async () => {
    const [h, other] = [await household(), await household()];
    for (const sent of [
      await h.send(other.dust, undefined, other.householdId),
      await h.send(other.dust),
    ]) {
      expect(sent).toMatchObject([{ task: null, ...notFound }]);
    }
    expect(await other.done()).toEqual([]);
  });

  it.each([[null], ['x'], [[{ household: 'x', occurrence: 'y' }]], [[{}]]])(
    'takes no %j',
    async (input) => {
      const h = await household();
      expect(await sendTicked(h.context, h.robinsAccount, input)).toBeNull();
    },
  );
});
