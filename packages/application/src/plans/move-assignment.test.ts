import { activityLog, members, taskConstraints, tasks, type Database } from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { householdActivity } from '../households/activity';
import { followTemplate } from '../testing';
import { draftPlan } from './draft-plan';
import { moveAssignment } from './move-assignment';
import { publishPlan } from './publish-plan';
import { viewPlan } from './view-plan';
import { plannedHousehold, type PlannedHousehold } from './testing';

// Heads moving an occurrence in a draft or after publishing (ADR-0006 §2–§3), on a real database
// (TEST-11).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

// The week of Monday 12 October 2026.
const week = '2026-10-12';

/** A household with a weekly vacuuming on Wednesday, drafted for `week`. */
const drafted = async () => {
  const h = await plannedHousehold(db);
  await h.task('Vacuum', 30, 'weekly', '2026-10-14');
  const result = await draftPlan(h.scheduler, { week });
  if (!result.ok) throw new Error('Not drafted');
  return h;
};

/** The vacuuming's assignment in the plan of `week`, as stored, with its id. */
const vacuuming = async (h: PlannedHousehold) => {
  const ids = await h.inIt((tx) => tx.query.assignments.findMany());
  const plan = await h.plan(week);
  const row = plan?.rows.find((r) => r.task === 'Vacuum');
  const stored = ids.find((a) => a.occurrenceId === row?.occurrence);
  if (!plan || !row || !stored) throw new Error('No vacuuming');
  return { ...row, id: stored.id, plan };
};

/** The other member than whoever has the vacuuming. */
const other = (h: PlannedHousehold, member: string | null) =>
  member === 'Robin' ? h.alex : h.robin;

const entries = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx
      .select({
        action: activityLog.action,
        actor: activityLog.actorId,
        subject: activityLog.subjectId,
        task: activityLog.taskName,
      })
      .from(activityLog)
      .orderBy(activityLog.at),
  );

describe('moveAssignment (ADR-0006 §2–§3)', () => {
  it('moves an occurrence of a draft as a pre-assignment, which drafting again keeps', async () => {
    const h = await drafted();
    const before = await vacuuming(h);
    const to = other(h, before.member);
    expect(
      await moveAssignment(h.head, { assignment: before.id, version: before.version, member: to }),
    ).toEqual({ ok: true });
    const after = await vacuuming(h);
    expect(after).toMatchObject({ reason: 'assigned by head', cost: 30 });
    expect(after.member).not.toBe(before.member);
    // The draft moves on, so a head publishes it as it is now (ADR-0019 §5).
    expect(after.plan.version).toBe(before.plan.version + 1);
    expect(await draftPlan(h.head, { week })).toMatchObject({ ok: true });
    expect(await vacuuming(h)).toMatchObject({ member: after.member, reason: 'assigned by head' });
    // A draft is for heads' eyes only, so nothing is logged (ADR-0006 §2, clarification).
    expect(await entries(h)).toEqual([]);
  });

  it('reassigns an open occurrence after publishing, and logs it (ADR-0018 §5)', async () => {
    const h = await drafted();
    const move = async (member: string) => {
      const { id: assignment, version } = await vacuuming(h);
      expect(await moveAssignment(h.head, { assignment, version, member })).toEqual({ ok: true });
    };
    // Robin has it, whoever it was drafted for.
    if ((await vacuuming(h)).member !== 'Robin') await move(h.robin);
    await publishPlan(h.scheduler, { week });
    h.clock.advance({ hours: 4 * 24 });
    await move(h.alex);
    expect(await vacuuming(h)).toMatchObject({ member: 'Alex', reason: 'assigned by head' });
    h.clock.advance({ minutes: 1 });
    await move(h.robin);
    expect(await vacuuming(h)).toMatchObject({ member: 'Robin', reason: 'assigned by head' });
    // Whom it was given to and taken from, never the head as done to themselves.
    expect(await entries(h)).toEqual([
      { action: 'assignment.given', actor: h.robin, subject: h.alex, task: 'Vacuum' },
      { action: 'assignment.taken', actor: h.robin, subject: h.alex, task: 'Vacuum' },
    ]);
  });

  it('says so when moved to whoever has it, and changes nothing', async () => {
    const h = await drafted();
    const before = await vacuuming(h);
    const to = before.member === 'Robin' ? h.robin : h.alex;
    expect(
      await moveAssignment(h.head, { assignment: before.id, version: before.version, member: to }),
    ).toEqual({ ok: false, error: 'already-theirs' });
    expect(await vacuuming(h)).toEqual(before);
  });

  it('warns a head that a rule of the task is against it, and lets them go ahead (ADR-0001 §7)', async () => {
    const h = await drafted();
    // Robin has it, so the head stays one as Alex becomes a child below.
    const first = await vacuuming(h);
    await moveAssignment(h.head, { assignment: first.id, version: first.version, member: h.robin });
    const before = await vacuuming(h);
    const to = h.alex;
    const [task] = await h.inIt((tx) => tx.select({ id: tasks.id }).from(tasks));
    if (!task) throw new Error('No task');
    await h.inIt((tx) =>
      tx.insert(taskConstraints).values({
        householdId: h.householdId,
        taskId: task.id,
        memberId: to,
        constraint: 'excluded',
      }),
    );
    const input = { assignment: before.id, version: before.version, member: to };
    expect(await moveAssignment(h.head, input)).toEqual({
      ok: false,
      error: 'against-rule',
      rule: 'excluded',
    });
    expect(await vacuuming(h)).toEqual(before);
    // Someone who can't move it learns nothing of the rule.
    expect(await moveAssignment(h.adult, input)).toEqual({ ok: false, error: 'not-allowed' });
    // Below the minimum age instead, also after publishing.
    await h.inIt(async (tx) => {
      await tx.delete(taskConstraints);
      await tx.update(tasks).set({ minimumAge: 12 });
      await tx
        .update(members)
        .set({ role: 'child', birthDate: '2016-01-01' })
        .where(eq(members.id, to));
    });
    await publishPlan(h.scheduler, { week });
    const published = { ...input, version: (await vacuuming(h)).version };
    expect(await moveAssignment(h.head, published)).toEqual({
      ok: false,
      error: 'against-rule',
      rule: 'too-young',
    });
    expect(await moveAssignment(h.head, { ...published, despiteRule: true })).toEqual({ ok: true });
    expect(await vacuuming(h)).toMatchObject({ member: 'Alex', reason: 'assigned by head' });
  });

  describe('to nobody, in a draft (ADR-0006 §2, clarification)', () => {
    const nobody = async (h: PlannedHousehold, context = h.head) => {
      const { id: assignment, version } = await vacuuming(h);
      return moveAssignment(context, { assignment, version, member: null });
    };
    const left = { member: null, cost: null, reason: null, cause: 'unassigned by head' };

    it('takes it away from everyone, which drafting again keeps until a head gives it to someone', async () => {
      const h = await drafted();
      const before = await vacuuming(h);
      expect(await nobody(h)).toEqual({ ok: true });
      const after = await vacuuming(h);
      expect(after).toMatchObject(left);
      expect(after.plan.version).toBe(before.plan.version + 1);
      // Again changes nothing (CODE-19).
      expect(await nobody(h)).toEqual({ ok: true });
      expect((await vacuuming(h)).version).toBe(after.version);
      for (let i = 0; i < 2; i++) {
        expect(await draftPlan(h.head, { week })).toMatchObject({ ok: true });
        expect(await vacuuming(h)).toMatchObject(left);
      }
      const { id: assignment, version } = await vacuuming(h);
      expect(await moveAssignment(h.head, { assignment, version, member: h.alex })).toEqual({
        ok: true,
      });
      await draftPlan(h.head, { week });
      expect(await vacuuming(h)).toMatchObject({ member: 'Alex', reason: 'assigned by head' });
      expect(await entries(h)).toEqual([]);
    });

    it('gives out what it is linked to as if it weren’t there', async () => {
      const h = await plannedHousehold(db);
      const vacuum = await h.task('Vacuum', 30, 'weekly', '2026-10-14');
      const mop = await h.task('Mop', 20, 'weekly', '2026-10-15');
      await h.inIt((tx) => tx.update(tasks).set({ linkedTo: mop }).where(eq(tasks.id, vacuum)));
      await draftPlan(h.scheduler, { week });
      const mopping = async () => (await h.plan(week))?.rows.find(({ task }) => task === 'Mop');
      expect((await mopping())?.member).toBe((await vacuuming(h)).member);
      expect(await nobody(h)).toEqual({ ok: true });
      await draftPlan(h.head, { week });
      expect(await vacuuming(h)).toMatchObject(left);
      expect(await mopping()).toMatchObject({ reason: 'lowest relative load' });
    });

    it('publishes it like any that nobody has: it rolls over, and charges nobody', async () => {
      const h = await plannedHousehold(db);
      await h.task('Vacuum', 30, 'biweekly', '2026-10-14');
      await draftPlan(h.scheduler, { week });
      await nobody(h);
      await publishPlan(h.scheduler, { week });
      expect(await vacuuming(h)).toMatchObject(left);
      // Once published, a head gives it to someone, and doesn't take it away again (§3).
      const seen = await viewPlan(h.head);
      expect(seen).toMatchObject({
        nextWeek: { unassigned: [{ cause: 'unassigned by head', movable: true }] },
      });
      h.clock.advance({ hours: 9 * 24 });
      expect(await draftPlan(h.scheduler, { week: '2026-10-19' })).toMatchObject({ ok: true });
      const next = await h.plan('2026-10-19');
      // The next week's draft gives it to someone.
      expect(next?.rows).toMatchObject([{ task: 'Vacuum', date: '2026-10-14', cause: null }]);
      expect(await h.inIt((tx) => tx.query.ledgerEntries.findMany())).toEqual([]);
    });

    it('refuses it after publishing, to who isn’t a head, and for another household', async () => {
      const h = await drafted();
      const before = await vacuuming(h);
      expect(await nobody(h, h.adult)).toEqual({ ok: false, error: 'not-allowed' });
      const oneFactor = { ...h.head, member: { ...h.head.member, twoFactor: false } };
      expect(await nobody(h, oneFactor)).toEqual({ ok: false, error: 'not-allowed' });
      const elsewhere = await drafted();
      expect(await nobody(h, elsewhere.head)).toEqual({ ok: false, error: 'not-found' });
      expect(await vacuuming(h)).toEqual(before);
      await publishPlan(h.scheduler, { week });
      expect(await nobody(h)).toEqual({ ok: false, error: 'not-movable' });
      expect((await vacuuming(h)).member).toBe(before.member);
    });
  });

  it('refuses a version moved on since (ADR-0019 §5)', async () => {
    const h = await drafted();
    const before = await vacuuming(h);
    const to = other(h, before.member);
    await moveAssignment(h.head, { assignment: before.id, version: before.version, member: to });
    expect(
      await moveAssignment(h.head, {
        assignment: before.id,
        version: before.version,
        member: other(h, (await vacuuming(h)).member),
      }),
    ).toEqual({ ok: false, error: 'conflict' });
  });

  it('leaves an occurrence that is done, or whose week is over', async () => {
    const h = await drafted();
    await publishPlan(h.scheduler, { week });
    h.clock.advance({ hours: 6 * 24 });
    const before = await vacuuming(h);
    const doer = before.member === 'Robin' ? h.head : h.adult;
    await completeOccurrence(doer, { occurrence: before.occurrence });
    const done = await vacuuming(h);
    expect(
      await moveAssignment(h.head, {
        assignment: done.id,
        version: done.version,
        member: other(h, done.member),
      }),
    ).toEqual({ ok: false, error: 'not-movable' });

    const late = await drafted();
    await publishPlan(late.scheduler, { week });
    late.clock.advance({ hours: 12 * 24 });
    const open = await vacuuming(late);
    expect(
      await moveAssignment(late.head, {
        assignment: open.id,
        version: open.version,
        member: other(late, open.member),
      }),
    ).toEqual({ ok: false, error: 'not-movable' });
  });

  it('is for heads with two factors only (TEST-4)', async () => {
    const h = await drafted();
    const before = await vacuuming(h);
    const input = { assignment: before.id, version: before.version, member: h.alex };
    for (const member of [h.adult.member, { ...h.head.member, twoFactor: false }]) {
      expect(await moveAssignment({ ...h.head, member }, input)).toEqual({
        ok: false,
        error: 'not-allowed',
      });
    }
    expect(await vacuuming(h)).toEqual(before);
  });

  it('finds no assignment or member of another household (TEST-4)', async () => {
    const h = await drafted();
    const elsewhere = await drafted();
    const theirs = await vacuuming(elsewhere);
    const ours = await vacuuming(h);
    expect(
      await moveAssignment(h.head, { assignment: theirs.id, version: 1, member: h.alex }),
    ).toEqual({ ok: false, error: 'not-found' });
    expect(
      await moveAssignment(h.head, {
        assignment: ours.id,
        version: ours.version,
        member: elsewhere.alex,
      }),
    ).toEqual({ ok: false, error: 'not-found' });
    expect(
      await moveAssignment(h.head, { assignment: 'nope', version: 1, member: h.alex }),
    ).toEqual({ ok: false, error: 'invalid' });
  });

  it('moves nothing to a former member (ADR-0005 §4)', async () => {
    const h = await drafted();
    const before = await vacuuming(h);
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ leftAt: new Date(), accountId: null, sharePercent: null })
        .where(eq(members.id, h.alex)),
    );
    expect(
      await moveAssignment(h.head, {
        assignment: before.id,
        version: before.version,
        member: h.alex,
      }),
    ).toEqual({ ok: false, error: 'not-found' });
  });

  it('names a template’s copy by its template in the plan and the log (ADR-0016 §6)', async () => {
    const h = await plannedHousehold(db);
    const vacuum = await h.task('Vacuum', 30, 'weekly', '2026-10-14');
    await followTemplate(h.head, vacuum, 'vacuum');
    await draftPlan(h.scheduler, { week });
    await publishPlan(h.scheduler, { week });
    h.clock.advance({ hours: 4 * 24 });
    const plan = await h.plan(week);
    const row = plan?.rows.find((r) => r.task === 'vacuum');
    const ids = await h.inIt((tx) => tx.query.assignments.findMany());
    const stored = ids.find((a) => a.occurrenceId === row?.occurrence);
    if (!row || !stored) throw new Error('No vacuuming');
    const moved = { assignment: stored.id, version: row.version, member: other(h, row.member) };
    expect(await moveAssignment(h.head, moved)).toEqual({ ok: true });
    const logged = await h.inIt((tx) =>
      tx
        .select({ name: activityLog.taskName, template: activityLog.taskTemplate })
        .from(activityLog),
    );
    expect(logged).toEqual([{ name: null, template: 'vacuum' }]);
    expect(await householdActivity(h.head)).toMatchObject({
      ok: true,
      entries: [{ task: { template: 'vacuum' } }],
    });
    const shown = await viewPlan(h.head);
    if (!shown.ok) throw new Error('Not shown');
    const items = [shown.thisWeek, shown.nextWeek].flatMap(
      (week) => week?.members.flatMap((m) => m.assignments) ?? [],
    );
    expect(items.map((item) => item.task)).toEqual([{ template: 'vacuum' }]);
  });
});
