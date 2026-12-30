import {
  accounts,
  activityLog,
  households,
  ledgerEntries,
  members,
  type Database,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { correctionReasons, maxCorrection } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HouseholdContext } from '../households/context';
import { membership } from '../households/membership';
import { removeMember } from '../households/remove-member';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { lockWaits, whileThey } from '../testing';
import { householdBalances } from './balances';
import { balanceToCorrect, correctBalance } from './correct-balance';
import { settlePlanWeek } from './settle-plan-week';

// A head corrects a member's balance with a new ledger entry (ADR-0002 §7), on a real database with
// a clock the tests set (TEST-11). The household is Robin's, a head, with Alex, an adult; it is
// Thursday 8 October 2026, and its first plan week begins on Monday 12 October.

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

const week1 = '2026-10-12';

const filled = (member: string, over: object = {}) => ({
  member,
  direction: 'up',
  points: 30,
  reason: 'not-logged',
  ...over,
});

/** What a check of `input` says, to confirm. */
const checked = async (context: HouseholdContext, input: ReturnType<typeof filled>) => {
  const result = await correctBalance(context, input);
  if (!result.ok || result.posted) throw new Error(`Not checked: ${JSON.stringify(result)}`);
  return result.check;
};

/** Checks and confirms a correction. */
const correct = async (context: HouseholdContext, input: ReturnType<typeof filled>) => {
  const { id, before } = await checked(context, input);
  return correctBalance(context, { ...input, id, before });
};

const entries = (h: PlannedHousehold) => h.inIt((tx) => tx.select().from(ledgerEntries));
const logged = (h: PlannedHousehold) => h.inIt((tx) => tx.select().from(activityLog));
const balanceOf = async (h: PlannedHousehold, id: string) => {
  const result = await householdBalances(h.head);
  if (!result.ok) throw new Error('Not shown');
  return result.members.find((member) => member.id === id);
};
const posted = { ok: true, posted: true };

describe('correctBalance (ADR-0002 §7)', () => {
  it('says what the balance becomes first, and posts nothing', async () => {
    const h = await plannedHousehold(db);
    expect(await balanceToCorrect(h.head, { member: h.alex })).toMatchObject({
      ok: true,
      name: 'Alex',
      balance: 0,
    });
    expect(await correctBalance(h.head, filled(h.alex, { direction: 'down' }))).toMatchObject({
      ok: true,
      posted: false,
      changed: false,
      check: { change: -30, reason: 'not-logged', before: 0, after: -30 },
    });
    expect(await entries(h)).toEqual([]);
    expect(await logged(h)).toEqual([]);
  });

  it('posts a new entry, which everyone sees with who, what and why', async () => {
    const h = await plannedHousehold(db);
    expect(await correct(h.head, filled(h.alex))).toEqual(posted);
    h.clock.advance({ hours: 24 });
    // A mistake is put right by a second one, never an edit.
    expect(
      await correct(h.head, filled(h.alex, { direction: 'down', reason: 'earlier-correction' })),
    ).toEqual(posted);
    const by = { id: h.robin, name: 'Robin' };
    const child = { ...h.adult, member: { ...h.adult.member, role: 'child' as const } };
    for (const reader of [h.head, h.adult, child]) {
      const result = await householdBalances(reader);
      expect(result.ok && result.members.find(({ id }) => id === h.alex)).toMatchObject({
        balance: 0,
        history: [
          {
            kind: 'correction',
            day: Temporal.PlainDate.from('2026-10-09'),
            when: 'today',
            by,
            reason: 'earlier-correction',
            change: -30,
          },
          {
            kind: 'correction',
            day: Temporal.PlainDate.from('2026-10-08'),
            when: 'yesterday',
            by,
            reason: 'not-logged',
            change: 30,
          },
        ],
      });
    }
  });

  it('is in the activity log, never by how much or why (ADR-0018 §5)', async () => {
    const h = await plannedHousehold(db);
    await correct(h.head, filled(h.alex));
    const [entry, ...more] = await logged(h);
    expect(more).toEqual([]);
    expect(entry).toMatchObject({
      actorId: h.robin,
      action: 'balance.corrected',
      subjectId: h.alex,
      taskName: null,
      setBeforeStart: null,
    });
  });

  it('is for the head’s own balance too', async () => {
    const h = await plannedHousehold(db);
    expect(await correct(h.head, filled(h.robin))).toEqual(posted);
    expect(await balanceOf(h, h.robin)).toMatchObject({ balance: 30 });
  });

  it('posts one entry when it is confirmed twice, also at once (CODE-19, TEST-10)', async () => {
    const h = await plannedHousehold(db);
    const { id, before } = await checked(h.head, filled(h.alex));
    const confirm = () => correctBalance(h.head, { ...filled(h.alex), id, before });
    expect(await Promise.all([confirm(), confirm()])).toEqual([posted, posted]);
    expect(await confirm()).toEqual(posted);
    expect(await entries(h)).toHaveLength(1);
    expect(await logged(h)).toHaveLength(1);
  });

  it('checks again when another head corrected it meanwhile', async () => {
    const h = await plannedHousehold(db);
    await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
    const alex = {
      ...h.adult,
      member: { ...h.adult.member, role: 'head', twoFactor: true },
    } as const;
    const { id, before } = await checked(h.head, filled(h.alex));
    await correct(alex, filled(h.alex));
    const again = await correctBalance(h.head, { ...filled(h.alex), id, before });
    expect(again).toMatchObject({
      ok: true,
      posted: false,
      changed: true,
      check: { before: 30, after: 60 },
    });
    expect(await entries(h)).toHaveLength(1);
  });

  it('takes a whole number of points up to the limit, a direction and a listed reason', async () => {
    const h = await plannedHousehold(db);
    for (const points of [0, -5, 1.5, maxCorrection + 1, Number.NaN, '30']) {
      expect(await correctBalance(h.head, filled(h.alex, { points }))).toEqual({
        ok: false,
        error: 'invalid',
        fields: ['points'],
      });
    }
    expect(
      await correctBalance(h.head, { member: h.alex, direction: '', points: 5, reason: 'was ill' }),
    ).toEqual({ ok: false, error: 'invalid', fields: ['direction', 'reason'] });
    for (const reason of correctionReasons) {
      expect(await correct(h.head, filled(h.alex, { points: maxCorrection, reason }))).toEqual(
        posted,
      );
    }
    expect(await balanceOf(h, h.alex)).toMatchObject({ balance: 5 * maxCorrection });
  });

  it('is refused to everyone but a head with two factors (TEST-4)', async () => {
    const h = await plannedHousehold(db);
    const { id, before } = await checked(h.head, filled(h.alex));
    const refused = { ok: false, error: 'not-allowed' };
    const refuses = async (context: HouseholdContext) => {
      expect(await balanceToCorrect(context, { member: h.alex })).toEqual(refused);
      expect(await correctBalance(context, { ...filled(h.alex), id, before })).toEqual(refused);
      expect(await householdBalances(context)).not.toMatchObject({ mayCorrect: true });
    };
    await refuses(h.adult);
    for (const are of [
      { role: 'child' },
      { role: 'adult' },
      { twoFactor: false },
      { hasAccount: false },
    ] as const) {
      await whileThey(h.head, are, refuses);
    }
    expect(await entries(h)).toEqual([]);
  });

  it('waits 7 days after a recovery with a code (ADR-0030 §2)', async () => {
    const h = await plannedHousehold(db);
    const [robin] = await h.inIt((tx) =>
      tx.select({ account: members.accountId }).from(members).where(eq(members.id, h.robin)),
    );
    const account = robin?.account ?? '';
    const now = h.clock.now();
    await db
      .update(accounts)
      .set({
        recoveredAt: new Date(now.epochMilliseconds),
        waitsUntil: new Date(now.add({ hours: 7 * 24 }).epochMilliseconds),
      })
      .where(eq(accounts.id, account));
    const asNow = async () => {
      const member = await membership(h.head, account, h.householdId);
      if (!member) throw new Error('Not a member');
      return correctBalance({ ...h.head, member }, filled(h.alex));
    };
    expect(await asNow()).toEqual({ ok: false, error: 'not-allowed' });
    h.clock.advance({ hours: 7 * 24 });
    expect(await asNow()).toMatchObject({ ok: true });
  });

  it('finds no member of another household, former member or household not started', async () => {
    const h = await plannedHousehold(db);
    const birch = await plannedHousehold(db);
    const setup = await plannedHousehold(db, { started: null });
    const notFound = { ok: false, error: 'not-found' };
    expect(await correctBalance(birch.head, filled(h.alex))).toEqual(notFound);
    expect(await balanceToCorrect(birch.head, { member: h.alex })).toEqual(notFound);
    expect(await correctBalance(h.head, filled('sam'))).toEqual(notFound);
    expect(await correctBalance(setup.head, filled(setup.alex))).toEqual(notFound);
    expect(await householdBalances(setup.head)).toMatchObject({ mayCorrect: false });

    // Alex's balance is frozen once they are removed, also with a correction checked before.
    await correct(h.head, filled(h.alex));
    const { id, before } = await checked(h.head, filled(h.alex));
    await removeMember({ ...h.head, recentSignIn: true }, { member: h.alex });
    expect(await correctBalance(h.head, { ...filled(h.alex), id, before })).toEqual(notFound);
    expect(await householdBalances(h.head)).toMatchObject({ former: [{ balance: 30 }] });
    expect(await entries(birch)).toEqual([]);
  });

  it('keeps a head who corrected a balance and left as a former member in it', async () => {
    const h = await plannedHousehold(db);
    await correct(h.head, filled(h.alex));
    await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
    await h.inIt((tx) => tx.update(members).set({ role: 'adult' }).where(eq(members.id, h.robin)));
    const alex = {
      ...h.adult,
      member: { ...h.adult.member, role: 'head' as const, twoFactor: true },
      recentSignIn: true,
    };
    // Robin has nothing else in the household's history.
    expect(await removeMember(alex, { member: h.robin })).toMatchObject({ ok: true });
    expect(await householdBalances(alex)).toMatchObject({
      members: [{ name: 'Alex', history: [{ by: { id: null, name: null } }] }],
      former: [{ name: null }],
    });
  });
});

describe('a correction and the plans (ADR-0002 §3, clarification)', () => {
  /** A household with dishes every day and the bins, 20 minutes each: 80 points a week for each. */
  const withDishes = async () => {
    const h = await plannedHousehold(db);
    await h.task('Dishes', 20, 'daily', '2026-10-08');
    await h.task('Bins', 20, 'weekly', '2026-10-14');
    return h;
  };
  const drafted = async (h: PlannedHousehold, week: string) => {
    await draftPlan(h.scheduler, { week });
    const rows = (await h.plan(week))?.rows ?? [];
    return rows.reduce((sum, row) => sum + (row.member === 'Alex' ? (row.cost ?? 0) : 0), 0);
  };

  it('counts in full from the next draft', async () => {
    const as = async (points: number | null) => {
      const h = await withDishes();
      if (points) await correct(h.head, filled(h.alex, { points, direction: 'down' }));
      return drafted(h, week1);
    };
    expect(await as(null)).toBe(80);
    // It catches up on a quarter of 200 points, in tasks of 20.
    expect(await as(200)).toBeGreaterThanOrEqual(100);
  });

  it('stays beside the settlement of a week under way at the same time (TEST-10)', async () => {
    const h = await withDishes();
    await drafted(h, week1);
    await publishPlan(h.scheduler, { week: week1 });
    h.clock.advance({ hours: 4 * 24 });
    await h.doEverything(week1);
    h.clock.advance({ hours: 7 * 24 });
    const confirmed = await checked(h.head, filled(h.alex));
    let both!: Promise<unknown[]>;
    // Both wait for the household, the settlement first.
    await h.inIt(async (tx) => {
      await tx.select().from(households).for('update');
      const settling = settlePlanWeek(h.scheduler, { week: week1 });
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
      const correcting = correctBalance(h.head, { ...filled(h.alex), ...confirmed });
      both = Promise.all([settling, correcting]);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(2);
    });
    const [settled, corrected] = await both;
    expect(settled).toEqual({ ok: true, settled: true });
    // The week changed the balance, so the head sees what it does now, and confirms that.
    expect(corrected).toMatchObject({ posted: false, changed: true });
    expect(await correct(h.head, filled(h.alex))).toEqual(posted);
    // Settling again changes nothing, and the correction is there once.
    expect(await settlePlanWeek(h.scheduler, { week: week1 })).toEqual({ ok: true, settled: true });
    const history = (await balanceOf(h, h.alex))?.history ?? [];
    expect(history.map(({ kind }) => kind)).toEqual(['correction', 'settlement']);
    expect(await entries(h)).toHaveLength(3);
  });
});
