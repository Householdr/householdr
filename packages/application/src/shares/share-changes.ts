import { ledgerEntries, members, plans, shareChanges, type Transaction } from '@householdr/db';
import {
  householdDate,
  planWeek,
  weekShare,
  type PlanWeek,
  type ShareBasis,
} from '@householdr/domain';
import { and, desc, eq, gt, inArray, lte, notExists, or, sql } from 'drizzle-orm';
import type { Planning } from '../plans/planning';

/**
 * The first plan week, from the one underway on, whose plan isn't published: the week a change to
 * a share applies from (ADR-0001 §4).
 */
async function nextUnpublishedWeek(
  tx: Transaction,
  planning: Planning,
  now: Temporal.Instant,
): Promise<PlanWeek> {
  const { calendar } = planning;
  let week = planWeek(householdDate(now, calendar.timeZone), calendar);
  for (;;) {
    const [published] = await tx
      .select({ id: plans.id })
      .from(plans)
      .where(and(eq(plans.weekStart, week.start.toString()), eq(plans.status, 'published')));
    if (!published) return week;
    week = planWeek(week.end, calendar);
  }
}

/**
 * Keeps that member `memberId`'s share is `percent` (none for the default) from the next unpublished
 * plan on, once the household has started, so settling a week uses the share of that week (ADR-0002
 * §1, clarification). The first change also keeps `previous`, the share before it, from the
 * household's first plan week. Before the start no plan is affected, so nothing is kept.
 */
export async function keepShareChange(
  tx: Transaction,
  planning: Planning,
  now: Temporal.Instant,
  change: {
    householdId: string;
    memberId: string;
    previous: number | null;
    percent: number | null;
  },
) {
  const { firstWeek } = planning;
  if (!firstWeek) return;
  const { householdId, memberId, previous, percent } = change;
  const from = (await nextUnpublishedWeek(tx, planning, now)).start;
  const [kept] = await tx
    .select({ id: shareChanges.id })
    .from(shareChanges)
    .where(eq(shareChanges.memberId, memberId))
    .limit(1);
  if (!kept && Temporal.PlainDate.compare(firstWeek, from) < 0) {
    await tx
      .insert(shareChanges)
      .values({ householdId, memberId, fromWeek: firstWeek.toString(), percent: previous });
  }
  await tx
    .insert(shareChanges)
    .values({ householdId, memberId, fromWeek: from.toString(), percent })
    .onConflictDoUpdate({
      target: [shareChanges.householdId, shareChanges.memberId, shareChanges.fromWeek],
      set: { percent },
    });
}

/**
 * Keeps the default share member `memberId` had by `basis`, their role and age before a head
 * corrected them, for every published plan week not settled yet: the new default applies from the
 * next unpublished plan, as any change to a share does (ADR-0001 §4), and settling a week uses the
 * share of that week (ADR-0002 §1, clarification). It is kept in whole percent, as every share is.
 * Weeks a head had set a share for stay as they are. Before the start nothing is kept. When their
 * profile is deleted (`ended`), no new default follows, and it is kept for a draft of now too.
 */
export async function keepDefaultShare(
  tx: Transaction,
  planning: Planning,
  now: Temporal.Instant,
  member: {
    householdId: string;
    memberId: string;
    basis: ShareBasis;
    set: number | null;
    ended?: boolean;
  },
) {
  if (planning.firstWeek === undefined) return;
  const { householdId, memberId, basis, set, ended = false } = member;
  const next = (await nextUnpublishedWeek(tx, planning, now)).start.toString();
  const open = await tx
    .select({ weekStart: plans.weekStart })
    .from(plans)
    .where(and(eq(plans.status, 'published'), notExists(settlement(tx))))
    .orderBy(plans.weekStart);
  // The member's changes, the latest first: the share of a week is the last one from it or before.
  const kept = await tx
    .select({ fromWeek: shareChanges.fromWeek, percent: shareChanges.percent })
    .from(shareChanges)
    .where(eq(shareChanges.memberId, memberId))
    .orderBy(desc(shareChanges.fromWeek));
  const defaults: { fromWeek: string; percent: number }[] = [];
  const weeks = open.map(({ weekStart }) => weekStart);
  if (ended && !weeks.includes(next)) weeks.push(next);
  for (const weekStart of weeks) {
    const change = kept.find(({ fromWeek }) => fromWeek <= weekStart);
    if ((change ? change.percent : set) !== null) continue;
    const start = Temporal.PlainDate.from(weekStart);
    const share = weekShare({ basis, temporary: [] }, start, planning.calendar);
    defaults.push({ fromWeek: weekStart, percent: Math.round(share * 100) });
  }
  if (defaults.length === 0) return;
  await tx
    .insert(shareChanges)
    .values(defaults.map((week) => ({ householdId, memberId, ...week })))
    .onConflictDoUpdate({
      target: [shareChanges.householdId, shareChanges.memberId, shareChanges.fromWeek],
      set: { percent: sql`excluded.percent` },
    });
  if (ended) return;
  // From then on, the share set now, or the default again.
  await tx
    .insert(shareChanges)
    .values({ householdId, memberId, fromWeek: next, percent: set })
    .onConflictDoNothing();
}

/** The settlement of a plan's week, if there is one. */
export const settlement = (tx: Transaction) =>
  tx
    .select({ id: ledgerEntries.id })
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.kind, 'settlement'), eq(ledgerEntries.week, plans.weekStart)));

/**
 * Deletes the shares kept for profiles without a name any more, deleted ones and former members whose
 * name went with their account (ADR-0012 §5, §6), which can tell a child's age, once
 * every week begun before they went is settled, or over without a published plan. A week that has
 * no plan at all yet doesn't hold them back, which is accepted: one drafted late, for a household
 * that missed its draft, counts the hours the profile was still there at an adult's share.
 */
export async function dropDeletedShares(
  tx: Transaction,
  { calendar }: Planning,
  now: Temporal.Instant,
) {
  const today = householdDate(now, calendar.timeZone).toString();
  const toSettle = tx
    .select({ id: plans.id })
    .from(plans)
    .where(
      and(
        sql`${plans.weekStart} <= (${members.leftAt} at time zone ${calendar.timeZone})::date`,
        or(eq(plans.status, 'published'), gt(plans.weekEnd, today)),
        notExists(settlement(tx)),
      ),
    );
  const done = tx
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.name, ''), notExists(toSettle)));
  await tx.delete(shareChanges).where(inArray(shareChanges.memberId, done));
}

/**
 * The share each member kept a change for had in plan week `week`, by member id: the last one from
 * that week or before (ADR-0002 §1, clarification). A member missing here has had the share set now
 * all along.
 */
export async function sharesInWeek(
  tx: Transaction,
  week: PlanWeek,
): Promise<Map<string, number | null>> {
  const rows = await tx
    .select({ memberId: shareChanges.memberId, percent: shareChanges.percent })
    .from(shareChanges)
    .where(lte(shareChanges.fromWeek, week.start.toString()))
    .orderBy(desc(shareChanges.fromWeek));
  const shares = new Map<string, number | null>();
  for (const row of rows) if (!shares.has(row.memberId)) shares.set(row.memberId, row.percent);
  return shares;
}
