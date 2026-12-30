import {
  accountEmails,
  accountPushes,
  accounts,
  activityLog,
  assignments,
  invitations,
  members,
  parentalConsents,
  profileGuardians,
  swaps,
  taskConstraints,
  tasks,
  type Database,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { desc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { proposeSwap } from '../plans/swaps';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { managedTestAccount } from '../testing';
import { editTask } from '../tasks/edit-task';
import { taskToEdit } from '../tasks/task-to-edit';
import { householdActivity } from './activity';
import { leaveHousehold } from './leave';
import { membership, type HouseholdContext } from './membership';
import { memberToRemove, removeMember } from './remove-member';

// Heads removing a member (ADR-0005 §4, ADR-0018 §4–§5, with their clarifications), on a real
// database (TEST-11) with a clock the tests set (TEST-2).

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

// The household's clock reads Thursday 8 October 2026, 10:00 in Brussels; weeks start on Mondays.
const thisWeek = '2026-10-05';

/** Robin, a head with two factors, and Alex, with this week's plan published: started now. */
async function started() {
  const h = await plannedHousehold(db, { started: thisWeek, startedNow: true });
  await h.task('Dishes', 20, 'daily', '2026-10-08');
  await draftPlan(h.head, { week: thisWeek });
  const plan = await h.plan(thisWeek);
  await publishPlan(h.head, { week: thisWeek, version: plan?.version });
  return h;
}

const recently = (context: HouseholdContext, recentSignIn = true) => ({
  ...context,
  queue,
  recentSignIn,
});

/** A member's record. */
const row = async (h: PlannedHousehold, id: string) => {
  const [found] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, id)));
  return found;
};

/** Adds a profile to the household, a child with a guardian and a consent record if `child`. */
const profile = async (h: PlannedHousehold, name: string, child = false) => {
  const [added] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({
        householdId: h.householdId,
        name,
        role: child ? 'child' : 'adult',
        birthDate: child ? '2016-03-01' : null,
        joinedAt: new Date('2026-10-01T00:00:00Z'),
      })
      .returning({ id: members.id }),
  );
  if (!added) throw new Error('No profile');
  return added.id;
};

describe('removeMember (ADR-0005 §4, ADR-0018 §4)', () => {
  it('ends the membership as leaving does, shown as “Former member”, and logs it', async () => {
    const h = await started();
    const accountId = (await row(h, h.alex))?.accountId;
    expect(await removeMember(recently(h.head), { member: h.alex })).toEqual({ ok: true });
    expect(await row(h, h.alex)).toMatchObject({
      leftAt: new Date('2026-10-08T08:00:00Z'),
      accountId: null,
      showsName: false,
    });
    if (!accountId) throw new Error('No account');
    expect(await membership({ db, clock: h.clock }, accountId, h.householdId)).toBeNull();
    // What Alex had to do went to Robin.
    const plan = await h.plan(thisWeek);
    expect(new Set(plan?.rows.map((r) => r.member))).toEqual(new Set(['Robin']));
    // Every member sees it, the subject as a former member (ADR-0018 §2, §5).
    const log = await householdActivity(h.head);
    expect(log.ok && log.entries.map((e) => [e.action, e.actor, e.subject, e.byReader])).toEqual([
      ['member.removed', 'Robin', null, true],
    ]);
  });

  it('closes the pending swaps of the member removed, as leaving does (ADR-0019 §6)', async () => {
    const h = await started();
    const [sunday] = await h.inIt((tx) =>
      tx.select({ id: assignments.id }).from(assignments).orderBy(desc(assignments.windowStart)),
    );
    if (!sunday) throw new Error('No dishes');
    await h.inIt((tx) =>
      tx.update(assignments).set({ memberId: h.alex }).where(eq(assignments.id, sunday.id)),
    );
    const proposed = await proposeSwap(h.adult, { from: h.alex, give: sunday.id, to: h.robin });
    if (!proposed.ok) throw new Error('Not proposed');
    expect(await removeMember(recently(h.head), { member: h.alex })).toEqual({ ok: true });
    expect(await h.inIt((tx) => tx.select({ status: swaps.status }).from(swaps))).toEqual([
      { status: 'void' },
    ]);
  });

  it.each(['removed', 'leaving'])(
    'takes the constraints of a member %s along, before the draft is made again (ADR-0001 §3, clarification)',
    async (how) => {
      const h = await started();
      const bins = await h.task('Bins', 10, 'weekly', '2026-10-12');
      const { householdId } = h;
      const [dish] = await h.inIt((tx) =>
        tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.name, 'Dishes')),
      );
      if (!dish) throw new Error('No dishes');
      await h.inIt((tx) => tx.update(assignments).set({ memberId: h.alex }));
      await h.inIt((tx) =>
        tx.insert(taskConstraints).values([
          { householdId, taskId: dish.id, memberId: h.alex, constraint: 'bound' },
          { householdId, taskId: bins, memberId: h.alex, constraint: 'bound' },
          { householdId, taskId: bins, memberId: h.robin, constraint: 'allowed' },
        ]),
      );
      const nextWeek = '2026-10-12';
      const whose = async () =>
        (await h.plan(nextWeek))?.rows
          .filter(({ task }) => task === 'Bins')
          .map(({ member, cause }) => ({ member, cause }));
      await draftPlan(h.scheduler, { week: nextWeek });
      expect(await whose()).toEqual([{ member: 'Alex', cause: null }]);
      expect(
        how === 'removed'
          ? await removeMember(recently(h.head), { member: h.alex })
          : await leaveHousehold(h.adult, { shownAs: 'former member' }),
      ).toMatchObject({ ok: true });
      expect(await whose()).toEqual([{ member: 'Robin', cause: null }]);
      // This week's plan is published: what they still had to do in it goes to Robin too.
      const dishes = (await h.plan(thisWeek))?.rows.map(({ member, cause }) => ({ member, cause }));
      expect(new Set(dishes?.map((row) => JSON.stringify(row)))).toEqual(
        new Set([JSON.stringify({ member: 'Robin', cause: null })]),
      );
      expect(await h.inIt((tx) => tx.select().from(taskConstraints))).toMatchObject([
        { memberId: h.robin },
      ]);
      // The task's page offers a constraint to who is there now.
      const task = await taskToEdit(h.head, { taskId: bins });
      expect(task.ok && task.members.map(({ name }) => name)).toEqual(['Robin']);
      // A form loaded before, with only a new name, hears that the task changed (ADR-0019 §5).
      expect(
        await editTask(h.head, {
          ...{ taskId: bins, version: 1, name: 'Bins out', duration: 10, onMiss: 'roll over' },
          ...{ frequency: 'weekly', start: '2026-10-12' },
          constraints: [
            { memberId: h.alex, constraint: 'bound' },
            { memberId: h.robin, constraint: 'allowed' },
          ],
        }),
      ).toMatchObject({ ok: false, error: 'conflict', current: { name: 'Bins', version: 2 } });
    },
  );

  it('needs a recent sign-in, and changes nothing without one (ADR-0010 §6)', async () => {
    const h = await started();
    expect(await removeMember(recently(h.head, false), { member: h.alex })).toEqual({
      ok: false,
      error: 'not-recent',
    });
    expect(await row(h, h.alex)).toMatchObject({ leftAt: null });
    expect(await h.inIt((tx) => tx.select().from(activityLog))).toEqual([]);
  });

  it('is for heads with two factors, never on a head or themselves (ADR-0018 §4, TEST-4)', async () => {
    const h = await started();
    const sam = await profile(h, 'Sam');
    for (const [context, member] of [
      [h.adult, sam],
      [{ ...h.head, member: { ...h.head.member, twoFactor: false } }, sam],
      [h.head, h.robin],
    ] as const) {
      expect(await removeMember(recently(context), { member })).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
    await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
    expect(await removeMember(recently(h.head), { member: h.alex })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    // Not a member of this household, or not one any more.
    const other = await plannedHousehold(db);
    expect(await removeMember(recently(h.head), { member: other.alex })).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(await removeMember(recently(h.head), { member: 'Sam' })).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(await removeMember(recently(h.head), { member: sam })).toEqual({ ok: true });
    expect(await removeMember(recently(h.head), { member: sam })).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('keeps a child’s guardians and consent, and a profile’s link goes', async () => {
    const h = await started();
    const kim = await profile(h, 'Kim', true);
    const robinsAccount = (await row(h, h.robin))?.accountId;
    if (!robinsAccount) throw new Error('No account');
    await h.inIt(async (tx) => {
      await tx
        .insert(profileGuardians)
        .values({ householdId: h.householdId, memberId: kim, accountId: robinsAccount });
      await tx.insert(parentalConsents).values({
        householdId: h.householdId,
        memberId: kim,
        givenBy: robinsAccount,
        givenAt: new Date('2026-10-01T10:00:00Z'),
        text: 'I consent.',
        language: 'en',
      });
    });
    const sam = await profile(h, 'Sam');
    await h.inIt((tx) =>
      tx.insert(invitations).values({
        householdId: h.householdId,
        memberId: sam,
        tokenHash: `hash-${sam}`,
        expiresAt: new Date('2026-10-15T10:00:00Z'),
      }),
    );
    expect(await removeMember(recently(h.head), { member: kim })).toEqual({ ok: true });
    expect(await removeMember(recently(h.head), { member: sam })).toEqual({ ok: true });
    expect(await row(h, kim)).toMatchObject({ leftAt: new Date('2026-10-08T08:00:00Z') });
    expect(await h.inIt((tx) => tx.select().from(profileGuardians))).toHaveLength(1);
    expect(await h.inIt((tx) => tx.select().from(parentalConsents))).toHaveLength(1);
    expect(await h.inIt((tx) => tx.select().from(invitations))).toEqual([]);
  });

  it('deletes a profile with nothing to keep, and isn’t logged before the start', async () => {
    const h = await plannedHousehold(db, { started: null });
    const sam = await profile(h, 'Sam');
    expect(await removeMember(recently(h.head), { member: sam })).toEqual({ ok: true });
    expect(await row(h, sam)).toBeUndefined();
    // A child's guardian too: no log has to name them yet.
    const alex = await row(h, h.alex);
    if (!alex?.accountId) throw new Error('No account');
    const guardian = { householdId: h.householdId, accountId: alex.accountId };
    const memberId = await profile(h, 'Kim');
    await h.inIt((tx) => tx.insert(profileGuardians).values({ ...guardian, memberId }));
    expect(await removeMember(recently(h.head), { member: h.alex })).toEqual({ ok: true });
    expect(await row(h, h.alex)).toBeUndefined();
    expect(await h.inIt((tx) => tx.select().from(activityLog))).toEqual([]);
  });

  it('logs removing a profile with nothing to keep, which the log then names as no one', async () => {
    const h = await started();
    // Added after this week's plan was drafted: nothing to keep.
    const [late] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values({ householdId: h.householdId, name: 'Sam', role: 'adult' })
        .returning({ id: members.id }),
    );
    if (!late) throw new Error('No profile');
    expect(await removeMember(recently(h.head), { member: late.id })).toEqual({ ok: true });
    expect(await row(h, late.id)).toBeUndefined();
    const log = await householdActivity(h.adult);
    expect(log.ok && log.entries.map((e) => [e.action, e.subject])).toEqual([
      ['member.removed', null],
    ]);
  });

  it('e-mails about a child with a managed account, and about nobody else (ADR-0014 §2)', async () => {
    const h = await started();
    const child = await managedTestAccount(db);
    const [kim, lee] = [await profile(h, 'Kim', true), await profile(h, 'Lee', true)];
    await h.inIt((tx) => tx.update(members).set({ accountId: child }).where(eq(members.id, kim)));
    const mails = () =>
      db.select({ kind: accountEmails.kind, to: accountEmails.accountId }).from(accountEmails);
    const old = { ...recently(h.head), recentSignIn: false };
    expect(await removeMember(old, { member: kim })).toMatchObject({ ok: false });
    for (const member of [h.alex, lee]) {
      expect(await removeMember(recently(h.head), { member })).toEqual({ ok: true });
    }
    expect(await mails()).toEqual([]);
    expect(await removeMember(recently(h.head), { member: kim })).toEqual({ ok: true });
    // The worker passes it on to the child's guardians.
    expect(await mails()).toEqual([{ kind: 'child-removed', to: child }]);
    expect(await db.$count(accountPushes, eq(accountPushes.accountId, child))).toBe(0);
  });

  it('tells every guardian of the profile, by e-mail and push, once the account is the child’s own, also who removes them (ADR-0010 §7, §10)', async () => {
    const h = await started();
    const child = await managedTestAccount(db);
    const own = { managed: false, email: `${child}@example.org`, emailVerified: true };
    await db.update(accounts).set(own).where(eq(accounts.id, child));
    const [guardian] = await db
      .insert(accounts)
      .values({ name: 'Sam', email: `${h.householdId}-guardian@example.org`, culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!guardian) throw new Error('No account');
    const robin = (await row(h, h.robin))?.accountId;
    if (!robin) throw new Error('No account');
    const guardians = [guardian.id, robin].sort();
    const kim = await profile(h, 'Kim', true);
    await h.inIt(async (tx) => {
      await tx.update(members).set({ accountId: child }).where(eq(members.id, kim));
      const { householdId } = h;
      await tx
        .insert(profileGuardians)
        .values(guardians.map((accountId) => ({ householdId, memberId: kim, accountId })));
    });
    expect(await removeMember(recently(h.head), { member: kim })).toEqual({ ok: true });
    const mails = await db
      .select({ kind: accountEmails.kind, to: accountEmails.accountId })
      .from(accountEmails)
      .where(inArray(accountEmails.accountId, [child, ...guardians]))
      .orderBy(accountEmails.accountId);
    expect(mails).toEqual(guardians.map((to) => ({ kind: 'child-removed', to })));
    const pushes = await db
      .select({ kind: accountPushes.kind, to: accountPushes.accountId })
      .from(accountPushes)
      .where(inArray(accountPushes.accountId, [child, ...guardians]))
      .orderBy(accountPushes.accountId);
    expect(pushes).toEqual(mails);
  });

  it('keeps the record of a guardian of a child with an account, who has nothing else to keep', async () => {
    const h = await started();
    const [account] = await db
      .insert(accounts)
      .values({ name: 'Sam', email: `${h.householdId}@example.org`, culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!account) throw new Error('No account');
    const child = await managedTestAccount(db, { guardians: [account.id] });
    const kim = await profile(h, 'Kim', true);
    // Added after this week's plan was drafted.
    const [sam] = await h.inIt(async (tx) => {
      await tx.update(members).set({ accountId: child }).where(eq(members.id, kim));
      return tx
        .insert(members)
        .values({
          ...{ householdId: h.householdId, accountId: account.id },
          ...{ name: 'Sam', role: 'adult' as const },
        })
        .returning({ id: members.id });
    });
    if (!sam) throw new Error('No member');
    expect(await removeMember(recently(h.head), { member: sam.id })).toEqual({ ok: true });
    expect(await row(h, sam.id)).toMatchObject({ leftAt: new Date('2026-10-08T08:00:00Z') });
  });
});

describe('memberToRemove (ADR-0005 §4)', () => {
  it('gives the member a head is asked to confirm removing, and whether to confirm first', async () => {
    const h = await started();
    expect(await memberToRemove(recently(h.head), { member: h.alex })).toEqual({
      ok: true,
      household: 'Ash Lane',
      name: 'Alex',
      role: 'adult',
      hasAccount: true,
      confirm: false,
      logged: true,
    });
    expect(await memberToRemove(recently(h.head, false), { member: h.alex })).toMatchObject({
      confirm: true,
    });
    await h.inIt((tx) => tx.update(members).set({ accountId: null }).where(eq(members.id, h.alex)));
    expect(await memberToRemove(recently(h.head), { member: h.alex })).toMatchObject({
      hasAccount: false,
    });
    expect(await memberToRemove(recently(h.adult), { member: h.robin })).toEqual({
      ok: false,
      error: 'not-allowed',
    });
    expect(await memberToRemove(recently(h.head), { member: 'x' })).toEqual({
      ok: false,
      error: 'not-found',
    });
  });
});
