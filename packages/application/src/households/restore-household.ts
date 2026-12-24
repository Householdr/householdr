import {
  accountDataHouseholds,
  accountSuspended,
  activityLog,
  households,
  inHousehold,
  members,
  type Transaction,
} from '@householdr/db';
import { householdDate } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import type { AccountContext } from '../notifications/preferences';
import { notifyDeletion } from '../notifications/notify';
import { planningOf } from '../plans/planning';
import type { Clock } from '../ports';
import { cancelDeletion, closingOf, deletedAt } from './closing';
import { isCurrentMember } from './former-members';
import { hasHeadPowers } from './sign-in-methods';
import { keepOpened } from './last-opened';
import { countAsAway, passHeadRole, releasePassed } from './suspension';

// For 14 days, the heads who agreed to delete a household can restore it (ADR-0012 §6,
// clarifications). Nobody opens a closed one, so this asks for the account, not for a member.

interface RestoringContext extends AccountContext {
  clock: Clock;
}

const householdId = v.pipe(v.string(), v.uuid());

/**
 * The head `account` is in the household, if they are one, with whether they agreed to delete it and
 * whether the account is suspended.
 */
async function headIn(tx: Transaction, account: string) {
  const [self] = await tx
    .select({
      id: members.id,
      agreed: members.agreedToDelete,
      suspended: accountSuspended(members.accountId),
    })
    .from(members)
    .where(and(eq(members.accountId, account), eq(members.role, 'head'), isCurrentMember));
  return self;
}

/** A closed household the account signed in can restore. */
export interface ClosedHousehold {
  id: string;
  name: string;
  /** The day it is deleted, in its own time zone. */
  deletedOn: Temporal.PlainDate;
}

/** Household `id` as a head who can restore it sees it; null to anyone else, and while it is open. */
async function closedFor({ db, clock, account }: RestoringContext, id: string) {
  return inHousehold(db, id, async (tx): Promise<ClosedHousehold | null> => {
    const closing = await closingOf(tx);
    if (!closing || !(await headIn(tx, account))?.agreed) return null;
    const [household] = await tx
      .select({ name: households.name, timeZone: households.timeZone })
      .from(households);
    if (!household) return null;
    return {
      id,
      name: household.name,
      deletedOn: householdDate(deletedAt(closing, clock.now()), household.timeZone),
    };
  });
}

/** The closed households the account signed in can restore, by name. */
export async function closedHouseholdsOf(context: RestoringContext): Promise<ClosedHousehold[]> {
  const ids = await accountDataHouseholds(context.db, context.account);
  const found = await Promise.all(ids.map((id) => closedFor(context, id)));
  return found
    .filter((household) => household !== null)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * Household `id`, if it is closed and the account signed in can restore it, and whether they can
 * now: a head acts with two factors, and not in the 7 days after a recovery with a code (ADR-0010
 * §3, ADR-0030 §2).
 */
export async function closedHouseholdOf(
  context: RestoringContext,
  id: unknown,
): Promise<(ClosedHousehold & { mayRestore: boolean }) | null> {
  const household = v.is(householdId, id) ? await closedFor(context, id) : null;
  return household && { ...household, mayRestore: await hasHeadPowers(context, context.account) };
}

type RestoreResult =
  | { ok: true }
  /** No closed household by that id they can restore: it may be deleted by now. */
  | { ok: false; error: 'not-found' }
  /** Only a head with two factors restores it (ADR-0010 §3, ADR-0030 §2). */
  | { ok: false; error: 'not-allowed' };

/**
 * Restores household `id`, as one of the heads who agreed to delete it (ADR-0012 §6,
 * clarifications). It opens again as it was, and the days since it closed count as the household
 * being away. The other heads are told (ADR-0014 §2). One restored already stays as it is (CODE-19).
 */
export async function restoreHousehold(
  context: RestoringContext,
  id: unknown,
): Promise<RestoreResult> {
  if (!v.is(householdId, id)) return { ok: false, error: 'not-found' };
  return inHousehold(context.db, id, async (tx): Promise<RestoreResult> => {
    if (!(await headIn(tx, context.account))) return { ok: false, error: 'not-found' };
    // The planning lock, though the household may be deleted by now.
    const [its] = await tx.select({ id: households.id }).from(households).for('no key update');
    if (!its) return { ok: false, error: 'not-found' };
    const planning = await planningOf(tx);
    const self = await headIn(tx, context.account);
    const closing = await closingOf(tx);
    if (self && !closing) return { ok: true };
    if (!self?.agreed || !closing) return { ok: false, error: 'not-found' };
    // As it is now that the household is locked: a suspension under way settles this one after it.
    if (
      self.suspended ||
      !(await hasHeadPowers({ db: tx, clock: context.clock }, context.account))
    ) {
      return { ok: false, error: 'not-allowed' };
    }
    const now = context.clock.now();
    await tx
      .update(households)
      .set({ closedAt: null, deletionStoppedAt: null, deletionStoodStill: 0 });
    await keepOpened(tx, context.clock);
    await cancelDeletion(tx);
    const closedAt = Temporal.Instant.fromEpochMilliseconds(closing.closedAt.getTime());
    if (planning.firstWeek) {
      // On the same day it goes on where it was, a draft of this week included.
      const [from, today] = [closedAt, now].map((at) =>
        householdDate(at, planning.calendar.timeZone).toString(),
      );
      if (from !== today) await countAsAway(tx, { householdId: id, planning, now }, closedAt);
      await releasePassed(tx, { since: closedAt, now });
    }
    // A head suspended meanwhile kept the role until now (ADR-0018 §8, clarifications).
    await passHeadRole(tx, id, context.clock);
    await tx.insert(activityLog).values({
      householdId: id,
      at: new Date(now.epochMilliseconds),
      actorId: self.id,
      action: 'deletion.restored',
    });
    await notifyDeletion(tx, 'deletion.restored', { householdId: id, at: now, actor: self.id });
    return { ok: true };
  });
}
