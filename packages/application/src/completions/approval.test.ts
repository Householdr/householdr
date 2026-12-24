import {
  accounts,
  activityLog,
  completionCredits,
  ledgerEntries,
  members,
  notifications,
  tasks,
  type Database,
} from '@householdr/db';
import { announcements, testDatabase } from '@householdr/db/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { householdExport } from '../accounts/export-household';
import { makeGrownAdultsIn } from '../households/coming-of-age';
import type { HouseholdContext } from '../households/context';
import { correctProfile } from '../households/correct-profile';
import { membership } from '../households/membership';
import { removeMember } from '../households/remove-member';
import { settlePlanWeek } from '../ledger/settle-plan-week';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold } from '../plans/testing';
import { approveCompletion, setApproval } from './approval';
import { completeOccurrence } from './complete-occurrence';
import { undoCompletion } from './undo-completion';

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
    expect((counted ?? 0) - (not ?? 0)).toBeCloseTo(20, 9);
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
    expect((counted ?? 0) - (not ?? 0)).toBeCloseTo(20, 9);
    // Again changes nothing, and the week after doesn't count it.
    expect(await settled(approved, week2)).toBe(counted);
    for (const h of [approved, waiting]) at(h, '2026-11-02T00:30:00Z');
    expect(await settled(approved, week3)).toBeCloseTo((await settled(waiting, week3)) ?? NaN, 9);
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
    expect((counted ?? 0) - (not ?? 0)).toBeCloseTo(20, 9);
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
    /** What both weeks change Kim's balance by, who turns 18 in the second, after a task in each. */
    const turning18 = async (on: boolean) => {
      const h = await household({ on });
      const first = await done(h, h.child);
      await h.publish(week2);
      at(h, begins2);
      const before = (await settled(h, week1)) ?? 0;
      const second = await done(h, h.child, { week: week2 });
      await h.inIt((tx) =>
        tx.update(members).set({ birthDate: '2008-10-19' }).where(eq(members.id, h.kim)),
      );
      const waiting = on ? { Kim: 'pending' } : { Kim: null };
      expect([await credits(h, first), await credits(h, second)]).toEqual([waiting, waiting]);
      const log = () => h.inIt((tx) => tx.select().from(activityLog));
      const written = await log();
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
      const told = await h.inIt((tx) =>
        tx
          .select({ kind: notifications.kind })
          .from(notifications)
          .where(eq(notifications.memberId, h.robin)),
      );
      at(h, begins3);
      return { change: before + ((await settled(h, week2)) ?? 0), told: told.map((n) => n.kind) };
    };
    const [waited, counted] = [await turning18(true), await turning18(false)];
    expect(waited.change).toBe(counted.change);
    expect(waited.told).toContain('member.came-of-age');
    expect(waited.told.sort()).toEqual(counted.told.sort());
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
    const owed = change - (Kim === 'late' ? 0 : 20);
    const same = await household();
    await done(same, same.child);
    at(same, begins2);
    expect(owed).toBeCloseTo((await settled(same, week1)) ?? NaN, 9);
  });
});
