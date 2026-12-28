import {
  comparisons,
  completionCredits,
  completions,
  feedback,
  members,
  occurrences,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { undoCompletion } from '../completions/undo-completion';
import type { HouseholdContext } from '../households/context';
import { leaveHousehold, leaveOptions } from '../households/leave';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold } from '../plans/testing';
import { lockWaits, settableFlags } from '../testing';
import { comparisonGame } from './comparison-game';
import { feedbackAsked, giveFeedback } from './feedback';
import { householdBurdens } from './household-burdens';

// How a task was for whoever just did it (ADR-0003 §3b, clarification), on a real database
// (TEST-11). Invented data (TEST-8).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const week = '2026-10-12';

/**
 * Ash Lane with Robin, its head, and Alex, an adult, on Wednesday 14 October 2026 at 10:00: the
 * week's plan has dishes every day, all Alex's, as Robin has a share of 0.
 */
const household = async () => {
  const h = await plannedHousehold(db);
  const dishes = await h.task('Dishes', 20, 'daily', '2026-10-08');
  const windows = await h.task('Windows', 30, 'weekly', '2026-10-14');
  await h.share(h.robin, 0);
  await draftPlan(h.scheduler, { week });
  await publishPlan(h.scheduler, { week });
  h.clock.advance({ hours: 6 * 24 });
  return { ...h, dishes, windows };
};
type Household = Awaited<ReturnType<typeof household>>;

let digits = 0;
/**
 * Marks the week's next open dishes done as `context`, by `doers`, and returns the completion.
 * Its credits get ids that are drawn, or not, as `drawn` says.
 */
const done = async (
  h: Pick<Household, 'inIt' | 'clock' | 'dishes'>,
  context: HouseholdContext,
  { drawn = true, doers }: { drawn?: boolean; doers?: string[] } = {},
) => {
  const [open] = await h.inIt((tx) =>
    tx
      .select({ id: occurrences.id })
      .from(occurrences)
      .where(and(eq(occurrences.taskId, h.dishes), eq(occurrences.status, 'open')))
      .orderBy(occurrences.date),
  );
  h.clock.advance({ minutes: 1 });
  const result = await completeOccurrence(context, { occurrence: open?.id, doers });
  if (!result.ok) throw new Error(`Not completed: ${result.error}`);
  await h.inIt(async (tx) => {
    const credits = await tx
      .select({ id: completionCredits.id })
      .from(completionCredits)
      .where(eq(completionCredits.completionId, result.completionId));
    for (const { id } of credits) {
      const own = String(++digits).padStart(11, '0');
      await tx
        .update(completionCredits)
        .set({ id: `00000000-0000-4000-8000-${own}${drawn ? '0' : '1'}` })
        .where(eq(completionCredits.id, id));
    }
  });
  return result.completionId;
};

const answers = (h: Household) =>
  h.inIt((tx) =>
    tx
      .select({
        member: feedback.memberId,
        completion: feedback.completionId,
        answer: feedback.answer,
        estimate: feedback.estimate,
      })
      .from(feedback),
  );

/** Waits until `count` connections to this database wait for another one's lock. */
const blocked = (count: number) => expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(count);

describe('feedbackAsked (ADR-0003 §3b, clarification)', () => {
  it('asks whoever did a task themselves, if it is drawn, and nobody else', async () => {
    const h = await household();
    const completion = await done(h, h.adult);
    expect(await feedbackAsked(h.adult, completion)).toBe(true);
    expect(await feedbackAsked(h.head, completion)).toBe(false);
    expect(await feedbackAsked(h.adult, await done(h, h.adult, { drawn: false }))).toBe(false);
  });

  it('asks nothing of someone alone (ADR-0036 §2)', async () => {
    const h = await household();
    const completion = await done(h, h.adult);
    await h.inIt((tx) => tx.delete(members).where(eq(members.id, h.robin)));
    const flags = settableFlags({ 'household-of-one': true });
    expect(await feedbackAsked({ ...h.adult, flags }, completion)).toBe(false);
    expect(await feedbackAsked(h.adult, completion)).toBe(true);
  });

  it('asks each only about what they logged themselves', async () => {
    const h = await household();
    const forAlex = await done(h, h.head, { doers: [h.alex] });
    expect(await feedbackAsked(h.head, forAlex)).toBe(false);
    expect(await feedbackAsked(h.adult, forAlex)).toBe(false);
    const together = await done(h, h.head, { doers: [h.alex, h.robin] });
    expect(await feedbackAsked(h.head, together)).toBe(true);
    expect(await feedbackAsked(h.adult, together)).toBe(false);
  });

  it('asks three times a plan week at most, answered or not', async () => {
    const h = await household();
    const asked = [];
    for (let i = 0; i < 5; i++) asked.push(await feedbackAsked(h.adult, await done(h, h.adult)));
    expect(asked).toEqual([true, true, true, false, false]);
  });

  it('asks nothing about a one-off task, which has no estimate (§3a, clarification)', async () => {
    const planned = await plannedHousehold(db);
    const once = await planned.oneOff('Shelves', 45, '2026-10-14');
    await planned.share(planned.robin, 0);
    await draftPlan(planned.scheduler, { week });
    await publishPlan(planned.scheduler, { week });
    planned.clock.advance({ hours: 6 * 24 });
    const h = { ...planned, dishes: once };
    const completion = await done(h, h.adult);
    expect(await feedbackAsked(h.adult, completion)).toBe(false);
  });

  it('keeps the week’s questions for uncertain tasks: a settled daily one uses none', async () => {
    const h = await household();
    const every = { count: 1, unit: 'weeks' } as const;
    const vacuum = await h.sinceLastDone('Vacuum', 30, every, '2026-10-14');
    const oven = await h.sinceLastDone('Oven', 45, every, '2026-10-14');
    // Alex has said often enough how the dishes compare with two others, and nothing of the oven.
    await h.inIt((tx) =>
      tx.insert(comparisons).values(
        Array.from({ length: 40 }, (_, i) => {
          const pair = [h.dishes, i % 2 === 0 ? h.windows : vacuum] as const;
          const [harderTaskId, easierTaskId] = i % 4 < 2 ? pair : ([pair[1], pair[0]] as const);
          const own = { householdId: h.householdId, memberId: h.alex, answeredAt: new Date(0) };
          return { ...own, harderTaskId, easierTaskId };
        }),
      ),
    );
    await h.inIt((tx) =>
      tx.update(occurrences).set({ taskId: oven }).where(eq(occurrences.taskId, h.windows)),
    );
    for (let i = 0; i < 4; i++) {
      expect(await feedbackAsked(h.adult, await done(h, h.adult))).toBe(false);
    }
    expect(await feedbackAsked(h.adult, await done({ ...h, dishes: oven }, h.adult))).toBe(true);
  });

  it('doesn’t ask again once it was answered', async () => {
    const h = await household();
    const completion = await done(h, h.adult);
    await giveFeedback(h.adult, { completion, answer: 'harder' });
    expect(await feedbackAsked(h.adult, completion)).toBe(false);
  });

  it('finds nothing of another household’s', async () => {
    const [h, other] = [await household(), await household()];
    expect(await feedbackAsked(other.adult, await done(h, h.adult))).toBe(false);
  });
});

describe('giveFeedback (ADR-0003 §3b, §4)', () => {
  it('counts for that member and task only, relative to the estimate then', async () => {
    const h = await household();
    const burdens = () =>
      h.inIt((tx) => householdBurdens(tx, Temporal.PlainDate.from('2026-10-14')));
    const before = await burdens();
    const completion = await done(h, h.adult);
    expect(await giveFeedback(h.adult, { completion, answer: 'harder' })).toEqual({ ok: true });
    expect(await answers(h)).toEqual([
      { member: h.alex, completion, answer: 'harder', estimate: 0 },
    ]);
    const after = await burdens();
    expect(after(h.dishes, h.alex)).toBeGreaterThan(before(h.dishes, h.alex));
    expect(after(h.dishes, h.robin)).toBe(before(h.dishes, h.robin));

    // The next one starts from what the first made of it.
    const next = await done(h, h.adult);
    await giveFeedback(h.adult, { completion: next, answer: 'about right' });
    const estimate = (await answers(h)).find((one) => one.completion === next)?.estimate;
    expect(estimate).toBeGreaterThan(0);
  });

  it('shapes the member’s own order of tasks, never another’s (ADR-0003 §5)', async () => {
    const h = await household();
    const played = (context: HouseholdContext) =>
      comparisonGame({ ...context, random: { next: () => 0 } }, {});
    const before = await played(h.head);
    // By name while they are as hard as each other.
    expect(before).toMatchObject({ hardestFirst: [{ name: 'Dishes' }, { name: 'Windows' }] });
    await giveFeedback(h.adult, { completion: await done(h, h.adult), answer: 'easier' });
    expect(await played(h.adult)).toMatchObject({
      hardestFirst: [{ name: 'Windows' }, { name: 'Dishes' }],
    });
    expect(await played(h.head)).toEqual(before);
  });

  it('counts once for each completion, however often it is sent', async () => {
    const h = await household();
    const completion = await done(h, h.adult);
    const sent = await Promise.all([
      giveFeedback(h.adult, { completion, answer: 'harder' }),
      giveFeedback(h.adult, { completion, answer: 'harder' }),
    ]);
    expect(sent).toEqual([{ ok: true }, { ok: true }]);
    expect(await answers(h)).toHaveLength(1);
  });

  it('takes no answer from anyone but whoever did it and logged it', async () => {
    const [h, other] = [await household(), await household()];
    const completion = await done(h, h.adult);
    const input = { completion, answer: 'easier' };
    const missing = { ok: false, error: 'not-found' };
    expect(await giveFeedback(h.head, input)).toEqual(missing);
    expect(await giveFeedback(other.adult, input)).toEqual(missing);
    const forAlex = await done(h, h.head, { doers: [h.alex] });
    expect(await giveFeedback(h.adult, { ...input, completion: forAlex })).toEqual(missing);
    const without = { ...h.adult, member: { ...h.adult.member, hasAccount: false } };
    expect(await giveFeedback(without, input)).toEqual({ ok: false, error: 'not-allowed' });
    expect(await answers(h)).toEqual([]);
  });

  it('takes it from a child, and from a head without two factors', async () => {
    const h = await household();
    const completion = await done(h, h.adult);
    const child = { ...h.adult, member: { ...h.adult.member, role: 'child' as const } };
    expect(await giveFeedback(child, { completion, answer: 'easier' })).toEqual({ ok: true });
    const own = await done(h, h.head);
    const head = { ...h.head, member: { ...h.head.member, twoFactor: false } };
    expect(await giveFeedback(head, { completion: own, answer: 'easier' })).toEqual({ ok: true });
  });

  it.each([{}, { answer: 'harder' }, { completion: 'x', answer: 'harder' }])(
    'refuses %j',
    async (input) => {
      const h = await plannedHousehold(db);
      expect(await giveFeedback(h.adult, input)).toEqual({ ok: false, error: 'invalid' });
    },
  );

  it('goes with the completion once that is undone, by whoever undoes it', async () => {
    const h = await household();
    const completion = await done(h, h.adult);
    await giveFeedback(h.adult, { completion, answer: 'harder' });
    expect(await undoCompletion(h.head, { completion })).toEqual({ ok: true });
    expect(await answers(h)).toEqual([]);
    expect(await giveFeedback(h.adult, { completion, answer: 'harder' })).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('keeps nothing when the completion is undone at the same moment (TEST-10)', async () => {
    const h = await household();
    for (let i = 0; i < 5; i++) {
      const completion = await done(h, h.adult);
      const [undone] = await Promise.all([
        undoCompletion(h.head, { completion }),
        giveFeedback(h.adult, { completion, answer: 'harder' }),
      ]);
      expect(undone).toEqual({ ok: true });
      expect(await answers(h)).toEqual([]);
    }
  });

  it('keeps nothing when the member leaves at the same moment (ADR-0012 §5, TEST-10)', async () => {
    const h = await household();
    const completion = await done(h, h.adult);
    const options = await leaveOptions(h.adult);
    const expected = options.ok ? options.expected : '';
    let both!: Promise<unknown[]>;
    // Both wait for the member, leaving first.
    await h.inIt(async (tx) => {
      await tx.select().from(members).where(eq(members.id, h.alex)).for('update');
      const leaving = leaveHousehold(h.adult, { shownAs: 'former member', expected });
      await blocked(1);
      both = Promise.all([leaving, giveFeedback(h.adult, { completion, answer: 'harder' })]);
      await blocked(2);
    });
    expect(await both).toMatchObject([{ ok: true }, { ok: false, error: 'not-found' }]);
    expect(await answers(h)).toEqual([]);
  });

  it('goes when the member leaves, while what they did stays (ADR-0012 §5)', async () => {
    const h = await household();
    const completion = await done(h, h.adult);
    await giveFeedback(h.adult, { completion, answer: 'harder' });
    const options = await leaveOptions(h.adult);
    const left = await leaveHousehold(h.adult, {
      shownAs: 'former member',
      expected: options.ok ? options.expected : '',
    });
    if (!left.ok) throw new Error(`Not left: ${left.error}`);
    expect(await answers(h)).toEqual([]);
    expect(await h.inIt((tx) => tx.$count(completions))).toBe(1);
    expect(await h.inIt((tx) => tx.$count(members, eq(members.id, h.alex)))).toBe(1);
  });
});
