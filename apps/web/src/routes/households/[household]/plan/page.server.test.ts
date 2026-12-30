import {
  addAdult,
  addChild,
  addTask,
  createHousehold,
  draftPlan,
  editTask,
  feedbackAsked,
  membership,
  publishPlan,
  setApproval,
  taskToEdit,
} from '@householdr/application';
import { followTemplate, whileThey } from '@householdr/application/testing';
import { createTestAccount, startTestHousehold, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { inLanguage } from '#lib/testing.js';
import { actions, load } from './+page.server';

// A household's plan page maps the plans its members may see to the page, or to a status, and the
// form that publishes a draft early to its result (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
// Which completions are asked about is drawn (ADR-0003 §3b): here none is, unless a test says so.
vi.mock('@householdr/application', async (original) => ({
  ...(await original<typeof import('@householdr/application')>()),
  feedbackAsked: vi.fn(() => Promise.resolve(false)),
}));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/** A household in Brussels, founded by Robin, a head with two factors. */
const founded = async () => {
  const accountId = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const { db } = test.context;
  const result = await createHousehold(
    {
      db,
      actor: { account: accountId, twoFactor: true },
      account: { id: accountId, managed: false, guardians: [] },
    },
    {
      name: 'Ash Lane',
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!result.ok) throw new Error(`No household: ${result.error}`);
  const { householdId } = result;
  const member = await membership(test.context, accountId, householdId);
  if (!member) throw new Error('Not a member');
  return { householdId, member: { ...member, twoFactor: true } };
};

/**
 * A household in Brussels past setup, whose founding head has two factors and a weekly task, with
 * a draft for the week of Monday 12 October 2026: the test clock reads Thursday 8 October.
 */
const drafted = async () => {
  const head = await founded();
  const { householdId } = head;
  const { db, clock } = test.context;
  await addTask(
    { db, clock, ...head },
    { name: 'Vacuum', duration: 30, frequency: 'weekly', start: '2026-10-14', onMiss: 'roll over' },
  );
  await startTestHousehold(db, householdId, '2026-10-12');
  await draftPlan({ db, clock, householdId, member: 'scheduler' }, { week: '2026-10-12' });
  return head;
};

type Membership = Awaited<ReturnType<typeof drafted>>;
const asAdult = ({ householdId, member }: Membership) => ({
  householdId,
  member: { ...member, role: 'adult' as const },
});

const opened = async (locals: object) => {
  try {
    return await load({ locals: { flags: {}, ...locals } } as unknown as Parameters<
      typeof load
    >[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** Sends the form of `action`, publishing a draft early or drafting it again, with `fields`. */
const sent =
  (action: 'publish' | 'redraft' | 'move' | 'propose' | 'answer' | 'withdraw') =>
  async (locals: object, fields: Record<string, string>) => {
    const body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.set(name, value);
    const request = new Request('https://householdr.example.org/', { method: 'POST', body });
    try {
      return await actions[action]({
        locals: { flags: {}, ...locals },
        request,
      } as unknown as Parameters<(typeof actions)[typeof action]>[0]);
    } catch (thrown) {
      if (isHttpError(thrown)) return thrown.status;
      throw thrown;
    }
  };
const publish = sent('publish');
const redraft = sent('redraft');
const move = sent('move');
const propose = sent('propose');
const answer = sent('answer');
const withdraw = sent('withdraw');

describe('a household’s plan page (ADR-0006 §2)', () => {
  it('shows a head next week’s draft, with when it is published and why each task went where', async () => {
    const membership = await drafted();
    expect(await opened({ membership })).toEqual({
      live: ['completion', 'plan', 'draft', 'household'],
      runOut: [],
      household: 'Ash Lane',
      timeZone: 'Europe/Brussels',
      // From 10:00 to midnight.
      nextDayIn: 14 * 3_600_000,
      thisWeek: null,
      nextWeek: {
        start: '2026-10-12',
        last: '2026-10-18',
        status: 'draft',
        version: 1,
        // Sunday 11 October, 12:00 in Brussels.
        publishAt: Date.parse('2026-10-11T10:00:00Z'),
        members: [
          {
            id: membership.member.id,
            name: 'Robin',
            actsFor: false,
            assignments: [
              {
                id: expect.any(String) as unknown,
                occurrence: expect.any(String) as unknown,
                task: 'Vacuum',
                date: '2026-10-14',
                anyDay: true,
                isDueLater: false,
                forToday: false,
                place: { in: 'later' },
                over: false,
                // A draft is never done from (ADR-0006 §4).
                completable: false,
                completion: null,
                move: { version: 1 },
                swappable: false,
                cost: 30,
                reason: 'only eligible member',
                // Done any time that week, so without set times (ADR-0004 §4).
                window: null,
              },
            ],
          },
        ],
        unassigned: [],
        joinedSince: [],
        awayChanged: false,
        youJoinedSince: false,
        alsoDone: [],
      },
      mayPublish: true,
      swaps: [],
      mayAddOneOffs: true,
      you: membership.member.id,
    });
  });

  it('tells a head who joined after the draft, and drafts it again for them (ADR-0002 §1)', async () => {
    const head = await drafted();
    // Sam joins an hour after the draft was made.
    const later = { now: () => Temporal.Instant.from('2026-10-08T09:00:00Z') };
    const added = await addAdult({ db: test.context.db, clock: later, ...head }, { name: 'Sam' });
    if (!added.ok) throw new Error('Not added');
    expect(await opened({ membership: head })).toMatchObject({
      nextWeek: { joinedSince: [{ id: added.memberId, name: 'Sam' }] },
    });
    const week = { week: '2026-10-12' };
    await whileThey({ ...test.context, ...head }, { role: 'adult' }, async () => {
      expect(await redraft({ membership: asAdult(head) }, week)).toBe(403);
    });
    expect(await redraft({ membership: head }, { week: 'next week' })).toBe(400);
    // Drafted again two hours later, after Sam joined.
    test.context.clock.advance({ hours: 2 });
    try {
      expect(await redraft({ membership: head }, week)).toEqual({
        week: '2026-10-12',
        redrafted: true,
      });
    } finally {
      test.context.clock.advance({ hours: -2 });
    }
    expect(await opened({ membership: head })).toMatchObject({
      nextWeek: { status: 'draft', joinedSince: [] },
    });
    // Published meanwhile: it can't be drafted again, and the page says which week.
    await publish({ membership: head }, { week: '2026-10-12', version: '2' });
    const refused = await redraft({ membership: head }, week);
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 409,
      data: { week: '2026-10-12', problem: 'redraft-gone' },
    });
  });

  it('names a template’s copy in each reader’s language, in order by that name (ADR-0016 §6)', async () => {
    const head = await founded();
    const { householdId } = head;
    const { db, clock } = test.context;
    const ids: string[] = [];
    for (const name of ['Collect parcels', 'Oven']) {
      const added = await addTask(
        { db, clock, ...head },
        { name, duration: 30, frequency: 'weekly', start: '2026-10-14', onMiss: 'roll over' },
      );
      if (!added.ok) throw new Error(`No task: ${added.error}`);
      ids.push(added.taskId);
    }
    await followTemplate({ db, householdId }, ids[1] ?? '', 'clean-oven');
    await startTestHousehold(db, householdId, '2026-10-12');
    await draftPlan({ db, clock, householdId, member: 'scheduler' }, { week: '2026-10-12' });
    const tasks = async (locale: 'en' | 'nl') => {
      const page = await inLanguage(locale, () => opened({ membership: head }));
      if (typeof page === 'number') return page;
      return page.nextWeek?.members.flatMap(({ assignments }) =>
        assignments.map(({ task }) => task),
      );
    };
    // The same day and window, so by name as each reader reads it.
    expect(await tasks('en')).toEqual(['Clean the oven', 'Collect parcels']);
    expect(await tasks('nl')).toEqual(['Collect parcels', 'De oven poetsen']);
  });

  it('puts a member’s tasks in order of day, whatever their names', async () => {
    const head = await founded();
    const { householdId } = head;
    const { db, clock } = test.context;
    for (const [name, start] of [
      ['Air the beds', '2026-10-16'],
      ['Water the plants', '2026-10-13'],
    ] as const) {
      const added = await addTask(
        { db, clock, ...head },
        {
          ...{ name, start, duration: 30, frequency: 'weekly', onMiss: 'roll over', when: 'set' },
          ...{ fromDay: 0, fromTime: '08:00', toDay: 0, toTime: '20:00' },
        },
      );
      if (!added.ok) throw new Error(`No task: ${added.error}`);
    }
    await startTestHousehold(db, householdId, '2026-10-12');
    await draftPlan({ db, clock, householdId, member: 'scheduler' }, { week: '2026-10-12' });
    expect(await opened({ membership: head })).toMatchObject({
      nextWeek: {
        members: [
          {
            assignments: [
              { task: 'Water the plants', date: '2026-10-13' },
              { task: 'Air the beds', date: '2026-10-16' },
            ],
          },
        ],
      },
    });
  });

  it('shows other members no draft, then the plan once a head publishes it', async () => {
    const head = await drafted();
    const adult = asAdult(head);
    expect(await opened({ membership: adult })).toMatchObject({
      nextWeek: null,
      mayPublish: false,
    });
    await whileThey({ ...test.context, ...head }, { role: 'adult' }, async () => {
      expect(await publish({ membership: adult }, { week: '2026-10-12', version: '1' })).toBe(403);
    });
    expect(await publish({ membership: head }, { week: '2026-10-12', version: '1' })).toEqual({
      week: '2026-10-12',
      published: true,
    });
    expect(await opened({ membership: adult })).toMatchObject({
      nextWeek: { status: 'published', publishAt: null, members: [{ name: 'Robin' }] },
    });
  });

  it('leads every member to add a one-off task for this week (ADR-0006 §3)', async () => {
    const head = await drafted();
    for (const membership of [head, asAdult(head)]) {
      expect(await opened({ membership })).toMatchObject({ mayAddOneOffs: true });
    }
  });

  it('publishes nothing a head hasn’t seen, and says which week (ADR-0019 §5)', async () => {
    const membership = await drafted();
    const refused = await publish({ membership }, { week: '2026-10-12', version: '2' });
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 409,
      data: { week: '2026-10-12', problem: 'conflict' },
    });
    const gone = await publish({ membership }, { week: '2026-10-19', version: '1' });
    expect(isActionFailure(gone) && gone).toMatchObject({
      status: 409,
      data: { week: '2026-10-19', problem: 'not-found' },
    });
    expect(await publish({ membership }, { week: 'next week', version: '1' })).toBe(400);
    expect(await opened({ membership })).toMatchObject({ nextWeek: { status: 'draft' } });
  });

  it('is forbidden to a member who can’t view it', async () => {
    const { householdId, member } = await drafted();
    const profile = { householdId, member: { ...member, hasAccount: false } };
    await whileThey({ ...test.context, householdId, member }, { hasAccount: false }, async () => {
      expect(await opened({ membership: profile })).toBe(403);
      expect(await publish({ membership: profile }, { week: '2026-10-12', version: '1' })).toBe(
        403,
      );
    });
  });

  it('is not found outside a household', async () => {
    const fields = { week: '2026-10-12', version: '1' };
    expect(await opened({ membership: null })).toBe(404);
    expect(await publish({ membership: null }, fields)).toBe(404);
  });
});

/**
 * A household in Brussels started this week, Monday 5 October 2026, with dishes every day from
 * today, Thursday 8 October, shared between Robin, its head, and Kim, a profile without an account,
 * in a published plan (ADR-0006 §2).
 */
const published = async () => {
  const head = await founded();
  const { householdId } = head;
  const { db, clock } = test.context;
  const kim = await addAdult({ db, clock, ...head }, { name: 'Kim' });
  if (!kim.ok) throw new Error('No Kim');
  const task = await addTask(
    { db, clock, ...head },
    { name: 'Dishes', duration: 20, frequency: 'daily', start: '2026-10-08', onMiss: 'roll over' },
  );
  if (!task.ok) throw new Error(`No task: ${task.error}`);
  await startTestHousehold(db, householdId, '2026-10-05');
  const scheduler = { db, clock, householdId, member: 'scheduler' as const };
  await draftPlan(scheduler, { week: '2026-10-05' });
  await publishPlan(scheduler, { week: '2026-10-05' });
  return { head, kim: kim.memberId, task: task.taskId };
};

/** Sends the plan's form `action` with `fields`; a field given a list is sent once per value. */
const send = async (
  action: 'complete' | 'completeBy' | 'undo' | 'feedback',
  locals: object,
  fields: Record<string, string | string[]>,
) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const one of [value].flat()) body.append(name, one);
  }
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  try {
    return await actions[action]({
      locals: { flags: {}, ...locals },
      request,
    } as unknown as Parameters<(typeof actions)[typeof action]>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/** The items of this week's plan of `name`, as `locals` sees them. */
const itemsOf = async (locals: object, name: string) => {
  const page = await opened(locals);
  if (typeof page === 'number') throw new Error(`Status ${String(page)}`);
  return page.thisWeek?.members.find((member) => member.name === name)?.assignments ?? [];
};

describe('where a task stands today (ADR-0049 §3)', () => {
  it('is said of the reader’s own only, as another’s would tell that they missed one (ADR-0006 §5)', async () => {
    const { head } = await published();
    const { clock } = test.context;
    // Sunday: each has two of the four days, so at least one of an earlier day still open.
    clock.advance({ hours: 72 });
    try {
      const robins = await itemsOf({ membership: head }, 'Robin');
      expect(robins).toHaveLength(2);
      for (const { date, place } of robins) {
        expect(place).toEqual({ in: date === '2026-10-11' ? 'today' : 'earlier' });
      }
      const kims = await itemsOf({ membership: head }, 'Kim');
      expect(kims.map(({ place }) => place)).toEqual([null, null]);
    } finally {
      clock.advance({ hours: -72 });
    }
  });

  it('has the last day of what can wait, and whether that is today (ADR-0046)', async () => {
    const head = await founded();
    const { db, clock } = test.context;
    await addTask(
      { db, clock, ...head },
      { name: 'Vacuum', duration: 30, frequency: 'weekly', onMiss: 'roll over' },
    );
    await startTestHousehold(db, head.householdId, '2026-10-05');
    const scheduler = {
      db,
      clock,
      householdId: head.householdId,
      member: 'scheduler' as const,
    };
    await draftPlan(scheduler, { week: '2026-10-05' });
    await publishPlan(scheduler, { week: '2026-10-05' });
    const by = { in: 'can wait', by: '2026-10-11' };
    expect(await itemsOf({ membership: head }, 'Robin')).toMatchObject([
      { place: { ...by, isToday: false } },
    ]);
    clock.advance({ hours: 72 });
    try {
      expect(await itemsOf({ membership: head }, 'Robin')).toMatchObject([
        { place: { ...by, isToday: true } },
      ]);
    } finally {
      clock.advance({ hours: -72 });
    }
  });
});

describe('moving a task to someone else (ADR-0006 §2–§3)', () => {
  it('lets a head move a task of the draft, which then says a head assigned it', async () => {
    const membership = await drafted();
    const { db, clock } = test.context;
    const added = await addAdult({ db, clock, ...membership }, { name: 'Alex' });
    if (!added.ok) throw new Error('No adult');
    const page = (await opened({ membership })) as {
      nextWeek: {
        members: {
          id: string;
          assignments: { id: string; occurrence: string; move: { version: number } | null }[];
        }[];
      };
    };
    const [robin, alex] = page.nextWeek.members;
    const [item] = robin?.assignments ?? [];
    if (!item?.move || !alex) throw new Error('Nothing to move');
    const fields = {
      occurrence: item.occurrence,
      assignment: item.id,
      version: String(item.move.version),
      member: alex.id,
    };
    // Robin has it already, so it isn't said to be someone else's now.
    const theirs = await move({ membership }, { ...fields, member: robin?.id ?? '' });
    expect(isActionFailure(theirs) && theirs).toMatchObject({
      status: 409,
      data: { occurrence: item.occurrence, assignment: item.id, problem: 'already-theirs' },
    });
    expect(await move({ membership }, fields)).toEqual({
      occurrence: item.occurrence,
      assignment: item.id,
      moved: true,
    });
    expect(await opened({ membership })).toMatchObject({
      nextWeek: {
        members: [
          { assignments: [] },
          { id: alex.id, assignments: [{ id: item.id, reason: 'assigned by head' }] },
        ],
      },
    });
    // The same form again comes too late: the task moved on since.
    const again = await move({ membership }, fields);
    expect(isActionFailure(again) && again).toMatchObject({
      status: 409,
      data: { occurrence: item.occurrence, assignment: item.id, problem: 'move-conflict' },
    });
    expect(await move({ membership }, { ...fields, member: 'Alex' })).toBe(400);
    await whileThey({ ...test.context, ...membership }, { role: 'adult' }, async () => {
      expect(await move({ membership: asAdult(membership) }, fields)).toBe(403);
    });
  });

  it('lets a head take a task of the draft away from everyone', async () => {
    const membership = await drafted();
    const { db, clock } = test.context;
    const added = await addAdult({ db, clock, ...membership }, { name: 'Alex' });
    if (!added.ok) throw new Error('No adult');
    const open = async () =>
      (await opened({ membership })) as {
        nextWeek: {
          members: {
            assignments: { id: string; occurrence: string; move: { version: number } }[];
          }[];
          unassigned: { id: string; cause: string }[];
        };
      };
    const item = (await open()).nextWeek.members[0]?.assignments[0];
    if (!item) throw new Error('Nothing to take away');
    const { id: assignment, occurrence } = item;
    const version = String(item.move.version);
    const fields = { occurrence, assignment, version, member: 'nobody' };
    expect(await move({ membership }, fields)).toEqual({
      occurrence,
      assignment,
      unassigned: true,
    });
    expect((await open()).nextWeek).toMatchObject({
      members: [{ assignments: [] }, { assignments: [] }],
      unassigned: [{ id: assignment, cause: 'unassigned by head' }],
    });
  });
});

describe('a task that isn’t for someone, by its rules (ADR-0001 §3, §7)', () => {
  /** The published dishes, which Robin excludes Kim from, and one each of theirs still to do. */
  const excluding = async () => {
    const { head: membership, kim, task } = await published();
    const { db, clock } = test.context;
    const context = { db, clock, ...membership };
    const found = await taskToEdit(context, { taskId: task });
    if (!found.ok) throw new Error(found.error);
    const saved = await editTask(context, {
      taskId: task,
      version: found.task.version,
      name: 'Dishes',
      duration: 20,
      frequency: 'daily',
      start: '2026-10-08',
      onMiss: 'roll over',
      constraints: [{ memberId: kim, constraint: 'excluded' }],
    });
    if (!saved.ok) throw new Error(saved.error);
    const locals = { membership };
    const [robins] = await itemsOf(locals, 'Robin');
    const [kims] = await itemsOf(locals, 'Kim');
    if (!robins?.move || !kims) throw new Error('Not both have one');
    return { membership, kim, locals, robins, kims, version: robins.move.version };
  };

  it('warns a head who moves one to them, and moves it once they go ahead', async () => {
    const { membership, kim, robins, version } = await excluding();
    const { occurrence } = robins;
    const fields = { occurrence, assignment: robins.id, version: String(version), member: kim };
    const warned = await move({ membership }, fields);
    expect(isActionFailure(warned) && warned).toMatchObject({
      status: 409,
      data: {
        occurrence,
        assignment: robins.id,
        problem: 'against-rule',
        rule: 'excluded',
        member: kim,
      },
    });
    expect(await move({ membership }, { ...fields, despiteRule: 'true' })).toEqual({
      occurrence,
      assignment: robins.id,
      moved: true,
    });
  });

  it('refuses a head who logs that they picked it up (ADR-0002 §4)', async () => {
    const { kim, locals, robins } = await excluding();
    const { occurrence } = robins;
    const refused = await send('completeBy', locals, { occurrence, doer: kim });
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 409,
      data: { occurrence, problem: 'not-for-them', members: [kim] },
    });
  });

  it('refuses it to them in a swap, whether they ask for it or are offered it (ADR-0002 §5)', async () => {
    const { membership, kim, locals, robins, kims } = await excluding();
    // Robin acts for Kim, a profile without an account.
    const asked = await propose(locals, {
      occurrence: kims.occurrence,
      from: kim,
      give: kims.id,
      choice: `${membership.member.id}:${robins.id}`,
    });
    expect(isActionFailure(asked) && asked).toMatchObject({
      status: 409,
      data: { occurrence: kims.occurrence, problem: 'swap-not-for-them', take: robins.id },
    });
    const { occurrence } = robins;
    const fields = { occurrence, from: membership.member.id, give: robins.id, choice: `${kim}:` };
    expect(await propose(locals, fields)).toEqual({ occurrence, proposed: true });
    const page = await opened(locals);
    if (typeof page === 'number') throw new Error(`Status ${String(page)}`);
    const swap = page.swaps[0]?.id ?? '';
    const refused = await answer(locals, { swap, answer: 'accept' });
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 409,
      data: { swapProblem: 'not-for-them', swap },
    });
  });
});

describe('withdrawing a swap (ADR-0002 §5, clarification)', () => {
  it('is for whoever may act for the proposer', async () => {
    const { head: membership, kim } = await published();
    const locals = { membership, flags: {} };
    // Robin acts for Kim, a profile without an account.
    const [kims] = await itemsOf(locals, 'Kim');
    if (!kims) throw new Error('Kim has nothing');
    const { occurrence } = kims;
    const choice = `${membership.member.id}:`;
    const proposed = await propose(locals, { occurrence, from: kim, give: kims.id, choice });
    expect(proposed).toEqual({ occurrence, proposed: true });
    const swapsOf = async (seen: object) => {
      const page = await opened(seen);
      if (typeof page === 'number') throw new Error(`Status ${String(page)}`);
      return page.swaps;
    };
    const [waiting] = await swapsOf(locals);
    expect(waiting?.mayWithdraw).toBe(true);
    const swap = waiting?.id ?? '';
    expect(await withdraw(locals, { swap: 'the dishes' })).toBe(400);
    expect(await withdraw({ ...locals, membership: null }, { swap })).toBe(404);
    expect(await withdraw(locals, { swap })).toEqual({ answered: 'withdrawn' });
    expect(await swapsOf(locals)).toEqual([]);
    const late = await withdraw(locals, { swap });
    expect(isActionFailure(late) && late).toMatchObject({
      status: 409,
      data: { swapProblem: 'not-found', swap },
    });
  });
});

describe('marking a task done, and undoing it (ADR-0006 §4)', () => {
  it('takes one kept without a connection only from whoever made it (ADR-0019 §7)', async () => {
    const { head } = await published();
    const locals = { membership: head, flags: {} };
    const [item] = await itemsOf(locals, 'Robin');
    if (!item) throw new Error('Nothing for Robin');
    const { occurrence } = item;
    const doer = head.member.id;
    // Made by someone else, who was signed in on this device before.
    const by = '00000000-0000-4000-8000-000000000000';
    const refused = { status: 403, data: { problem: 'someone-elses' } };
    expect(await send('complete', locals, { occurrence, by })).toMatchObject(refused);
    expect(await send('completeBy', locals, { occurrence, doer, by })).toMatchObject(refused);
    expect((await itemsOf(locals, 'Robin'))[0]?.completion).toBeNull();
    const own = { occurrence, by: head.member.id };
    expect(await send('complete', locals, own)).toEqual({ occurrence, completed: true });
    // Sent again, as when the answer was lost, it changes nothing.
    expect(await send('complete', locals, own)).toEqual({ occurrence, completed: true });
  });

  it('says that the week is over, of one sent only after it (ADR-0019 §7)', async () => {
    const { head } = await published();
    const locals = { membership: head, flags: {} };
    const [item] = await itemsOf(locals, 'Robin');
    if (!item) throw new Error('Nothing for Robin');
    const { occurrence } = item;
    test.context.clock.advance({ hours: 7 * 24 });
    const late = await send('complete', locals, { occurrence, by: head.member.id });
    test.context.clock.advance({ hours: -7 * 24 });
    expect(late).toMatchObject({
      status: 409,
      data: { occurrence, problem: 'week-over' },
    });
  });

  it('says that a child’s waits for approval, once that is released (CODE-20)', async () => {
    const { head } = await published();
    const { db, clock } = test.context;
    const context = { db, clock, ...head };
    const lou = await addChild(
      { ...context, consentText: { text: 'I agree.', language: 'en' } },
      { name: 'Lou', birthDate: '2016-03-01', consent: true },
    );
    if (!lou.ok) throw new Error('No Lou');
    await setApproval(context, { member: lou.memberId, on: true });
    const [item] = await itemsOf({ membership: head }, 'Robin');
    const occurrence = item?.occurrence ?? '';
    const membership = { ...head, member: { ...head.member, twoFactor: false } };
    await send('completeBy', { membership }, { occurrence, doer: lou.memberId });
    const waits = async (approval: boolean) => {
      const flags = { 'child-approval': approval };
      const items = await itemsOf({ flags, membership: head }, 'Robin');
      return items.find((i) => i.occurrence === occurrence)?.completion?.waits;
    };
    expect(await waits(true)).toBe(true);
    expect(await waits(false)).toBe(false);
  });

  it('lets a member mark their own done with one tap, and undo it', async () => {
    const { head } = await published();
    const locals = { membership: head };
    const [item] = await itemsOf(locals, 'Robin');
    if (!item) throw new Error('Nothing for Robin');
    expect(item).toMatchObject({ completable: true, completion: null });
    const { occurrence } = item;
    expect(await send('complete', locals, { occurrence })).toEqual({ occurrence, completed: true });
    const [done] = await itemsOf(locals, 'Robin');
    expect(done).toMatchObject({
      occurrence,
      completable: false,
      completion: {
        // Thursday 8 October, 10:00 in Brussels: the time for whom it credits (ADR-0018 §3).
        day: '2026-10-08',
        at: Date.parse('2026-10-08T08:00:00Z'),
        doers: [{ id: head.member.id, name: 'Robin' }],
        // Who did it logged it.
        loggedBy: null,
        mayUndo: true,
      },
    });
    const completion = done?.completion?.id ?? '';
    expect(await send('undo', locals, { occurrence, completion })).toEqual({
      occurrence,
      undone: true,
    });
    const refused = await send('undo', locals, { occurrence, completion });
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 409,
      data: { occurrence, problem: 'not-found' },
    });
    expect(await itemsOf(locals, 'Robin')).toContainEqual(
      expect.objectContaining({ occurrence, completable: true, completion: null }),
    );
  });

  it('lets a member mark done whom they choose, and shows others the day only', async () => {
    const { head, kim } = await published();
    const locals = { membership: head };
    const [item] = await itemsOf(locals, 'Kim');
    if (!item) throw new Error('Nothing for Kim');
    const { occurrence } = item;
    // Nobody chosen: the choice needs changing (UI-10).
    const none = await send('completeBy', locals, { occurrence });
    expect(isActionFailure(none) && none).toMatchObject({
      status: 400,
      data: { occurrence, problem: 'no-doers' },
    });
    expect(await send('completeBy', locals, { occurrence, doer: [kim] })).toEqual({
      occurrence,
      completed: true,
    });
    // Another member, Kim as if with an account, sees when it was done to the day only, here;
    // Kim's own completion shows the time to Kim.
    const other = { membership: asAdult(head) };
    expect(await itemsOf(other, 'Kim')).toContainEqual(
      expect.objectContaining({
        occurrence,
        completion: expect.objectContaining({ day: '2026-10-08', at: null }) as unknown,
      }),
    );
    const asKim = {
      membership: {
        householdId: head.householdId,
        member: { id: kim, role: 'adult' as const, hasAccount: true, twoFactor: false },
      },
    };
    expect(await itemsOf(asKim, 'Kim')).toContainEqual(
      expect.objectContaining({
        occurrence,
        completion: expect.objectContaining({
          at: Date.parse('2026-10-08T08:00:00Z'),
          mayUndo: true,
        }) as unknown,
      }),
    );
  });

  it('says who did it already, when someone else marked it done first (ADR-0019 §6)', async () => {
    const { head } = await published();
    const locals = { membership: head };
    const [item] = await itemsOf(locals, 'Robin');
    if (!item) throw new Error('Nothing for Robin');
    const { occurrence } = item;
    await send('complete', locals, { occurrence });
    const again = await send('completeBy', locals, { occurrence, doer: [head.member.id, ''] });
    expect(again).toBe(400);
    const refused = await send(
      'complete',
      { ...locals, membership: asAdult(head) },
      { occurrence },
    );
    // The same member, the same completion: changing nothing.
    expect(refused).toEqual({ occurrence, completed: true });
    const kimFirst = await published();
    const [kims] = await itemsOf({ membership: kimFirst.head }, 'Kim');
    if (!kims) throw new Error('Nothing for Kim');
    const kimsLocals = { membership: kimFirst.head };
    await send('completeBy', kimsLocals, { occurrence: kims.occurrence, doer: [kimFirst.kim] });
    const taken = await send('complete', kimsLocals, { occurrence: kims.occurrence });
    expect(isActionFailure(taken) && taken).toMatchObject({
      status: 409,
      data: {
        occurrence: kims.occurrence,
        problem: 'already-done',
        doers: [{ id: kimFirst.kim, name: 'Kim' }],
      },
    });
  });

  it('refuses what can’t be marked done, and a profile without an account (ADR-0018 §4)', async () => {
    const membership = await drafted();
    const locals = { membership };
    const draft = await opened(locals);
    if (typeof draft === 'number') throw new Error(`Status ${String(draft)}`);
    const occurrence = draft.nextWeek?.members[0]?.assignments[0]?.occurrence ?? '';
    const refused = await send('complete', locals, { occurrence });
    expect(isActionFailure(refused) && refused).toMatchObject({
      status: 409,
      data: { occurrence, problem: 'not-completable' },
    });
    expect(await send('complete', locals, { occurrence: 'the dishes' })).toBe(400);
    expect(await send('undo', locals, { occurrence, completion: 'the dishes' })).toBe(400);
    const profile = {
      membership: { ...membership, member: { ...membership.member, hasAccount: false } },
    };
    await whileThey({ ...test.context, ...membership }, { hasAccount: false }, async () => {
      expect(await send('complete', profile, { occurrence })).toBe(403);
    });
  });

  it('is not found outside a household', async () => {
    const occurrence = crypto.randomUUID();
    for (const action of ['complete', 'completeBy', 'undo'] as const) {
      expect(await send(action, { membership: null }, { occurrence })).toBe(404);
    }
    for (const swap of [propose, answer]) expect(await swap({ membership: null }, {})).toBe(404);
  });
});

describe('how a task was, after doing it (ADR-0003 §3b)', () => {
  const robins = async () => {
    const { head } = await published();
    const locals = { membership: head };
    const [item] = await itemsOf(locals, 'Robin');
    if (!item) throw new Error('Nothing for Robin');
    return { locals, occurrence: item.occurrence };
  };

  it('asks whoever just did it, in the answer to their form only, and saves what they say', async () => {
    const { locals, occurrence } = await robins();
    vi.mocked(feedbackAsked).mockResolvedValueOnce(true);
    const done = await send('complete', locals, { occurrence });
    const [item] = await itemsOf(locals, 'Robin');
    const completion = item?.completion?.id ?? '';
    expect(done).toEqual({ occurrence, completed: true, ask: completion });
    expect(feedbackAsked).toHaveBeenLastCalledWith(
      expect.objectContaining({ member: locals.membership.member }),
      completion,
    );
    // The page itself says nothing of it, to them or to anyone.
    expect(JSON.stringify(await opened(locals))).not.toMatch(/"ask"|feedback/i);
    const fields = { occurrence, completion, answer: 'harder' };
    expect(await send('feedback', locals, fields)).toEqual({ occurrence, answeredFeedback: true });
    expect(JSON.stringify(await opened(locals))).not.toMatch(/harder|feedback/i);
    expect(await send('feedback', locals, { ...fields, answer: 'awful' })).toBe(400);
    await send('undo', locals, { occurrence, completion });
    const gone = await send('feedback', locals, fields);
    expect(isActionFailure(gone) && gone).toMatchObject({
      status: 409,
      data: { occurrence, problem: 'feedback-gone' },
    });
  });

  it('asks nothing about a completion that isn’t drawn', async () => {
    const { locals, occurrence } = await robins();
    expect(await send('complete', locals, { occurrence })).toEqual({ occurrence, completed: true });
  });

  it('is forbidden to a profile, and not found outside a household', async () => {
    const { head } = await published();
    const profile = { ...head, member: { ...head.member, hasAccount: false } };
    expect(await send('feedback', { membership: profile }, {})).toBe(403);
    expect(await send('feedback', { membership: null }, {})).toBe(404);
  });
});

describe('tasks that run out of dates (ADR-0042 §3)', () => {
  it('names them for a head, with their last date', async () => {
    const membership = await founded();
    const { db, clock } = test.context;
    const task = await addTask(
      { db, clock, ...membership },
      {
        ...{ name: 'Put the PMD bin out', duration: 5, onMiss: 'roll over', frequency: 'advanced' },
        ...{ rules: [], extraDates: ['2026-10-20', '2026-10-13'], exceptionDates: [] },
      },
    );
    if (!task.ok) throw new Error(`No task: ${task.error}`);
    const name = 'Put the PMD bin out';
    expect(await opened({ membership })).toMatchObject({
      runOut: [{ task: { id: task.taskId, name }, names: [name], last: '2026-10-20' }],
    });
    expect(await opened({ membership: asAdult(membership) })).toMatchObject({ runOut: [] });
  });

  it('leads to the task it names first, in the reader’s language', async () => {
    const membership = await founded();
    const { db, clock } = test.context;
    const context = { db, clock, ...membership };
    const out = await addTask(context, {
      ...{ name: 'Bin out', duration: 5, onMiss: 'roll over', frequency: 'advanced' },
      ...{ rules: [], extraDates: ['2026-10-20'], exceptionDates: [] },
    });
    if (!out.ok) throw new Error(`No task: ${out.error}`);
    const back = await addTask(context, {
      ...{ name: 'Take the bin in', duration: 5, onMiss: 'roll over' },
      ...{ frequency: 'shared', sharedWith: out.taskId },
    });
    if (!back.ok) throw new Error(`No task: ${back.error}`);
    // Named by its template, which the use case can't sort in the reader's language.
    await followTemplate(context, out.taskId, 'bin-recycling');
    const name = 'Put out the recycling';
    expect(await opened({ membership })).toMatchObject({
      runOut: [{ task: { id: out.taskId, name }, names: [name, 'Take the bin in'] }],
    });
  });
});
