import {
  accounts,
  activityLog,
  assignments,
  members,
  notificationPreferences,
  notifications,
  profileGuardians,
  suspensions,
  swaps,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import type { Member } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { leaveHousehold } from '../households/leave';
import type { HouseholdContext } from '../households/membership';
import { closedQuestions } from '../notifications/about';
import { householdNotifications } from '../notifications/household-notifications';
import { prepareSameDayEmail } from '../notifications/same-day-email';
import { settableFlags } from '../testing';
import { draftPlan } from './draft-plan';
import { publishPlan } from './publish-plan';
import { answerSwap, proposeSwap, withdrawSwap } from './swaps';
import { closeHouseholds, plannedHousehold, type PlannedHousehold } from './testing';
import { viewPlan } from './view-plan';

// A swap offered to a child without an account: who is told, and who answers (ADR-0047), on a real
// database (TEST-11). Invented households (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());
/** The households of the test that runs. */
const opened: PlannedHousehold[] = [];
afterEach(() => closeHouseholds(opened));

const week = '2026-10-12';
const notAllowed = { ok: false, error: 'not-allowed' };

/**
 * Ash Lane, with Robin, its head, Alex, an adult with two factors, and Sam, a child without an
 * account whose guardians are `guardians`. On Wednesday 14 October each has a task of the week, and
 * Robin has offered Sam theirs, unless `offers` is off.
 */
const household = async (
  guardians: ('robin' | 'alex')[],
  { offers = true, birthDate = '2018-03-01' } = {},
) => {
  const h = await plannedHousehold(db);
  opened.push(h);
  for (const [name, date] of [
    ['Vacuum', '2026-10-14'],
    ['Bathroom', '2026-10-16'],
    ['Laundry', '2026-10-13'],
  ] as const) {
    await h.task(name, 30, 'weekly', date);
  }
  const accountOf = async (member: string) => {
    const [row] = await h.inIt((tx) =>
      tx.select({ account: members.accountId }).from(members).where(eq(members.id, member)),
    );
    if (!row?.account) throw new Error('No account');
    return row.account;
  };
  const child = async (name: string, guarding: string[]) => {
    const [row] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values({ householdId: h.householdId, name, role: 'child', birthDate })
        .returning({ id: members.id }),
    );
    if (!row) throw new Error('No child');
    for (const accountId of guarding) {
      await h.inIt((tx) =>
        tx
          .insert(profileGuardians)
          .values({ householdId: h.householdId, memberId: row.id, accountId }),
      );
    }
    return row.id;
  };
  const guarding = await Promise.all(guardians.map((name) => accountOf(h[name])));
  const sam = await child('Sam', guarding);
  await draftPlan(h.scheduler, { week });
  await publishPlan(h.scheduler, { week });
  const rows = await h.inIt((tx) => tx.select({ id: assignments.id }).from(assignments));
  const [mine, theirs, alexs] = rows.map(({ id }) => id);
  if (!mine || !theirs || !alexs) throw new Error('Not three tasks');
  for (const [id, memberId] of [
    [mine, h.robin],
    [theirs, sam],
    [alexs, h.alex],
  ] as const) {
    await h.inIt((tx) => tx.update(assignments).set({ memberId }).where(eq(assignments.id, id)));
  }
  h.clock.advance({ hours: 6 * 24 });
  const alex = { ...h.adult, member: { ...h.adult.member, twoFactor: true } };
  const offer = async (context: HouseholdContext, from: string, give: string, to = sam) => {
    const proposed = await proposeSwap(context, { from, give, to });
    if (!proposed.ok) throw new Error(proposed.error);
    return proposed.swapId;
  };
  const swap = offers ? await offer(h.head, h.robin, mine) : '';
  return { h, sam, alex, mine, theirs, alexs, swap, offer, child, accountOf };
};

const seenBy = async (context: HouseholdContext) => {
  const plan = await viewPlan(context);
  if (!plan.ok) throw new Error(plan.error);
  return plan.swaps.map(({ id, mayAnswer, mayWithdraw, balance }) => ({
    ...{ id, mayAnswer, mayWithdraw, balance },
  }));
};

/** Who was told of an offer, oldest first. */
const told = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx
      .select({
        id: notifications.id,
        kind: notifications.kind,
        swapId: notifications.swapId,
        memberId: notifications.memberId,
        at: notifications.at,
      })
      .from(notifications)
      .where(eq(notifications.kind, 'swap.proposed')),
  );

describe('answering a swap offered to a child without an account (ADR-0047 §1)', () => {
  it('is for their guardian too, who sees that offer and answers it, as the log shows', async () => {
    const { h, sam, alex, swap, mine } = await household(['alex']);
    expect(await seenBy(alex)).toEqual([
      { id: swap, mayAnswer: true, mayWithdraw: false, balance: null },
    ]);
    expect(await answerSwap(alex, { swap, accept: true })).toEqual({ ok: true });
    const [given] = await h.inIt((tx) =>
      tx.select({ member: assignments.memberId }).from(assignments).where(eq(assignments.id, mine)),
    );
    expect(given).toEqual({ member: sam });
    const logged = await h.inIt((tx) =>
      tx
        .select({
          actor: activityLog.actorId,
          action: activityLog.action,
          subject: activityLog.subjectId,
        })
        .from(activityLog),
    );
    expect(logged).toEqual([{ actor: h.alex, action: 'swap.answered', subject: sam }]);
  });

  it('is declined by them as well, and still by a head', async () => {
    const one = await household(['alex']);
    expect(await answerSwap(one.alex, { swap: one.swap, accept: false })).toEqual({ ok: true });
    const other = await household(['alex']);
    expect(await answerSwap(other.h.head, { swap: other.swap, accept: true })).toEqual({
      ok: true,
    });
  });

  it('takes two factors, and is for nobody else', async () => {
    const { h, alex, swap } = await household(['alex']);
    const oneFactor = { ...alex, member: { ...alex.member, twoFactor: false } };
    expect(await seenBy(oneFactor)).toEqual([]);
    expect(await answerSwap(oneFactor, { swap, accept: true })).toEqual(notAllowed);
    const other = await household([]);
    expect(await seenBy(other.alex)).toEqual([]);
    expect(await answerSwap(other.alex, { swap: other.swap, accept: true })).toEqual(notAllowed);
    // Nor for the guardian of another household's child.
    expect(await answerSwap(alex, { swap: other.swap, accept: true })).toEqual({
      ...{ ok: false, error: 'not-found' },
    });
    expect(await h.inIt((tx) => tx.select({ status: swaps.status }).from(swaps))).toEqual([
      { status: 'pending' },
    ]);
  });

  it('is for their own child only', async () => {
    const { h, alex, offer, child, mine } = await household(['alex'], { offers: false });
    const kim = await child('Kim', []);
    const swap = await offer(h.head, h.robin, mine, kim);
    expect(await seenBy(alex)).toEqual([]);
    expect(await answerSwap(alex, { swap, accept: true })).toEqual(notAllowed);
  });

  it('gives no other right: offering and withdrawing stay with heads', async () => {
    const { h, sam, alex, theirs, offer } = await household(['alex'], { offers: false });
    expect(await proposeSwap(alex, { from: sam, give: theirs, to: h.robin })).toEqual(notAllowed);
    const swap = await offer(h.head, sam, theirs, h.robin);
    expect(await seenBy(alex)).toEqual([]);
    expect(await withdrawSwap(alex, { swap })).toEqual(notAllowed);
  });

  it('ends at once with what gave it, also for a page that was open', async () => {
    type Made = Awaited<ReturnType<typeof household>>;
    const ends: Record<string, (made: Made) => Promise<unknown>> = {
      'no longer their guardian': ({ h, sam }) =>
        h.inIt((tx) => tx.delete(profileGuardians).where(eq(profileGuardians.memberId, sam))),
      'left the household': ({ alex }) => leaveHousehold(alex, { shownAs: 'name' }),
      suspended: async ({ h, accountOf }) =>
        db.insert(suspensions).values({
          accountId: await accountOf(h.alex),
          reason: 'taken-over',
          caseNumber: '1',
          suspendedAt: new Date(h.clock.now().epochMilliseconds),
        }),
      'an adult now': ({ h, sam }) =>
        h.inIt((tx) =>
          tx.update(members).set({ role: 'adult', birthDate: null }).where(eq(members.id, sam)),
        ),
      // Before the job that makes them an adult has run.
      '18 today': ({ h, sam }) =>
        h.inIt((tx) =>
          tx.update(members).set({ birthDate: '2008-10-14' }).where(eq(members.id, sam)),
        ),
      'the child has an account': async ({ h, sam }) => {
        const email = `sam-${crypto.randomUUID()}@example.org`;
        const [made] = await db
          .insert(accounts)
          .values({ name: 'Sam', email, culture: 'en-BE' })
          .returning({ id: accounts.id });
        await h.inIt((tx) =>
          tx.update(members).set({ accountId: made?.id }).where(eq(members.id, sam)),
        );
      },
    };
    for (const [why, end] of Object.entries(ends)) {
      const made = await household(['alex']);
      await end(made);
      const { alex, swap } = made;
      expect([why, await seenBy(alex)]).toEqual([why, []]);
      expect([why, await answerSwap(alex, { swap, accept: true })]).toEqual([why, notAllowed]);
      // And neither the push nor the e-mail of what they were told goes any more.
      const rows = await told(made.h);
      const { h } = made;
      const closed = await h.inIt((tx) => closedQuestions(tx, rows, h.clock.now()));
      expect([why, closed.size]).toEqual([why, rows.length]);
      // A head still answers, unless the child now does.
      const head = await answerSwap(h.head, { swap, accept: false });
      expect([why, head]).toEqual([
        why,
        why === 'the child has an account' ? notAllowed : { ok: true },
      ]);
    }
  });

  it('counts once when two answer at the same moment (CODE-19)', async () => {
    for (const guardians of [['alex'], ['alex', 'robin']] as const) {
      const { h, alex, swap, mine, sam } = await household([...guardians]);
      const answers = await Promise.all([
        answerSwap(alex, { swap, accept: true }),
        answerSwap(h.head, { swap, accept: false }),
      ]);
      expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
      expect(answers).toContainEqual({ ok: false, error: 'not-found' });
      const accepted = answers[0].ok;
      const [row] = await h.inIt((tx) =>
        tx
          .select({ status: swaps.status, member: assignments.memberId })
          .from(swaps)
          .innerJoin(assignments, eq(assignments.id, swaps.give)),
      );
      expect(row).toEqual(
        accepted ? { status: 'accepted', member: sam } : { status: 'declined', member: h.robin },
      );
      expect(mine).not.toBe('');
    }
  });
});

describe('who is told of it (ADR-0047 §2)', () => {
  const whom = async (h: PlannedHousehold) => (await told(h)).map(({ memberId }) => memberId);
  const aboutTo = async (h: PlannedHousehold, member: Member) => {
    const listed = await householdNotifications({
      ...h.head,
      member,
      flags: settableFlags(),
    });
    if (!listed.ok) throw new Error(listed.error);
    return listed.notifications.map(({ about }) => about).find((a) => a.kind === 'swap.proposed');
  };

  it('is their guardian in the household, with whose offer it is', async () => {
    const { h, alex, swap } = await household(['alex']);
    expect(await whom(h)).toEqual([h.alex]);
    expect(await aboutTo(h, alex.member)).toMatchObject({
      ...{ member: 'Robin', to: 'Sam', take: null, applies: true },
    });
    // Once it closes, theirs says so as a member's own does.
    expect(await withdrawSwap(h.head, { swap })).toEqual({ ok: true });
    expect(await aboutTo(h, alex.member)).toMatchObject({ to: 'Sam', applies: false });
  });

  it('says that it has been answered, never who by or what, to all who could (ADR-0014 §2)', async () => {
    const saidAfter = async (accept: boolean, by: 'guardian' | 'head') => {
      const { h, alex, swap } = await household(['alex']);
      const context = by === 'head' ? h.head : alex;
      expect(await answerSwap(context, { swap, accept })).toMatchObject({ ok: true });
      return aboutTo(h, alex.member);
    };
    const answered = await saidAfter(true, 'head');
    expect(answered).toMatchObject({ to: 'Sam', answered: true });
    expect(await saidAfter(false, 'head')).toEqual(answered);
    expect(await saidAfter(true, 'guardian')).toEqual(answered);
    // Not while it waits, nor once it is withdrawn.
    const { h, alex, swap } = await household(['alex']);
    expect(await aboutTo(h, alex.member)).not.toHaveProperty('answered');
    expect(await withdrawSwap(h.head, { swap })).toEqual({ ok: true });
    expect(await aboutTo(h, alex.member)).not.toHaveProperty('answered');
  });

  it('is the heads when no guardian is here, but never who made the offer', async () => {
    const { h, alex, offer, alexs } = await household([], { offers: false });
    await offer(alex, h.alex, alexs);
    expect(await whom(h)).toEqual([h.robin]);
    expect(await aboutTo(h, h.head.member)).toMatchObject({ member: 'Alex', to: 'Sam' });
    // Robin, the only head, made this one.
    const own = await household([]);
    expect(await whom(own.h)).toEqual([]);
    // Nor does anyone hear in the place of a guardian who did.
    const guardian = await household(['alex'], { offers: false });
    await guardian.offer(guardian.alex, guardian.h.alex, guardian.alexs);
    expect(await whom(guardian.h)).toEqual([]);
  });

  it('says nothing of someone else in an offer to a member themselves', async () => {
    const { h, offer, mine } = await household([], { offers: false });
    await offer(h.head, h.robin, mine, h.alex);
    const about = await aboutTo(h, h.adult.member);
    expect(about).toMatchObject({ member: 'Robin' });
    expect(about).not.toHaveProperty('to');
  });

  it('reaches them the same day by e-mail when it can’t wait, as a member’s own (§5)', async () => {
    const { h, accountOf, offer, mine } = await household(['alex'], { offers: false });
    // Sunday 18 October, 20:00 in Brussels: the week ends before the next morning.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-18T18:00:00Z')));
    await db.insert(notificationPreferences).values({
      accountId: await accountOf(h.alex),
      channels: { swaps: 'email' },
      quietStart: '21:30',
      quietEnd: '07:30',
      emailFallback: false,
      version: 1,
    });
    await offer(h.head, h.robin, mine);
    const [row] = await told(h);
    if (!row) throw new Error('Nobody told');
    const context = { db, clock: h.clock, flags: settableFlags(), pushOffered: false };
    const email = await prepareSameDayEmail(context, {
      ...{ household: h.householdId, notification: row.id },
    });
    expect(email?.about).toMatchObject({ kind: 'swap.proposed', member: 'Robin', to: 'Sam' });
  });
});
