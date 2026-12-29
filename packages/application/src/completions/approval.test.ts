import {
  accounts,
  activityLog,
  completionCredits,
  ledgerEntries,
  members,
  notifications,
  passkeys,
  tasks,
  type Database,
} from '@householdr/db';
import { announcements, testDatabase } from '@householdr/db/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { householdExport } from '../accounts/export-household';
import { makeGrownAdultsIn } from '../households/coming-of-age';
import type { HouseholdContext } from '../households/context';
import { correctProfile } from '../households/correct-profile';
import { membership } from '../households/membership';
import { removeMember } from '../households/remove-member';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { closedQuestions } from '../notifications/about';
import { householdNotifications } from '../notifications/household-notifications';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold } from '../plans/testing';
import { viewPlan } from '../plans/view-plan';
import { lockWaits, settableFlags } from '../testing';
import { approveCompletion, setApproval } from './approval';
import { completeAhead } from './complete-ahead';
import { completeOccurrence } from './complete-occurrence';
import { undoCompletion } from './undo-completion';
import { viewApprovals } from './view-approvals';

// A head approves what a child did before it counts (ADR-0006 §4, ADR-0002 §1), on a real database
// with a clock the tests set (TEST-11). Every burden is 1.0, so a task costs its minutes. Invented
// data (TEST-8).

let db: Database;
let url: string;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, url, close } = await testDatabase());
});
afterAll(() => close());

const week1 = '2026-10-12';
const week2 = '2026-10-19';
const week3 = '2026-10-26';
// In Brussels, each week begins at 22:00 UTC on the Sunday before, and week 4 at 23:00.
const begins2 = '2026-10-18T22:30:00Z';
const begins3 = '2026-10-25T23:30:00Z';
const ok = { ok: true };

/**
 * Ash Lane with Robin, its head, Alex, an adult, and Kim and Lou, children of 10, Kim with an
 * account; ten tasks of 20 minutes in week 1, whose plan is published. The clock reads Wednesday 14
 * October, 10:00 in Brussels. Approval is on for Kim unless said otherwise.
 */
const household = async ({ on = true } = {}) => {
  const h = await plannedHousehold(db);
  const { householdId } = h;
  const [account] = await db
    .insert(accounts)
    .values({ name: 'kim', email: `kim-${crypto.randomUUID()}@example.org`, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!account) throw new Error('No account');
  const joined = { householdId, role: 'child' as const, birthDate: '2016-03-01' };
  const joinedAt = new Date('2026-10-01T00:00:00Z');
  const [kim, lou] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values([
        { ...joined, name: 'Kim', joinedAt, accountId: account.id },
        { ...joined, name: 'Lou', joinedAt },
      ])
      .returning({ id: members.id }),
  );
  const member = await membership({ db, clock: h.clock }, account.id, householdId);
  if (!kim || !lou || !member) throw new Error('No Kim or Lou');
  await h.task('Dishes', 20, 'daily', '2026-10-08');
  await h.task('Bins', 20, 'weekly', '2026-10-14');
  const plan = async (week: string) => {
    await draftPlan(h.scheduler, { week });
    await publishPlan(h.scheduler, { week });
  };
  await plan(week1);
  h.clock.advance({ hours: 6 * 24 });
  if (on) expect(await setApproval(h.head, { member: kim.id, on: true })).toEqual(ok);
  const child: HouseholdContext = { ...h.adult, member };
  return { ...h, account: account.id, kim: kim.id, lou: lou.id, child, publish: plan };
};
type Household = Awaited<ReturnType<typeof household>>;

/** Completes an open occurrence of week `week` as `context`, for `doers` if given. */
const done = async (
  h: Household,
  context: HouseholdContext,
  { doers, week = week1 }: { doers?: string[]; week?: string } = {},
) => {
  const occurrence = (await h.plan(week))?.rows.find((row) => row.status === 'open')?.occurrence;
  const result = await completeOccurrence(context, { occurrence, doers });
  if (!result.ok) throw new Error(`Not completed: ${result.error}`);
  return result.completionId;
};

/** Whether what `completion` credits each member waits, or counts late. */
const credits = async (h: Household, completion: string) => {
  const rows = await h.inIt((tx) =>
    tx
      .select({ name: members.name, approval: completionCredits.approval })
      .from(completionCredits)
      .innerJoin(members, eq(members.id, completionCredits.memberId))
      .where(eq(completionCredits.completionId, completion)),
  );
  return Object.fromEntries(rows.map(({ name, approval }) => [name, approval]));
};

/** Moves the clock to `iso`. */
const at = (h: Household, iso: string) => {
  h.clock.advance(Temporal.Instant.from(iso).since(h.clock.now()));
};

/** Settles `week`, and says what it changed Kim's balance by. */
const settled = async (h: Household, week: string) => {
  expect(await settlePlanWeek(h.scheduler, { week })).toEqual({ ok: true, settled: true });
  const [entry] = await h.inIt((tx) =>
    tx
      .select({ change: ledgerEntries.change })
      .from(ledgerEntries)
      .where(and(eq(ledgerEntries.week, week), eq(ledgerEntries.memberId, h.kim))),
  );
  return entry?.change;
};

const logged = (h: Household) =>
  h.inIt((tx) =>
    tx
      .select({ actor: activityLog.actorId, subject: activityLog.subjectId })
      .from(activityLog)
      .where(eq(activityLog.action, 'approval.changed')),
  );

describe('setApproval (ADR-0006 §4)', () => {
  it('is off by default, and a head turns it on and off, which is logged once each', async () => {
    const h = await household({ on: false });
    expect(await credits(h, await done(h, h.child))).toEqual({ Kim: null });
    for (const on of [true, true, false, false]) {
      expect(await setApproval(h.head, { member: h.kim, on })).toEqual(ok);
    }
    expect(await logged(h)).toEqual([
      { actor: h.robin, subject: h.kim },
      { actor: h.robin, subject: h.kim },
    ]);
  });

  it('is for a head with two factors only, and for a child only', async () => {
    const h = await household({ on: false });
    const oneFactor = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    const refused = { ok: false, error: 'not-allowed' };
    for (const context of [h.adult, h.child, oneFactor]) {
      expect(await setApproval(context, { member: h.kim, on: true })).toEqual(refused);
    }
    expect(await setApproval(h.head, { member: h.alex, on: true })).toEqual(refused);
    expect(await setApproval(h.head, { member: h.kim, on: 'yes' })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(await logged(h)).toEqual([]);
  });

  it('finds no member of another household, no former one, and none before the start', async () => {
    const [h, other] = [await household(), await household({ on: false })];
    const missing = { ok: false, error: 'not-found' };
    expect(await setApproval(h.head, { member: other.kim, on: true })).toEqual(missing);
    expect(await setApproval(h.head, { member: 'x', on: true })).toEqual(missing);
    await removeMember({ ...h.head, recentSignIn: true }, { member: h.kim });
    expect(await setApproval(h.head, { member: h.kim, on: true })).toEqual(missing);
    const early = await plannedHousehold(db, { started: null });
    expect(await setApproval(early.head, { member: early.alex, on: true })).toEqual(missing);
  });

  it('approves all that waits when turned off, however long ago it was done', async () => {
    const h = await household();
    const old = await done(h, h.child);
    await h.publish(week2);
    await h.publish(week3);
    at(h, begins2);
    const last = await done(h, h.child, { week: week2 });
    at(h, begins3);
    const now = await done(h, h.child, { week: week3 });
    await setApproval(h.head, { member: h.kim, on: false });
    expect(await credits(h, old)).toEqual({ Kim: null });
    expect(await credits(h, last)).toEqual({ Kim: null });
    expect(await credits(h, now)).toEqual({ Kim: null });
  });
});

describe('a completion of a child whose completions are approved', () => {
  it('waits, whoever logs it, unless a head who can approve it does', async () => {
    const h = await household();
    const oneFactor = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    expect(await credits(h, await done(h, h.child))).toEqual({ Kim: 'pending' });
    const doers = [h.kim, h.alex, h.lou];
    // Each on their own: an adult counts at once, and so does a child without approval.
    expect(await credits(h, await done(h, h.adult, { doers }))).toEqual({
      ...{ Kim: 'pending', Alex: null, Lou: null },
    });
    expect(await credits(h, await done(h, oneFactor, { doers: [h.kim] }))).toEqual({
      Kim: 'pending',
    });
    expect(await credits(h, await done(h, h.head, { doers: [h.kim] }))).toEqual({ Kim: null });
  });

  it('is in the child’s export as waiting, with the setting (ADR-0012 §2)', async () => {
    const h = await household();
    await done(h, h.child);
    const options = { account: h.account, twoFactor: false, templateName: String };
    const file = await h.inIt((tx) => householdExport(tx, options, h.clock.now()));
    expect(file?.memberships).toMatchObject([
      { completionsNeedApproval: true, completions: [{ points: 20, waitsForApproval: true }] },
    ]);
  });

  it('is undone as any other, and waits again when done again', async () => {
    const h = await household();
    const completion = await done(h, h.child);
    expect(await approveCompletion(h.head, { completion })).toEqual(ok);
    expect(await undoCompletion(h.child, { completion })).toEqual(ok);
    expect(await credits(h, completion)).toEqual({});
    expect(await credits(h, await done(h, h.child))).toEqual({ Kim: 'pending' });
  });
});

/**
 * What Kim's balance gains by 20 points counted in a week: those, less Kim's own part of them. Robin
 * and Alex have a full share, and Kim and Lou, ten years old, each 0.1 + 6 × 0.9 / 14.
 */
const gained = 20 * (1 - (0.1 + (6 * 0.9) / 14) / (2 + 2 * (0.1 + (6 * 0.9) / 14)));

describe('approveCompletion (ADR-0006 §4)', () => {
  it('counts it in its own week when approved before that is settled', async () => {
    const [approved, waiting] = [await household(), await household()];
    for (const h of [approved, waiting]) {
      const completion = await done(h, h.child);
      at(h, begins2);
      if (h === approved) {
        for (let time = 0; time < 2; time++) {
          expect(await approveCompletion(h.head, { completion })).toEqual(ok);
        }
      }
    }
    const [counted, not] = [await settled(approved, week1), await settled(waiting, week1)];
    expect((counted ?? 0) - (not ?? 0)).toBeCloseTo(gained, 9);
  });

  it('counts it once in the next settlement after that, at the points it was done for', async () => {
    const [approved, waiting] = [await household(), await household()];
    for (const h of [approved, waiting]) {
      const completion = await done(h, h.child);
      await h.publish(week2);
      at(h, begins2);
      await settled(h, week1);
      // Longer since: it makes no difference to what was done.
      await h.inIt((tx) => tx.update(tasks).set({ duration: 90 }));
      if (h === approved) {
        expect(await approveCompletion(h.head, { completion })).toEqual(ok);
        expect(await credits(h, completion)).toEqual({ Kim: 'late' });
      }
      await h.publish(week3);
      at(h, begins3);
    }
    const [counted, not] = [await settled(approved, week2), await settled(waiting, week2)];
    expect((counted ?? 0) - (not ?? 0)).toBeCloseTo(gained, 9);
    // Again changes nothing, and the week after doesn't count it.
    expect(await settled(approved, week2)).toBe(counted);
    for (const h of [approved, waiting]) at(h, '2026-11-02T00:30:00Z');
    expect(await settled(approved, week3)).toBeCloseTo((await settled(waiting, week3)) ?? NaN, 9);
  });

  it('counts what was done ahead of its week in the same way (ADR-0002 §4)', async () => {
    const [approved, waiting] = [await household(), await household()];
    for (const h of [approved, waiting]) {
      await h.doEverything(week1);
      await h.publish(week2);
      const [bins] = await h.inIt((tx) =>
        tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.name, 'Bins')),
      );
      const result = await completeAhead(h.child, { task: bins?.id, date: '2026-10-21' });
      if (!result.ok) throw new Error(`Not done: ${result.error}`);
      expect(await credits(h, result.completionId)).toEqual({ Kim: 'pending' });
      at(h, begins2);
      await settled(h, week1);
      if (h === approved) {
        const { completionId: completion } = result;
        expect(await approveCompletion(h.head, { completion })).toEqual(ok);
      }
      await h.publish(week3);
      at(h, begins3);
    }
    const [counted, not] = [await settled(approved, week2), await settled(waiting, week2)];
    expect((counted ?? 0) - (not ?? 0)).toBeCloseTo(gained, 9);
  });

  it('approves each child it credits', async () => {
    const h = await household();
    await setApproval(h.head, { member: h.lou, on: true });
    const completion = await done(h, h.adult, { doers: [h.kim, h.lou] });
    expect(await credits(h, completion)).toEqual({ Kim: 'pending', Lou: 'pending' });
    expect(await approveCompletion(h.head, { completion })).toEqual(ok);
    expect(await credits(h, completion)).toEqual({ Kim: null, Lou: null });
  });

  it('is for a head with two factors, and only for what a child of the household did', async () => {
    const [h, other] = [await household(), await household()];
    const completion = await done(h, h.child);
    const oneFactor = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    const refused = { ok: false, error: 'not-allowed' };
    for (const context of [h.adult, h.child, oneFactor]) {
      expect(await approveCompletion(context, { completion })).toEqual(refused);
    }
    const adults = await done(h, h.adult);
    expect(await approveCompletion(h.head, { completion: adults })).toEqual(refused);
    const missing = { ok: false, error: 'not-found' };
    expect(await approveCompletion(other.head, { completion })).toEqual(missing);
    expect(await approveCompletion(h.head, { completion: 'x' })).toEqual({
      ok: false,
      error: 'invalid',
    });
    expect(await credits(h, completion)).toEqual({ Kim: 'pending' });
  });

  it('approves what was done long ago, which counts in the next settlement', async () => {
    const [approved, waiting] = [await household(), await household()];
    for (const h of [approved, waiting]) {
      const completion = await done(h, h.child);
      await h.publish(week2);
      await h.publish(week3);
      at(h, begins2);
      await settled(h, week1);
      at(h, begins3);
      await settled(h, week2);
      if (h === approved) expect(await approveCompletion(h.head, { completion })).toEqual(ok);
      expect(await credits(h, completion)).toEqual({ Kim: h === approved ? 'late' : 'pending' });
      at(h, '2026-11-02T00:30:00Z');
    }
    const [counted, not] = [await settled(approved, week3), await settled(waiting, week3)];
    expect((counted ?? 0) - (not ?? 0)).toBeCloseTo(gained, 9);
  });
});

describe('when approval ends otherwise (ADR-0006 §4, clarification)', () => {
  it('approves what waits when the child becomes an adult', async () => {
    const h = await household();
    await setApproval(h.head, { member: h.lou, on: true });
    const completion = await done(h, h.adult, { doers: [h.lou] });
    const [lou] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, h.lou)));
    const consentText = { text: 'I agree.', language: 'en' as const };
    expect(
      await correctProfile(
        { ...h.head, consentText },
        {
          ...{ member: h.lou, name: 'Lou', role: 'adult', birthDate: '2006-03-01' },
          ...{ consent: undefined, version: lou?.version },
        },
      ),
    ).toEqual(ok);
    expect(await credits(h, completion)).toEqual({ Lou: null });
    expect(await credits(h, await done(h, h.adult, { doers: [h.lou] }))).toEqual({ Lou: null });
  });

  it('credits a child who turns 18 for what waits, and tells nobody of that (ADR-0010 §7)', async () => {
    /** What each week changes Kim's balance by, who turns 18 in the second, after a task in each. */
    const turning18 = async (on: boolean) => {
      const h = await household({ on });
      const first = await done(h, h.child);
      await h.publish(week2);
      at(h, begins2);
      const inFirst = (await settled(h, week1)) ?? NaN;
      const second = await done(h, h.child, { week: week2 });
      await h.inIt((tx) =>
        tx.update(members).set({ birthDate: '2008-10-19' }).where(eq(members.id, h.kim)),
      );
      const waiting = on ? { Kim: 'pending' } : { Kim: null };
      expect([await credits(h, first), await credits(h, second)]).toEqual([waiting, waiting]);
      const log = () => h.inIt((tx) => tx.select().from(activityLog).orderBy(activityLog.id));
      const written = await log();
      const told = () =>
        h.inIt((tx) =>
          tx.select({ id: notifications.id, kind: notifications.kind }).from(notifications),
        );
      const before18 = (await told()).map(({ id }) => id);
      const listening = await announcements(url);
      try {
        const work = () => makeGrownAdultsIn({ db, clock: h.clock }, h.householdId);
        expect(await listening.during(work)).toEqual([]);
      } finally {
        await listening.close();
      }
      const [kim] = await h.inIt((tx) => tx.select().from(members).where(eq(members.id, h.kim)));
      expect(kim).toMatchObject({ role: 'adult', needsApproval: false });
      expect(await credits(h, first)).toEqual({ Kim: on ? 'late' : null });
      expect(await credits(h, second)).toEqual({ Kim: null });
      expect(await log()).toEqual(written);
      const news = (await told()).filter(({ id }) => !before18.includes(id));
      // That they turned 18, and nothing of what was approved.
      expect(news.map(({ kind }) => kind)).toEqual(['member.came-of-age']);
      at(h, begins3);
      return { inFirst, inSecond: (await settled(h, week2)) ?? NaN };
    };
    const [waited, approved] = [await turning18(true), await turning18(false)];
    // Both tasks count in the second week, instead of one in each.
    expect(approved.inFirst).toBeCloseTo(gained, 9);
    expect(waited.inFirst).toBe(0);
    expect(waited.inSecond).toBeCloseTo(2 * approved.inSecond, 9);
  });

  it('makes everyone owe their part of what is approved late, in the week it counts in (ADR-0040 §2)', async () => {
    const h = await household();
    const completion = await done(h, h.child);
    await h.publish(week2);
    at(h, begins2);
    await settlePlanWeek(h.scheduler, { week: week1 });
    expect(await approveCompletion(h.head, { completion })).toEqual(ok);
    at(h, begins3);
    await settlePlanWeek(h.scheduler, { week: week2 });
    const changed = async (week: string) =>
      h.inIt((tx) =>
        tx
          .select({ member: ledgerEntries.memberId, change: ledgerEntries.change })
          .from(ledgerEntries)
          .where(eq(ledgerEntries.week, week)),
      );
    // Nothing counted in week 1; in week 2 only this, 20 points.
    expect((await changed(week1)).map(({ change }) => change)).toEqual([0, 0, 0, 0]);
    const second = await changed(week2);
    expect(second.reduce((sum, { change }) => sum + change, 0)).toBeCloseTo(0, 9);
    const kim = second.find(({ member }) => member === h.kim)?.change ?? NaN;
    expect(kim).toBeGreaterThan(0);
    expect(kim).toBeLessThan(20);
    expect(second.filter(({ change }) => change < 0)).toHaveLength(3);
  });

  it('keeps what is approved late for the next week when nobody has a portion of this one (ADR-0040 §2)', async () => {
    const h = await household();
    const completion = await done(h, h.child);
    await h.publish(week2);
    at(h, begins2);
    await settled(h, week1);
    expect(await approveCompletion(h.head, { completion })).toEqual(ok);
    for (const id of [h.robin, h.alex, h.kim, h.lou]) await h.absent(id, week2, '2026-10-25');
    at(h, begins3);
    expect(await settled(h, week2)).toBe(0);
    expect(await credits(h, completion)).toEqual({ Kim: 'late' });
  });

  it('counts what a removed child did last week, also when they owe nothing any more', async () => {
    const h = await household();
    const completion = await done(h, h.child);
    await h.publish(week2);
    at(h, begins2);
    await settled(h, week1);
    expect(await removeMember({ ...h.head, recentSignIn: true }, { member: h.kim })).toEqual(ok);
    const late = await h.inIt((tx) =>
      tx
        .select({ approval: completionCredits.approval })
        .from(completionCredits)
        .where(eq(completionCredits.completionId, completion)),
    );
    expect(late).toEqual([{ approval: 'late' }]);
    // Before week 2 as far as its settlement knows, so without a portion of it.
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ leftAt: new Date('2026-10-18T10:00:00Z') })
        .where(eq(members.id, h.kim)),
    );
    at(h, begins3);
    expect(await settled(h, week2)).toBeCloseTo(20, 9);
  });
});

describe('approving at the same moment as something else (TEST-10)', () => {
  it('waits for a settlement, and then counts in the next', async () => {
    const h = await household();
    const completion = await done(h, h.child);
    at(h, begins2);
    const [, approved] = await Promise.all([
      settlePlanWeek(h.scheduler, { week: week1 }),
      approveCompletion(h.head, { completion }),
    ]);
    expect(approved).toEqual(ok);
    // Counted there, or still to count: never both, never neither.
    const change = (await settled(h, week1)) ?? 0;
    const { Kim } = await credits(h, completion);
    expect(change).toBeCloseTo(Kim === 'late' ? 0 : gained, 9);
  });
});

describe('a head logging what a child did already (ADR-0006 §4, clarification)', () => {
  const again = async (h: Household, context: HouseholdContext, doers: string[]) => {
    const occurrence = (await h.plan(week1))?.rows.find((row) => row.status === 'done')?.occurrence;
    return completeOccurrence(context, { occurrence, doers });
  };

  it('approves it, for the same members', async () => {
    const h = await household();
    const completionId = await done(h, h.child);
    const taken = { ok: false, error: 'already-done', doers: [{ id: h.kim, name: 'Kim' }] };
    expect(await again(h, h.head, [h.robin])).toEqual(taken);
    expect(await again(h, h.head, [h.kim, h.robin])).toEqual(taken);
    expect(await again(h, h.adult, [h.kim])).toEqual(taken);
    expect(await credits(h, completionId)).toEqual({ Kim: 'pending' });
    expect(await again(h, h.head, [h.kim])).toEqual({ ok: true, completionId });
    expect(await credits(h, completionId)).toEqual({ Kim: null });
    // Nothing waits any more, so it is simply done.
    expect(await again(h, h.head, [h.kim])).toEqual(taken);
  });
});

describe('viewApprovals (ADR-0006 §4)', () => {
  it('gives a head the children, and everything that waits, oldest first', async () => {
    const h = await household();
    const old = await done(h, h.adult, { doers: [h.kim, h.alex] });
    await done(h, h.head, { doers: [h.kim] });
    await h.publish(week2);
    at(h, begins2);
    const recent = await done(h, h.child, { week: week2 });
    const seen = await viewApprovals(h.head);
    expect(seen).toMatchObject({
      ok: true,
      children: [
        { id: h.kim, name: 'Kim', needsApproval: true },
        { id: h.lou, name: 'Lou', needsApproval: false },
      ],
      waiting: [
        {
          ...{ id: old, when: 'some-days-ago', mayUndo: false },
          doers: [
            { id: h.alex, name: 'Alex' },
            { id: h.kim, name: 'Kim' },
          ],
        },
        { id: recent, when: 'today', mayUndo: true, doers: [{ id: h.kim, name: 'Kim' }] },
      ],
    });
    // Neither what it costs the child nor the time (ADR-0003 §5, ADR-0018 §3).
    if (!seen.ok) throw new Error(seen.error);
    expect(Object.keys(seen.waiting[0] ?? {}).sort()).toEqual(
      ['id', 'task', 'day', 'when', 'doers', 'mayUndo'].sort(),
    );
    await approveCompletion(h.head, { completion: old });
    await undoCompletion(h.head, { completion: recent });
    expect(await viewApprovals(h.head)).toMatchObject({ waiting: [] });
  });

  it('is for a head with two factors, in their own household, once it started', async () => {
    const [h, other] = [await household(), await household()];
    await done(h, h.child);
    const oneFactor = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    for (const context of [h.adult, h.child, oneFactor]) {
      expect(await viewApprovals(context)).toEqual({ ok: false, error: 'not-allowed' });
    }
    expect(await viewApprovals(other.head)).toMatchObject({ ok: true, waiting: [] });
    const early = await plannedHousehold(db, { started: null });
    expect(await viewApprovals(early.head)).toEqual({ ok: false, error: 'not-found' });
  });
});

describe('what the plan shows of it (ADR-0018 §4)', () => {
  it('says that it waits to the child and heads who can approve it, and to nobody else', async () => {
    const h = await household();
    const completion = await done(h, h.adult, { doers: [h.kim, h.alex] });
    const waits = async (context: HouseholdContext) => {
      const plan = await viewPlan(context);
      if (!plan.ok) throw new Error(plan.error);
      const items = plan.thisWeek?.members.flatMap((member) => member.assignments) ?? [];
      return items.flatMap((item) => item.completion ?? []).map((done) => done.waits);
    };
    const oneFactor = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    expect(await waits(h.child)).toEqual([true]);
    expect(await waits(h.head)).toEqual([true]);
    // Alex did it too, but it is Kim's that waits.
    expect(await waits(h.adult)).toEqual([false]);
    expect(await waits(oneFactor)).toEqual([false]);
    await approveCompletion(h.head, { completion });
    expect(await waits(h.child)).toEqual([false]);
  });
});

describe('the notification that something waits (ADR-0014 §2, clarification)', () => {
  const told = (h: Household) =>
    h.inIt((tx) =>
      tx
        .select({
          id: notifications.id,
          to: members.name,
          at: notifications.at,
          push: notifications.pushAfter,
          email: notifications.emailAfter,
          sameDay: notifications.sameDayAfter,
        })
        .from(notifications)
        .innerJoin(members, eq(members.id, notifications.memberId))
        .where(eq(notifications.kind, 'completion.waiting'))
        .orderBy(asc(notifications.at), asc(members.name)),
    );

  it('gathers an hour of them, and is pushed when it is over', async () => {
    const h = await household();
    const first = h.clock.now();
    await done(h, h.child);
    h.clock.advance({ minutes: 59 });
    await done(h, h.child);
    const due = new Date(first.add({ hours: 1 }).epochMilliseconds);
    expect(await told(h)).toMatchObject([
      {
        ...{ to: 'Robin', at: new Date(first.epochMilliseconds) },
        ...{ push: due, email: due, sameDay: null },
      },
    ]);
    h.clock.advance({ minutes: 1 });
    await done(h, h.child);
    expect(await told(h)).toHaveLength(2);
  });

  it('is one for two at the same moment (TEST-10)', async () => {
    const h = await household();
    const [one, two] = (await h.plan(week1))?.rows ?? [];
    let both!: Promise<unknown[]>;
    // Nobody can be told until both are under way: one waits to tell, the other for that one.
    await h.inIt(async (tx) => {
      await tx.execute(sql`lock table ${notifications} in share mode`);
      both = Promise.all(
        [one, two].map((row) => completeOccurrence(h.child, { occurrence: row?.occurrence })),
      );
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(2);
    });
    expect(await both).toMatchObject([ok, ok]);
    expect(await told(h)).toHaveLength(1);
  });

  it('goes to each head who can approve it, never to whoever logged it', async () => {
    const h = await household();
    await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
    // Without two factors, Alex can't approve anything (ADR-0010 §3), so isn't told either.
    await done(h, h.child);
    expect(await told(h)).toMatchObject([{ to: 'Robin' }]);
    const [alex] = await h.inIt((tx) =>
      tx.select({ account: members.accountId }).from(members).where(eq(members.id, h.alex)),
    );
    await db.insert(passkeys).values({
      ...{ userId: alex?.account ?? '', publicKey: 'a-key', credentialID: crypto.randomUUID() },
      ...{ counter: 0, deviceType: 'singleDevice', backedUp: false },
    });
    h.clock.advance({ hours: 1 });
    const oneFactor = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    await done(h, oneFactor, { doers: [h.kim] });
    expect(await told(h)).toMatchObject([{ to: 'Robin' }, { to: 'Alex' }]);
    // What counts at once tells nobody.
    h.clock.advance({ hours: 1 });
    await done(h, h.adult, { doers: [h.lou] });
    await done(h, h.head, { doers: [h.kim] });
    expect(await told(h)).toHaveLength(2);
  });

  it('is dropped before it is sent once nothing it told of waits any more', async () => {
    const h = await household();
    const completions = [await done(h, h.child), await done(h, h.child)];
    const closed = () =>
      h.inIt(async (tx) => {
        const rows = await tx
          .select()
          .from(notifications)
          .where(eq(notifications.kind, 'completion.waiting'));
        return (await closedQuestions(tx, rows, h.clock.now())).size;
      });
    for (const completion of completions) {
      expect(await closed()).toBe(0);
      await approveCompletion(h.head, { completion });
    }
    expect(await closed()).toBe(1);
    // What else waits, done in another hour, has a notification of its own.
    h.clock.advance({ hours: 1 });
    await done(h, h.child);
    h.clock.advance({ hours: 1 });
    const newest = await done(h, h.child);
    expect(await closed()).toBe(1);
    await approveCompletion(h.head, { completion: newest });
    expect(await closed()).toBe(2);
  });

  it('stays to be sent while the task it is about waits, however long logging that takes', async () => {
    const h = await household();
    // As a real clock does, it moves on between any two readings.
    const clock = {
      now: () => {
        h.clock.advance({ milliseconds: 5 });
        return h.clock.now();
      },
    };
    await done(h, { ...h.child, clock });
    const closed = await h.inIt(async (tx) =>
      closedQuestions(
        tx,
        await tx.select().from(notifications).where(eq(notifications.kind, 'completion.waiting')),
        h.clock.now(),
      ),
    );
    expect(await told(h)).toHaveLength(1);
    expect(closed.size).toBe(0);
  });

  it('is in the list once it is released (CODE-20)', async () => {
    const h = await household();
    await done(h, h.child);
    const listed = async (flags: ReturnType<typeof settableFlags>) => {
      const list = await householdNotifications({ ...h.head, flags });
      if (!list.ok) throw new Error(list.error);
      return list.notifications.map(({ about }) => about.kind);
    };
    expect(await listed(settableFlags())).not.toContain('completion.waiting');
    expect(await listed(settableFlags({ 'child-approval': true }))).toContain('completion.waiting');
  });
});
