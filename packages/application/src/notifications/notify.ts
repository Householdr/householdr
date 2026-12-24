import {
  assignments,
  members,
  notifications,
  plans,
  profileGuardians,
  type Transaction,
} from '@householdr/db';
import {
  gatheredAt,
  joinsGathering,
  mayNeedSameDay,
  netChanges,
  recipients,
  type Notifiable,
  type NotificationEvent,
} from '@householdr/domain';
import { and, desc, eq, inArray, min } from 'drizzle-orm';
import { hasHeadPowers } from '../households/sign-in-methods';

/** A notification about a plan: what happened, to the plan of which week, and in which swap. */
interface PlanNotification {
  /**
   * Never one about a member, a membership, a guardianship, the household or approval, which have
   * no plan.
   */
  event: Exclude<
    NotificationEvent,
    {
      kind:
        | 'membership.ended'
        | 'guardianship.ended'
        | 'member.came-of-age'
        | 'deletion.started'
        | 'deletion.restored'
        | 'completion.waiting';
    }
  >;
  /** The first day of the plan's week. */
  week: Temporal.PlainDate;
  /** For a swap's notification, the swap. */
  swap?: string;
  /** For a change that may give members tasks, the assignments that it gave. */
  given?: readonly string[];
}

/** What a change gave one member: assignments, each with the version it left them at. */
type Given = Record<string, number>;

/**
 * What the change being notified gave each member, of the assignments `ids`, as they are now that
 * it is made: kept with its notification, so that what moves later, such as by a leave, is never
 * taken for it (ADR-0014 §2, clarification, ADR-0018 §8).
 */
async function givenBy(tx: Transaction, ids: readonly string[]): Promise<Map<string, Given>> {
  const each = new Map<string, Given>();
  if (ids.length === 0) return each;
  const rows = await tx
    .select({
      id: assignments.id,
      member: assignments.memberId,
      version: assignments.version,
    })
    .from(assignments)
    .where(inArray(assignments.id, [...ids]));
  for (const { id, member, version } of rows) {
    if (member !== null) each.set(member, { ...each.get(member), [id]: version });
  }
  return each;
}

/**
 * Writes the notifications of what happened inside `tx`, the transaction of the change that caused
 * it, so neither is ever without the other (ADR-0014 §7): one for each member it is for, never
 * `actor`, whose own action it was (§2, clarification).
 */
export async function notify(
  tx: Transaction,
  householdId: string,
  at: Temporal.Instant,
  actor: string | undefined,
  { event, week, swap, given = [] }: PlanNotification,
) {
  const told = recipients(event, await notifiable(tx), actor);
  if (told.length === 0) return;
  const gave = await givenBy(tx, given);
  await tx.insert(notifications).values(
    told.map((memberId) => ({
      householdId,
      memberId,
      kind: event.kind,
      at: new Date(at.epochMilliseconds),
      week: week.toString(),
      swapId: swap ?? null,
      given: gave.get(memberId) ?? null,
      // Its push is due at once, and it may go in the next morning e-mail; the worker decides
      // whether, and when, each goes (ADR-0014 §5, §7).
      pushAfter: new Date(at.epochMilliseconds),
      emailAfter: new Date(at.epochMilliseconds),
      // Unless it needs the same day, which the worker decides too (§5, clarification).
      sameDayAfter: mayNeedSameDay(event.kind) ? new Date(at.epochMilliseconds) : null,
    })),
  );
}

/**
 * Writes inside `tx` that member `member` is no longer in the household at `at`, as they left or
 * were removed (ADR-0014 §2, ADR-0018 §2, §8, clarifications): to the heads it has now, a head who
 * took the role as they left included, never `actor`, the head who removed them. It is in their
 * lists only, never pushed or e-mailed, and says only that the membership ended, never how. It
 * names the member as the household's history does when it is read, or "a former member" if their
 * profile, with nothing to keep, is gone already.
 */
export async function notifyMembershipEnded(
  tx: Transaction,
  { householdId, at, actor }: { householdId: string; at: Temporal.Instant; actor?: string },
  member: string,
) {
  const told = recipients({ kind: 'membership.ended' }, await notifiable(tx), actor);
  if (told.length === 0) return;
  const [kept] = await tx.select({ id: members.id }).from(members).where(eq(members.id, member));
  await tx.insert(notifications).values(
    told.map((memberId) => ({
      householdId,
      memberId,
      kind: 'membership.ended' as const,
      at: new Date(at.epochMilliseconds),
      subjectId: kept ? member : null,
      pushAfter: null,
      emailAfter: null,
    })),
  );
}

/**
 * Writes inside `tx` that child profile `member` became an adult's at `at`, which ends its
 * guardianship (ADR-0029): to its guardians in the household, never `actor`, the head who made the
 * change, and in their lists only (ADR-0014 §2, clarification). Its caller ends the guardianship
 * after.
 */
export async function notifyGuardianshipEnded(
  tx: Transaction,
  { householdId, at, actor }: { householdId: string; at: Temporal.Instant; actor: string },
  member: string,
) {
  const told = recipients(
    { kind: 'guardianship.ended', guardians: await guardiansOf(tx, member) },
    await notifiable(tx),
    actor,
  );
  if (told.length === 0) return;
  await tx.insert(notifications).values(
    told.map((memberId) => ({
      householdId,
      memberId,
      kind: 'guardianship.ended' as const,
      at: new Date(at.epochMilliseconds),
      subjectId: member,
      pushAfter: null,
      emailAfter: null,
    })),
  );
}

/**
 * Writes inside `tx` that `member` turned 18 at `at`, so is an adult now (ADR-0010 §7): to the heads,
 * and to the guardians in the household, whose guardianship of a profile ends with it (ADR-0029),
 * once each. A head's push is due at once, and it is e-mailed if they chose that; a guardian who
 * isn't a head has it in the list only (ADR-0014 §2, clarification). Its caller ends the
 * guardianship after.
 */
export async function notifyCameOfAge(
  tx: Transaction,
  { householdId, at }: { householdId: string; at: Temporal.Instant },
  member: string,
) {
  const household = await notifiable(tx);
  const heads = new Set(household.filter(({ role }) => role === 'head').map(({ id }) => id));
  const told = recipients(
    { kind: 'member.came-of-age', guardians: await guardiansOf(tx, member) },
    household,
    undefined,
  );
  if (told.length === 0) return;
  await tx.insert(notifications).values(
    told.map((memberId) => ({
      householdId,
      memberId,
      kind: 'member.came-of-age' as const,
      at: new Date(at.epochMilliseconds),
      subjectId: member,
      pushAfter: heads.has(memberId) ? new Date(at.epochMilliseconds) : null,
      emailAfter: heads.has(memberId) ? new Date(at.epochMilliseconds) : null,
    })),
  );
}

/** The members of the household who guard child profile `member`. */
async function guardiansOf(tx: Transaction, member: string): Promise<Set<string>> {
  const guardians = await tx
    .select({ id: members.id })
    .from(profileGuardians)
    .innerJoin(members, eq(members.accountId, profileGuardians.accountId))
    .where(eq(profileGuardians.memberId, member));
  return new Set(guardians.map(({ id }) => id));
}

/**
 * Writes inside `tx` that adult `member` was named head by the household's last head as they left at
 * `at`, or that a head proposed them (ADR-0014 §2, ADR-0018 §2, ADR-0010 §3, clarifications). The
 * household's page asks for their answer. Its push is due at once, with the e-mail fallback, as the
 * member chose. Whoever becomes head by the rule isn't asked, so isn't told.
 */
export async function notifyHeadRole(
  tx: Transaction,
  { householdId, at }: { householdId: string; at: Temporal.Instant },
  event: { kind: 'head.named' | 'head.proposed'; member: string },
) {
  const told = recipients(event, await notifiable(tx), undefined);
  if (told.length === 0) return;
  await tx.insert(notifications).values(
    told.map((memberId) => ({
      householdId,
      memberId,
      kind: event.kind,
      at: new Date(at.epochMilliseconds),
      pushAfter: new Date(at.epochMilliseconds),
      emailAfter: new Date(at.epochMilliseconds),
    })),
  );
}

/**
 * Writes inside `tx` that head `actor` started deleting the household at `at`, or restored it, to
 * its other heads (ADR-0012 §6, ADR-0014 §2). Its push is due at once and it is in their next
 * morning e-mail, whatever they chose.
 */
export async function notifyDeletion(
  tx: Transaction,
  kind: 'deletion.started' | 'deletion.restored',
  { householdId, at, actor }: { householdId: string; at: Temporal.Instant; actor: string },
) {
  const told = recipients({ kind }, await notifiable(tx), actor);
  if (told.length === 0) return;
  await tx.insert(notifications).values(
    told.map((memberId) => ({
      householdId,
      memberId,
      kind,
      at: new Date(at.epochMilliseconds),
      pushAfter: new Date(at.epochMilliseconds),
      emailAfter: new Date(at.epochMilliseconds),
    })),
  );
}

/**
 * Writes inside `tx` that something a child did waits for approval (ADR-0014 §2, ADR-0006 §4,
 * clarifications): to the heads who can approve it, whose account has a head's powers (ADR-0010 §3),
 * never `actor`, who logged it. What comes within an hour of a head's last such notification is
 * gathered in that one, whose push goes out when the hour is over. It says only that something
 * waits; the page it leads to shows what. `at` is the completion's own moment, by which
 * `closedQuestions` finds what a notification told of. Its caller holds the household's planning
 * lock, so two at the same moment make one.
 */
export async function notifyWaiting(
  tx: Transaction,
  { householdId, at, actor }: { householdId: string; at: Temporal.Instant; actor: string },
) {
  const told = recipients({ kind: 'completion.waiting' }, await notifiable(tx), actor);
  if (told.length === 0) return;
  const heads = await tx
    .select({ id: members.id, account: members.accountId })
    .from(members)
    .where(inArray(members.id, told));
  const due = new Date(gatheredAt('completion.waiting', at).epochMilliseconds);
  for (const { id, account } of heads) {
    if (account === null || !(await hasHeadPowers({ db: tx, clock: { now: () => at } }, account)))
      continue;
    const [last] = await tx
      .select({ at: notifications.at })
      .from(notifications)
      .where(and(eq(notifications.memberId, id), eq(notifications.kind, 'completion.waiting')))
      .orderBy(desc(notifications.at))
      .limit(1);
    const first = last && Temporal.Instant.fromEpochMilliseconds(last.at.getTime());
    if (first && joinsGathering('completion.waiting', first, at)) continue;
    await tx.insert(notifications).values({
      householdId,
      memberId: id,
      kind: 'completion.waiting',
      at: new Date(at.epochMilliseconds),
      pushAfter: due,
      emailAfter: due,
    });
  }
}

/** An assignment of a published plan that changed for a member: given to them, or taken off them. */
export interface PlanChange {
  member: string;
  assignment: string;
}

/**
 * Writes inside `tx` that the published plan of week `week` changed for the members of `changes`
 * at `at` (ADR-0014 §2, §4, clarifications): each with an account, never `actor`, is told how many
 * of their assignments changed, not why. A change within 5 minutes of the first change their
 * notification in the household gathers joins it, in whichever of its published plans it is, and
 * counts the net change: one taken and given back comes to nothing, and a notification that comes
 * to nothing goes. It links to the earliest week with a change. Its push and e-mail are due once the
 * 5 minutes are over, so a head's several moves make one push. A later change makes a notification
 * of its own. `actor`'s own change only undoes one their gathering notification counts, such as a
 * task just given to them that they pass on: it is never news to them. The gathering notification
 * is locked as it is read, so a change made at the same moment waits for it, and can't be lost.
 */
export async function notifyPlanChanged(
  tx: Transaction,
  householdId: string,
  at: Temporal.Instant,
  actor: string | undefined,
  { week, changes }: { week: Temporal.PlainDate; changes: readonly PlanChange[] },
) {
  const changed = new Set(changes.map(({ member }) => member));
  const told = recipients({ kind: 'plan.changed', changed }, await notifiable(tx), actor);
  // Each member's in the order of their ids, so two changes at the same moment, such as two heads
  // moving tasks to each other, lock in the same order and never deadlock (ADR-0019 §5).
  const counted = [...told, ...(actor !== undefined && changed.has(actor) ? [actor] : [])].sort(
    (a, b) => a.localeCompare(b),
  );
  const gave = await givenBy(
    tx,
    changes.map(({ assignment }) => assignment),
  );
  for (const memberId of counted) {
    const theirs = changes.filter(({ member }) => member === memberId);
    const ids = [...new Set(theirs.map(({ assignment }) => assignment))];
    const [open] = await tx
      .select({
        id: notifications.id,
        at: notifications.at,
        changed: notifications.changed,
        given: notifications.given,
      })
      .from(notifications)
      .where(and(eq(notifications.memberId, memberId), eq(notifications.kind, 'plan.changed')))
      .orderBy(desc(notifications.at))
      .limit(1)
      .for('update');
    const first = open && Temporal.Instant.fromEpochMilliseconds(open.at.getTime());
    if (first && joinsGathering('plan.changed', first, at)) {
      const gathered = open.changed ?? [];
      const counts = memberId === actor ? ids.filter((id) => gathered.includes(id)) : ids;
      if (counts.length === 0) continue;
      const net = netChanges(gathered, counts);
      if (net.length === 0) {
        await tx.delete(notifications).where(eq(notifications.id, open.id));
        continue;
      }
      const earliest = await earliestWeek(tx, net);
      // What it gave them, as this change leaves it: one of these taken off them isn't, any more.
      const before = Object.entries(open.given ?? {}).filter(([id]) => !counts.includes(id));
      const now = Object.entries(gave.get(memberId) ?? {}).filter(([id]) => counts.includes(id));
      const given = Object.fromEntries([...before, ...now].filter(([id]) => net.includes(id)));
      await tx
        .update(notifications)
        .set({ changed: net, given, ...(earliest === null ? {} : { week: earliest }) })
        .where(eq(notifications.id, open.id));
      continue;
    }
    if (memberId === actor) continue;
    const due = new Date(gatheredAt('plan.changed', at).epochMilliseconds);
    await tx.insert(notifications).values({
      householdId,
      memberId,
      kind: 'plan.changed',
      at: new Date(at.epochMilliseconds),
      week: week.toString(),
      changed: ids,
      given: gave.get(memberId) ?? null,
      pushAfter: due,
      emailAfter: due,
      sameDayAfter: due,
    });
  }
}

/** The first week of the plans that assignments `ids` are in, none if none of them is left. */
async function earliestWeek(tx: Transaction, ids: string[]) {
  const [row] = await tx
    .select({ week: min(plans.weekStart) })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .where(inArray(assignments.id, ids));
  return row?.week ?? null;
}

/** The household's members, as recipients sees them. */
async function notifiable(tx: Transaction): Promise<Notifiable[]> {
  const household = await tx
    .select({ id: members.id, role: members.role, accountId: members.accountId })
    .from(members);
  return household.map(({ id, role, accountId }) => ({ id, role, hasAccount: accountId !== null }));
}
