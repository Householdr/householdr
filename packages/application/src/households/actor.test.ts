import {
  activityLog,
  comparisons,
  completionCredits,
  guardianRequests,
  invitations,
  members,
  plans,
  profileGuardians,
  tasks,
  type Database,
  type Transaction,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { can } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerFirstRound } from '../burdens/first-round';
import { completeOccurrence } from '../completions/complete-occurrence';
import { draftPlan } from '../plans/draft-plan';
import { planningOf } from '../plans/planning';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold } from '../plans/testing';
import { changeShare } from '../shares/shares';
import { addOneOff } from '../tasks/add-one-off';
import { addTask } from '../tasks/add-task';
import { lockWaits } from '../testing';
import { holdHousehold } from './actor';
import { correctProfile } from './correct-profile';
import { askToDeleteProfile } from './delete-profile';
import { endMembership } from './end-membership';
import { becomeAdult, becomeHead } from './head-proposals';
import { invite, revokeInvitation } from './invitations';
import { removeMember } from './remove-member';
import { inviteAgain, unlinkAccount } from './unlink-account';

// Whoever changes something in a household does it as who they are when it happens, not as who they
// were when their request came in (ADR-0017 §2, TEST-10), on a real database (TEST-11). These are one
// or more of each kind of use case; a lint rule has the others take the same step.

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

/** Robin and Sam, both heads, Alex with an account, and Kim and child Mo, whom Alex guards, without. */
const household = async () => {
  const h = await plannedHousehold(db, { started: '2026-10-05' });
  const chores = [
    await h.task('Dishes', 20, 'daily', '2026-10-08'),
    await h.task('Windows', 30, 'daily', '2026-10-08'),
  ];
  const [, kim, mo] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values([
        { householdId: h.householdId, name: 'Sam', role: 'head' },
        { householdId: h.householdId, name: 'Kim', role: 'adult' },
        { householdId: h.householdId, name: 'Mo', role: 'child', birthDate: '2018-03-01' },
      ])
      .returning({ id: members.id }),
  );
  if (!kim || !mo) throw new Error('No profiles');
  await h.inIt(async (tx) => {
    const [alex] = await tx
      .select({ accountId: members.accountId })
      .from(members)
      .where(eq(members.id, h.alex));
    if (!alex?.accountId) throw new Error('No account');
    await tx
      .insert(profileGuardians)
      .values({ householdId: h.householdId, memberId: mo.id, accountId: alex.accountId });
  });
  return { ...h, chores, kim: kim.id, mo: mo.id };
};
type Household = Awaited<ReturnType<typeof household>>;

const accountOf = async (h: Household, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ accountId: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.accountId) throw new Error('No account');
  return { accountId: row.accountId };
};

/** What Robin does, as the guard found them when the request came in: a head. */
const actions: [string, (h: Household) => Promise<unknown>][] = [
  [
    'correcting a profile',
    (h) =>
      correctProfile(
        { ...h.head, consentText: { text: 'I agree.', language: 'en' } },
        {
          member: h.kim,
          name: 'Kit',
          role: 'adult',
          birthDate: undefined,
          consent: undefined,
          version: 1,
        },
      ),
  ],
  ['inviting', (h) => invite(h.head, { member: h.kim })],
  ['inviting again', (h) => inviteAgain({ ...h.head, recentSignIn: true }, { member: h.alex })],
  [
    'removing a member',
    (h) => removeMember({ ...h.head, queue, recentSignIn: true }, { member: h.alex }),
  ],
  [
    'unlinking an account',
    (h) => unlinkAccount({ ...h.head, queue, recentSignIn: true }, { member: h.alex }),
  ],
  [
    'playing a child’s first round',
    (h) => answerFirstRound(h.head, { member: h.mo, tasks: h.chores, harder: h.chores[0] }),
  ],
  ['revoking an invitation', (h) => revokeInvitation(h.head, { member: h.kim })],
  [
    'asking to delete a profile',
    async (h) => {
      const { accountId: account } = await accountOf(h, h.robin);
      const asks = { queue, account, counterKey: (kind: string, of: string) => `${kind} ${of}` };
      return askToDeleteProfile({ ...h.head, recentSignIn: true, asks }, { member: h.mo });
    },
  ],
  ['changing a share', (h) => changeShare(h.head, { member: h.alex, percent: 50, version: 1 })],
  [
    'adding a task',
    (h) =>
      addTask(h.head, { name: 'Oven', duration: 30, frequency: 'weekly', onMiss: 'roll over' }),
  ],
  ['drafting a plan', (h) => draftPlan(h.head, { week: '2026-10-12' })],
];

type Change = (tx: Transaction, h: Household) => Promise<unknown>;

/** Robin leaves the household. */
const leaving: Change = async (tx, h) =>
  endMembership(
    tx,
    { householdId: h.householdId, planning: await planningOf(tx), now: h.clock.now() },
    h.robin,
    { showsName: true },
  );
const steppingDown: Change = (tx, h) => becomeAdult(tx, h.robin);

const changes: [string, Change][] = [
  ['stops being a head', steppingDown],
  ['leaves', leaving],
];

/** Everything these actions change in the household. */
const state = async (tx: Transaction) => [
  await tx.select().from(members).orderBy(members.id),
  await tx.select().from(invitations).orderBy(invitations.memberId),
  await tx.select().from(comparisons).orderBy(comparisons.id),
  await tx.select().from(guardianRequests).orderBy(guardianRequests.id),
  await tx.select().from(tasks).orderBy(tasks.id),
  await tx.select().from(plans).orderBy(plans.id),
  await tx.select().from(activityLog).orderBy(activityLog.id),
];

/** What `act` gives if its request came in before `change` and happens after, and the state between. */
async function overtaken(h: Household, act: (h: Household) => Promise<unknown>, change: Change) {
  return h.inIt(async (tx) => {
    await planningOf(tx, { lock: true });
    const acting = act(h);
    // It came in, and waits for the household.
    await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
    await change(tx, h);
    return { result: () => acting, before: await state(tx) };
  });
}

describe('holdHousehold (ADR-0017 §2)', () => {
  const actorAfter = (h: Household, change: Change, context = h.head) =>
    h.inIt(async (tx) => {
      await change(tx, h);
      return (await holdHousehold(tx, context)).actor;
    });

  it('gives who acts as they are, with what the household plans by', async () => {
    const h = await household();
    const held = await h.inIt((tx) => holdHousehold(tx, h.head));
    expect(held).toEqual({ planning: await h.inIt((tx) => planningOf(tx)), actor: h.head.member });
  });

  it('gives a role taken or given up since, and no other powers with it', async () => {
    const h = await household();
    expect(await actorAfter(h, steppingDown)).toEqual({ ...h.head.member, role: 'adult' });
    const promoted = await actorAfter(h, (tx) => becomeHead(tx, h.alex), h.adult);
    expect(promoted).toEqual({ ...h.adult.member, role: 'head' });
    // Two factors stay as the guard found them.
    expect(can(promoted, { action: 'household.tasks' })).toBe(false);
  });

  it('lets nothing be done by someone who left, or whose account was unlinked', async () => {
    const left = await household();
    const unlinked = await household();
    for (const actor of [
      await actorAfter(left, leaving),
      await actorAfter(
        unlinked,
        (tx, { alex }) => tx.update(members).set({ accountId: null }).where(eq(members.id, alex)),
        unlinked.adult,
      ),
    ]) {
      expect(can(actor, { action: 'household.view' })).toBe(false);
      expect(can(actor, { action: 'completion.log', member: actor })).toBe(false);
    }
  });

  it('gives the scheduler as it is', async () => {
    const h = await household();
    const { actor } = await h.inIt((tx) => holdHousehold(tx, h.scheduler));
    expect(actor).toBe('scheduler');
  });
});

describe.each(actions)('%s (ADR-0017 §2)', (_, act) => {
  it('is done by a head', async () => {
    expect(await act(await household())).toMatchObject({ ok: true });
  });

  it.each(changes)('is refused if the head %s before it happens', async (_change, change) => {
    const h = await household();
    const { result, before } = await overtaken(h, act, change);
    expect(await result()).toEqual({ ok: false, error: 'not-allowed' });
    expect(await h.inIt(state)).toEqual(before);
  });
});

describe('what every member may do (ADR-0006 §3, §4)', () => {
  const oneOff = (h: Household) =>
    addOneOff(h.head, { name: 'Lamp', duration: 10, date: '2026-10-09', onMiss: 'roll over' });

  it('stays theirs once they are no longer a head, and not once they left', async () => {
    const still = await household();
    expect(await (await overtaken(still, oneOff, steppingDown)).result()).toMatchObject({
      ok: true,
    });
    const h = await household();
    const { result, before } = await overtaken(h, oneOff, leaving);
    expect(await result()).toEqual({ ok: false, error: 'not-allowed' });
    expect(await h.inIt(state)).toEqual(before);
  });

  /** Robin says that Mo, whose work a head approves, did the dishes. */
  const planned = async () => {
    const h = await household();
    await h.inIt((tx) =>
      tx.update(members).set({ needsApproval: true }).where(eq(members.id, h.mo)),
    );
    const week = '2026-10-05';
    await draftPlan(h.head, { week });
    await publishPlan(h.head, { week, version: (await h.plan(week))?.version });
    const dishes = (await h.occurrences()).find(({ date }) => date === '2026-10-08');
    const done = () => completeOccurrence(h.head, { occurrence: dishes?.id, doers: [h.mo] });
    const approvals = () =>
      h.inIt((tx) => tx.select({ approval: completionCredits.approval }).from(completionCredits));
    return { h, done, approvals };
  };

  it('approves a child’s work only if a head logs it', async () => {
    const byHead = await planned();
    expect(await byHead.done()).toMatchObject({ ok: true });
    expect(await byHead.approvals()).toEqual([{ approval: null }]);
    const byAdult = await planned();
    const { result } = await overtaken(byAdult.h, byAdult.done, steppingDown);
    expect(await result()).toMatchObject({ ok: true });
    expect(await byAdult.approvals()).toEqual([{ approval: 'pending' }]);
  });

  it('logs nothing for others by someone who left', async () => {
    const { h, done, approvals } = await planned();
    const { result } = await overtaken(h, done, leaving);
    expect(await result()).toEqual({ ok: false, error: 'not-allowed' });
    expect(await approvals()).toEqual([]);
  });
});
