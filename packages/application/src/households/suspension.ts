import {
  accountDataHouseholds,
  accountHouseholds,
  accountSuspended,
  activityLog,
  assignments,
  awayPeriods,
  householdPaused,
  households,
  inHousehold,
  invitations,
  members,
  occurrences,
  plans,
  suspensions,
  type Transaction,
} from '@householdr/db';
import { householdDate, planWeek } from '@householdr/domain';
import { and, eq, gt, inArray, isNull, lte, max, ne, sql } from 'drizzle-orm';
import { closeOffersOf } from '../plans/close-offers';
import { removeBegunDrafts } from '../plans/draft-plan';
import { planningOf, type Planning } from '../plans/planning';
import type { Clock } from '../ports';
import { cancelDeletion } from './closing';
import { isCurrentMember } from './former-members';
import { accountsOnlyGuardedBy, profilesOnlyGuardedBy, type OnlyGuarded } from './guardians';
import { becomeAdult, becomeHead } from './head-proposals';
import { keepOpened } from './last-opened';
import { successors } from './succession';

// What suspending an account, and lifting that, does in its households (ADR-0018 §8,
// clarifications). Nothing says that a household is paused: it is while no adult in it has an account
// that isn't suspended (`householdPaused`), so it resumes by itself.

/** What a suspension did, or would do, in one household: ids only, for the operator. */
interface SuspensionEffect {
  household: string;
  /** The member who became its head, if someone did. */
  newHead: string | null;
  /** Whether nobody is left who can run it. */
  paused: boolean;
  /** The profiles of children who have no other guardian. */
  onlyGuardianOf: string[];
}

/** What a suspension did, or would do: ids only, for the operator. */
export interface Suspended {
  effects: SuspensionEffect[];
  /** The accounts of children who have no other guardian, without those with a profile above. */
  onlyGuardianOf: string[];
}

/**
 * Passes the head role on from suspended accounts, as a last head's leaving does (ADR-0018 §2, §8,
 * clarifications): while a head who isn't suspended remains, or an adult can take over, the
 * suspended heads become adult members. In a paused household nothing changes. Its caller holds the
 * planning lock.
 */
export async function passHeadRole(tx: Transaction, householdId: string, clock: Clock) {
  if (await householdPaused(tx, householdId)) return null;
  const heads = await tx
    .select({ id: members.id, suspended: accountSuspended(members.accountId) })
    .from(members)
    .where(and(eq(members.role, 'head'), isCurrentMember));
  let newHead: string | null = null;
  if (heads.every(({ suspended }) => suspended)) {
    const [next] = await successors(tx, { suspended: 'left out' });
    if (!next) throw new Error('A household that isn’t paused has nobody to head it.');
    await becomeHead(tx, next.id);
    // By the rule, so by nobody, and without saying why (ADR-0018 §8, clarification).
    await tx.insert(activityLog).values({
      householdId,
      at: new Date(clock.now().epochMilliseconds),
      action: 'member.succeeded',
      subjectId: next.id,
    });
    newHead = next.id;
  }
  for (const { id, suspended } of heads) if (suspended) await becomeAdult(tx, id);
  return newHead;
}

/**
 * What suspending `accountId`, which its caller did in `tx`, does in its households (ADR-0018 §8,
 * clarifications): a deletion of a household it heads is cancelled, the head role passes on, and the
 * open invitations of each household it headed or that is paused now stop working.
 */
export async function suspendInHouseholds(
  tx: Transaction,
  clock: Clock,
  accountId: string,
): Promise<Suspended> {
  const effects: SuspensionEffect[] = [];
  const profiles: OnlyGuarded[] = [];
  // Also those that are closed, or where it only guards a child: what it is in each counts once that
  // household is locked. In one order, so two suspensions never wait in a circle.
  for (const household of (await accountDataHouseholds(tx, accountId)).toSorted()) {
    const effect = await inHousehold(tx, household, async (inIt) => {
      // The planning lock, though a closed household may be deleted by now.
      const [its] = await inIt
        .select({ closedAt: households.closedAt })
        .from(households)
        .for('no key update');
      const alone = await profilesOnlyGuardedBy(inIt, accountId);
      profiles.push(...alone);
      const onlyGuardianOf = alone.map(({ id }) => id);
      const [self] = await inIt
        .select({ role: members.role })
        .from(members)
        .where(and(eq(members.accountId, accountId), isCurrentMember));
      if (self?.role === 'head') await inIt.delete(invitations);
      // The heads of a closed one stay as they are, who can restore it (ADR-0012 §6, clarification).
      if (!self || !its || its.closedAt) {
        if (onlyGuardianOf.length === 0) return null;
        return { household, newHead: null, paused: false, onlyGuardianOf };
      }
      // Only what a head does closes a household, so the others start again (ADR-0012 §6,
      // clarification).
      if (self.role === 'head') await cancelDeletion(inIt);
      const newHead = await passHeadRole(inIt, household, clock);
      const paused = await householdPaused(inIt, household);
      if (paused) await inIt.delete(invitations);
      return { household, newHead, paused, onlyGuardianOf };
    });
    if (effect) effects.push(effect);
  }
  const guarded = await accountsOnlyGuardedBy(tx, accountId, profiles);
  return { effects, onlyGuardianOf: guarded.map(({ id }) => id) };
}

/**
 * Makes `accountId` one that can run a household by `lift`, and lets its households go on (ADR-0018
 * §8, clarifications): one that was paused resumes, with this member as its head if its own is still
 * suspended. That is as its suspension is lifted, or as an adult whose account was still managed
 * makes it their own (ADR-0010 §7).
 */
export async function resumeInHouseholds(
  tx: Transaction,
  clock: Clock,
  accountId: string,
  lift: () => Promise<void>,
) {
  const itsOwn = (await accountHouseholds(tx, accountId)).toSorted();
  for (const id of itsOwn) await inHousehold(tx, id, (inIt) => endPause(inIt, id, clock));
  await lift();
  for (const id of itsOwn) await inHousehold(tx, id, (inIt) => passHeadRole(inIt, id, clock));
}

/**
 * Settles the time household `householdId` was paused, if it is, right before someone can run it
 * again: its days count as the household being away, so no balance changes for them (ADR-0018 §8,
 * clarifications; `countAsAway`, `releasePassed`), and its inactivity starts again (ADR-0012 §5,
 * clarification). It takes the planning lock, which its caller's change needs as well.
 */
export async function endPause(tx: Transaction, householdId: string, clock: Clock) {
  const planning = await planningOf(tx, { lock: true });
  if (!(await householdPaused(tx, householdId))) return;
  await keepOpened(tx, clock);
  if (!planning.firstWeek) return;
  const now = clock.now();
  const since = await pausedSince(tx);
  await countAsAway(tx, { householdId, planning, now }, since);
  await releasePassed(tx, { since, now });
}

/**
 * Counts the days from `since` to `now` in which nobody could open household `householdId`, as it was
 * paused or closed, as the household being away (ADR-0005 §5, ADR-0012 §6, clarification). A week
 * without a published plan isn't planned any more, and a draft of it goes. Its caller holds the
 * planning lock.
 */
export async function countAsAway(
  tx: Transaction,
  {
    householdId,
    planning,
    now,
  }: { householdId: string; planning: Planning; now: Temporal.Instant },
  since: Temporal.Instant,
) {
  const { calendar } = planning;
  const from = householdDate(since, calendar.timeZone);
  const today = householdDate(now, calendar.timeZone);
  const week = planWeek(today, calendar);
  const [published] = await tx
    .select({ id: plans.id })
    .from(plans)
    .where(and(eq(plans.weekStart, week.start.toString()), eq(plans.status, 'published')));
  const until = (published ? today : week.end).subtract({ days: 1 });
  if (Temporal.PlainDate.compare(from, until) <= 0) {
    await tx
      .insert(awayPeriods)
      .values({ householdId, firstDay: from.toString(), lastDay: until.toString() });
  }
  await removeBegunDrafts(tx, { planning, now });
}

/**
 * Makes what was still open at `since`, when the household was paused or closed, and whose time
 * passed by `now` nobody's, so nobody owes it, also if it closed as missed meanwhile, as when
 * someone left; what is open follows its on-miss policy (ADR-0018 §8, ADR-0012 §6, clarifications),
 * and the offers of it that wait for an answer close (ADR-0002 §5, clarification).
 * Its caller holds the planning lock.
 */
export async function releasePassed(
  tx: Transaction,
  { since, now }: { since: Temporal.Instant; now: Temporal.Instant },
) {
  const released = await tx
    .update(assignments)
    .set({
      memberId: null,
      cost: null,
      reason: null,
      unassignedCause: 'nobody eligible',
      version: sql`${assignments.version} + 1`,
    })
    .from(occurrences)
    .where(
      and(
        eq(occurrences.id, assignments.occurrenceId),
        inArray(occurrences.status, ['open', 'missed']),
        gt(assignments.windowEnd, asDate(since)),
        lte(assignments.windowEnd, asDate(now)),
      ),
    )
    .returning({ id: assignments.id });
  await closeOffersOf(
    tx,
    now,
    released.map(({ id }) => id),
  );
}

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

/**
 * Since when the household, which is paused, has nobody who can run it: when the last of its adults
 * was suspended, or the last one who wasn't left.
 */
export async function pausedSince(tx: Transaction): Promise<Temporal.Instant> {
  const [suspended] = await tx
    .select({ at: max(suspensions.suspendedAt) })
    .from(members)
    .innerJoin(suspensions, eq(suspensions.accountId, members.accountId))
    .where(and(isNull(suspensions.endedAt), ne(members.role, 'child')));
  const [left] = await tx
    .select({ at: max(members.leftAt) })
    .from(members)
    .where(ne(members.role, 'child'));
  if (!suspended?.at) throw new Error('A paused household without a suspended adult.');
  return Temporal.Instant.fromEpochMilliseconds(
    Math.max(suspended.at.getTime(), left?.at?.getTime() ?? 0),
  );
}
