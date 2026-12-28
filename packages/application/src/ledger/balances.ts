import { inHousehold, ledgerEntries, members, plans, type Transaction } from '@householdr/db';
import {
  can,
  householdDate,
  pastDay,
  wholePoints,
  type CorrectionReason,
  type PastDay,
  type RebalancePreset,
  type Role,
} from '@householdr/domain';
import { asc, desc, eq, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { HouseholdContext } from '../households/context';
import {
  isCurrentMember,
  isDeletableFormer,
  named,
  shownName,
  type Named,
} from '../households/former-members';
import { planningOf } from '../plans/planning';

/**
 * Each member's balance in points, by member id: the sum of their ledger entries (ADR-0002 §7),
 * positive when ahead of their fair portion; with `before`, of the plan weeks before that day only,
 * and every correction, which is of no week and counts at once (ADR-0002 §3, clarification).
 * A member without entries, such as one who just joined, has none here, which is a balance of 0
 * (ADR-0005 §4).
 */
export async function balancesOf(
  tx: Transaction,
  { before }: { before?: Temporal.PlainDate } = {},
): Promise<Map<string, number>> {
  const rows = await tx
    .select({
      member: ledgerEntries.memberId,
      balance: sql<number>`sum(${ledgerEntries.change})`.mapWith(Number),
    })
    .from(ledgerEntries)
    .where(
      before === undefined
        ? undefined
        : or(isNull(ledgerEntries.week), lt(ledgerEntries.week, before.toString())),
    )
    .groupBy(ledgerEntries.memberId);
  return new Map(rows.map((row) => [row.member, row.balance]));
}

/** A plan week a member's balance was settled for, and what that changed it by (ADR-0002 §1). */
interface SettledWeek {
  kind: 'settlement';
  /** Its first day, and the day after its last. */
  start: Temporal.PlainDate;
  end: Temporal.PlainDate;
  /**
   * In whole points: what they did that week, and what was approved late (ADR-0002 §1), less what
   * they owed.
   */
  change: number;
}

/** A head's correction of a member's balance: who, what and why (ADR-0002 §7). */
interface Correction {
  kind: 'correction';
  id: string;
  /** The day it was made, never the time (ADR-0018 §3), and how long ago that is. */
  day: Temporal.PlainDate;
  when: PastDay;
  /** The head who made it; without a name, a former member. */
  by: Named;
  reason: CorrectionReason;
  /** In whole points. */
  change: number;
}

export type BalanceChange = SettledWeek | Correction;

/** A member's balance and its history, as every member sees them (ADR-0002 §6). */
export interface MemberBalance {
  id: string;
  name: string;
  /** In whole points: positive is ahead of their fair portion, negative behind. */
  balance: number;
  /** What each settled week and each correction changed it by, newest first. */
  history: BalanceChange[];
}

/**
 * A former member's frozen balance and its history (ADR-0005 §4, clarification): by name if they
 * chose it, or none, for "Former member" (ADR-0018 §2, clarification).
 */
type FormerMemberBalance = Named &
  Omit<MemberBalance, 'id' | 'name'> & {
    /**
     * The profile the viewer may delete: for a head, that of someone who never had an account; null
     * for everyone else, as a member without a name has no id here (ADR-0012 §6, clarification).
     */
    deletes: string | null;
  };

type HouseholdBalancesResult =
  | {
      ok: true;
      /** How fast the plans even the balances out (ADR-0002 §3). */
      rebalance: RebalancePreset;
      /** Every member, heads first, then adults and children, each by name. */
      members: MemberBalance[];
      /** The former members, in the order they left, the latest first. */
      former: FormerMemberBalance[];
      /**
       * Whether all of these together are 0, in whole points (ADR-0040 §2): not so where weeks were
       * settled by what was planned, or a head corrected one balance.
       */
      comeToZero: boolean;
      /** Whether the viewer may correct the members' balances: a head, once the household started. */
      mayCorrect: boolean;
    }
  | { ok: false; error: 'not-allowed' };

const roleOrder: Record<Role, number> = { head: 0, adult: 1, child: 2 };

/**
 * Every member's balance and its history, which every member of the household sees (ADR-0002 §6),
 * children included, and after them the former members' frozen ones (ADR-0005 §4, clarification),
 * all in whole points (ADR-0002 §6, clarification). The balance and each week's change are rounded
 * separately, so the weeks may not add up to it exactly. The history is what each settled week
 * changed the balance by, and the heads' corrections with who, what and why (§7), and nothing else:
 * what a member owed and did would tell their share and how hard they find their tasks, which stay
 * private (ADR-0018 §4, ADR-0003 §5), so neither is kept. It goes back to the household's first
 * settled week: the 3-month limit on detailed history is our hosted service's free plan's (ADR-0013
 * §3), which the core doesn't know about.
 */
export async function householdBalances(
  context: HouseholdContext,
): Promise<HouseholdBalancesResult> {
  if (!can(context.member, { action: 'household.view' })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    const { rebalance, firstWeek, calendar } = await planningOf(tx);
    const today = householdDate(context.clock.now(), calendar.timeZone);
    const people = await tx
      .select({ id: members.id, name: members.name, role: members.role })
      .from(members)
      .where(isCurrentMember);
    people.sort((a, b) => roleOrder[a.role] - roleOrder[b.role] || a.name.localeCompare(b.name));
    const former = await tx
      .select({
        id: members.id,
        name: shownName(),
        role: members.role,
        neverHadAccount: sql<boolean>`${isDeletableFormer}`,
      })
      .from(members)
      .where(isNotNull(members.leftAt))
      .orderBy(desc(members.leftAt), asc(members.id));
    const balances = await balancesOf(tx);
    const by = alias(members, 'by');
    const entries = await tx
      .select({
        id: ledgerEntries.id,
        member: ledgerEntries.memberId,
        change: ledgerEntries.change,
        at: ledgerEntries.at,
        start: plans.weekStart,
        end: plans.weekEnd,
        by: { id: by.id, name: shownName(by) },
        reason: ledgerEntries.reason,
      })
      .from(ledgerEntries)
      .leftJoin(plans, eq(plans.weekStart, ledgerEntries.week))
      .leftJoin(by, eq(by.id, ledgerEntries.correctedBy))
      .orderBy(desc(ledgerEntries.at), desc(ledgerEntries.id));
    // Newest first, a week by its end and a correction by its day, not by when a week was settled, as
    // nothing keeps weeks from being settled out of order. On the day a week ends, the next one's
    // first, a correction was made after it; those of one day stay in the order they were made.
    const dayOf = (entry: BalanceChange) => (entry.kind === 'settlement' ? entry.end : entry.day);
    const newestFirst = (a: BalanceChange, b: BalanceChange) =>
      Temporal.PlainDate.compare(dayOf(b), dayOf(a)) ||
      Number(a.kind === 'settlement') - Number(b.kind === 'settlement');
    const shown = ({ id, at, start, end, by, reason, ...entry }: (typeof entries)[number]) => {
      const change = wholePoints(entry.change);
      if (start !== null && end !== null) {
        return {
          kind: 'settlement' as const,
          start: Temporal.PlainDate.from(start),
          end: Temporal.PlainDate.from(end),
          change,
        };
      }
      if (!by || !reason) throw new Error('A correction without who or why.');
      const instant = Temporal.Instant.fromEpochMilliseconds(at.getTime());
      const day = householdDate(instant, calendar.timeZone);
      const when = pastDay(day, today, calendar);
      return { kind: 'correction' as const, id, day, when, by: named(by), reason, change };
    };
    const balanceOf = (id: string) => ({
      balance: wholePoints(balances.get(id) ?? 0),
      history: entries
        .filter((entry) => entry.member === id)
        .map(shown)
        .sort(newestFirst),
    });
    return {
      ok: true as const,
      rebalance,
      comeToZero: wholePoints([...balances.values()].reduce((a, b) => a + b, 0)) === 0,
      mayCorrect: firstWeek !== undefined && can(context.member, { action: 'ledger.correct' }),
      members: people.map(({ id, name }) => ({ id, name, ...balanceOf(id) })),
      // After the current members, frozen, each theirs alone (ADR-0005 §4, clarifications).
      former: former.map(({ neverHadAccount, role, ...member }) => {
        const profile = { id: member.id, role, hasAccount: false, twoFactor: false };
        const mayDelete = can(context.member, { action: 'profile.delete', member: profile });
        return {
          ...named(member),
          deletes: neverHadAccount && mayDelete ? member.id : null,
          ...balanceOf(member.id),
        };
      }),
    };
  });
}
