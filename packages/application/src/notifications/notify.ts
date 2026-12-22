import { members, notifications, type Transaction } from '@householdr/db';
import {
  gatheredAt,
  joinsChanges,
  netChanges,
  recipients,
  type Notifiable,
  type NotificationEvent,
} from '@householdr/domain';
import { and, desc, eq } from 'drizzle-orm';

/** A notification about a plan: what happened, to the plan of which week, and in which swap. */
interface PlanNotification {
  event: NotificationEvent;
  /** The first day of the plan's week. */
  week: Temporal.PlainDate;
  /** For a swap's notification, the swap. */
  swap?: string;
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
  { event, week, swap }: PlanNotification,
) {
  const told = recipients(event, await notifiable(tx), actor);
  if (told.length === 0) return;
  await tx.insert(notifications).values(
    told.map((memberId) => ({
      householdId,
      memberId,
      kind: event.kind,
      at: new Date(at.epochMilliseconds),
      week: week.toString(),
      swapId: swap ?? null,
      // Its push is due at once, and it may go in the next morning e-mail; the worker decides
      // whether, and when, each goes (ADR-0014 §5, §7).
      pushAfter: new Date(at.epochMilliseconds),
      emailAfter: new Date(at.epochMilliseconds),
    })),
  );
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
 * notification about that week gathers joins it, which counts the net change: one taken and given
 * back comes to nothing, and a notification that comes to nothing goes. Its push and e-mail are due
 * once the 5 minutes are over, so a head's several moves make one push. A later change makes a
 * notification of its own. `actor`'s own change only undoes one their gathering notification counts,
 * such as a task just given to them that they pass on: it is never news to them.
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
  const counted = actor !== undefined && changed.has(actor) ? [...told, actor] : told;
  for (const memberId of counted) {
    const theirs = changes.filter(({ member }) => member === memberId);
    const assignments = [...new Set(theirs.map(({ assignment }) => assignment))];
    const [open] = await tx
      .select({ id: notifications.id, at: notifications.at, changed: notifications.changed })
      .from(notifications)
      .where(
        and(
          eq(notifications.memberId, memberId),
          eq(notifications.kind, 'plan.changed'),
          eq(notifications.week, week.toString()),
        ),
      )
      .orderBy(desc(notifications.at))
      .limit(1);
    if (open && joinsChanges(Temporal.Instant.fromEpochMilliseconds(open.at.getTime()), at)) {
      const gathered = open.changed ?? [];
      const counts =
        memberId === actor ? assignments.filter((id) => gathered.includes(id)) : assignments;
      if (counts.length === 0) continue;
      const net = netChanges(gathered, counts);
      await (net.length === 0
        ? tx.delete(notifications).where(eq(notifications.id, open.id))
        : tx.update(notifications).set({ changed: net }).where(eq(notifications.id, open.id)));
      continue;
    }
    if (memberId === actor) continue;
    const due = new Date(gatheredAt(at).epochMilliseconds);
    await tx.insert(notifications).values({
      householdId,
      memberId,
      kind: 'plan.changed',
      at: new Date(at.epochMilliseconds),
      week: week.toString(),
      changed: assignments,
      pushAfter: due,
      emailAfter: due,
    });
  }
}

/** The household's members, as recipients sees them. */
async function notifiable(tx: Transaction): Promise<Notifiable[]> {
  const household = await tx
    .select({ id: members.id, role: members.role, accountId: members.accountId })
    .from(members);
  return household.map(({ id, role, accountId }) => ({ id, role, hasAccount: accountId !== null }));
}
