import { inHousehold, ledgerEntries, members, plans, type Transaction } from '@householdr/db';
import { can, wholePoints, type RebalancePreset, type Role } from '@householdr/domain';
import { asc, desc, eq, isNotNull, lt, sql } from 'drizzle-orm';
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
 * positive when ahead of their fair portion; with `before`, of the plan weeks before that day only.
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
    .where(before === undefined ? undefined : lt(ledgerEntries.week, before.toString()))
    .groupBy(ledgerEntries.memberId);
  return new Map(rows.map((row) => [row.member, row.balance]));
}

/** A plan week a member's balance was settled for, and what that changed it by (ADR-0002 §1). */
export interface SettledWeek {
  /** Its first day, and the day after its last. */
  start: Temporal.PlainDate;
  end: Temporal.PlainDate;
  /** In whole points: what they did that week less what they owed. */
  change: number;
}

/** A member's balance and its history, as every member sees them (ADR-0002 §6). */
export interface MemberBalance {
  id: string;
  name: string;
  /** In whole points: positive is ahead of their fair portion, negative behind. */
  balance: number;
  /** What each settled week changed it by, newest first. */
  history: SettledWeek[];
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
    }
  | { ok: false; error: 'not-allowed' };

const roleOrder: Record<Role, number> = { head: 0, adult: 1, child: 2 };

/**
 * Every member's balance and its history, which every member of the household sees (ADR-0002 §6),
 * children included, and after them the former members' frozen ones (ADR-0005 §4, clarification),
 * all in whole points (ADR-0002 §6, clarification). The balance and each week's change are rounded
 * separately, so the weeks may not add up to it exactly. The history is what each settled week
 * changed the balance by, and nothing else: what a member owed and did would tell their share and
 * how hard they find their tasks, which stay private (ADR-0018 §4, ADR-0003 §5), so neither is
 * kept. It goes back to the household's first settled week: the 3-month limit on detailed history
 * is our hosted service's free plan's (ADR-0013 §3), which the core doesn't know about.
 */
export async function householdBalances(
  context: HouseholdContext,
): Promise<HouseholdBalancesResult> {
  if (!can(context.member, { action: 'household.view' })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    const { rebalance } = await planningOf(tx);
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
    const settled = await tx
      .select({
        member: ledgerEntries.memberId,
        start: plans.weekStart,
        end: plans.weekEnd,
        change: ledgerEntries.change,
      })
      .from(ledgerEntries)
      .innerJoin(plans, eq(plans.weekStart, ledgerEntries.week))
      .where(eq(ledgerEntries.kind, 'settlement'))
      .orderBy(desc(ledgerEntries.week));
    const balanceOf = (id: string) => ({
      balance: wholePoints(balances.get(id) ?? 0),
      history: settled
        .filter((entry) => entry.member === id)
        .map((entry) => ({
          start: Temporal.PlainDate.from(entry.start),
          end: Temporal.PlainDate.from(entry.end),
          change: wholePoints(entry.change),
        })),
    });
    return {
      ok: true as const,
      rebalance,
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
