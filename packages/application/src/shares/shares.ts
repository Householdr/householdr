import {
  atVersion,
  inHousehold,
  members,
  nextVersion,
  profileGuardians,
  taskConstraints,
  tasks,
  type Transaction,
} from '@householdr/db';
import { can, setShares, temporaryShareDays, type Constraint, type Role } from '@householdr/domain';
import { and, eq, inArray } from 'drizzle-orm';
import * as v from 'valibot';
import { changeLog } from '../households/change-log';
import { isCurrentMember } from '../households/former-members';
import type { HouseholdContext } from '../households/membership';
import { planningOf } from '../plans/planning';
import { byName, taskNameOf, type NamedTask } from '../tasks/task-name';
import { seen, shareColumns, sharesOf, thisWeek, type MemberShare } from './member-share';
import { keepShareChange } from './share-changes';

/** What a head set for a member on a task: always, never, or below its minimum age too theirs. */
interface MemberLimit {
  memberId: string;
  constraint: Constraint;
  task: NamedTask;
}

type HouseholdSharesResult =
  | {
      ok: true;
      /** Heads first, then adults and children, each by name. */
      shares: MemberShare[];
      /**
       * The reader's own constraints and those of the children they are a guardian of, by task;
       * nobody else's (ADR-0001 §3, ADR-0012 §3, clarifications).
       */
      limits: MemberLimit[];
      /** Whether the reader may change them, which only heads do (ADR-0001 §4). */
      mayChange: boolean;
      /** The days a new temporary share can cover, as `YYYY-MM-DD`. */
      temporaryDays: { earliest: string; latest: string };
    }
  | { ok: false; error: 'not-allowed' };

/** The members whose guardian the reader's account is, by id (ADR-0010 §1). */
async function guardedBy(tx: Transaction, reader: string): Promise<Set<string>> {
  const rows = await tx
    .select({ memberId: profileGuardians.memberId })
    .from(profileGuardians)
    .innerJoin(members, eq(members.accountId, profileGuardians.accountId))
    .where(eq(members.id, reader));
  return new Set(rows.map((row) => row.memberId));
}

/**
 * The shares the reader may see: their own, every member's for a head, and their own children's
 * for a guardian (ADR-0018 §4, ADR-0012 §3), as they stand this plan week.
 */
export async function householdShares(context: HouseholdContext): Promise<HouseholdSharesResult> {
  if (!can(context.member, { action: 'household.view' })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    const now = await thisWeek(tx, context);
    const rows = await tx.select(shareColumns).from(members).where(isCurrentMember);
    const guarded = await guardedBy(tx, context.member.id);
    const visible = rows.filter((row) =>
      can(context.member, {
        action: 'share.view',
        member: seen(row),
        guardian: guarded.has(row.id),
      }),
    );
    const shares = (await sharesOf(tx, visible, now)).sort(
      (a, b) => roleOrder[a.role] - roleOrder[b.role] || a.name.localeCompare(b.name),
    );
    const limited = rows.filter((row) =>
      can(context.member, {
        action: 'limits.view',
        member: seen(row),
        guardian: guarded.has(row.id),
      }),
    );
    const mayChange = rows.some((row) =>
      can(context.member, { action: 'share.edit', member: seen(row) }),
    );
    const { earliest, latest } = temporaryShareDays(now.today, now.calendar);
    return {
      ok: true as const,
      shares,
      limits: await limitsOf(
        tx,
        limited.map(({ id }) => id),
      ),
      mayChange,
      temporaryDays: { earliest: earliest.toString(), latest: latest.toString() },
    };
  });
}

/** The constraints of members `ids` on the household's tasks, by task. */
async function limitsOf(tx: Transaction, ids: string[]): Promise<MemberLimit[]> {
  const rows = await tx
    .select({
      memberId: taskConstraints.memberId,
      constraint: taskConstraints.constraint,
      id: tasks.id,
      name: tasks.name,
      template: tasks.template,
    })
    .from(taskConstraints)
    .innerJoin(tasks, eq(tasks.id, taskConstraints.taskId))
    .where(and(inArray(taskConstraints.memberId, ids), eq(tasks.removed, false)));
  return rows
    .map(({ memberId, constraint, id, ...row }) => ({
      memberId,
      constraint,
      task: { id, ...taskNameOf(row) },
    }))
    .toSorted((a, b) => byName(a.task, b.task));
}

const memberId = v.pipe(v.string(), v.uuid());

/** What changing a share sends (CODE-12): a whole percent, or none for the default. */
const changedShare = v.object({
  member: memberId,
  percent: v.nullable(
    v.pipe(v.number(), v.integer(), v.minValue(setShares.min), v.maxValue(setShares.max)),
  ),
  version: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

/** What changing a share sends, before it is checked. */
export interface ShareChange {
  member: unknown;
  percent: unknown;
  version: unknown;
}

type ChangeShareResult =
  | { ok: true; share: MemberShare }
  /** Only heads change shares, once signed in with two factors (ADR-0001 §4, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  | { ok: false; error: 'not-found' }
  | { ok: false; error: 'invalid' }
  /** Someone changed the member since the form was loaded, so nothing was saved (ADR-0019 §5). */
  | { ok: false; error: 'conflict'; current: MemberShare };

/**
 * Sets a member's share, or puts it back to the default by role and age (`percent: null`), by a
 * head (ADR-0001 §4), from the version they saw (ADR-0019 §5). Once the household has started, it
 * applies from the next unpublished plan, and the week it applies from is kept, so settling each
 * week uses that week's share (ADR-0002 §1, clarification). No reason is asked or kept (ADR-0012
 * §2). Once the household has started, the activity log shows that it changed, a head's own
 * included, never to what (ADR-0018 §4–§5); before, the start entry lists it (ADR-0007 §2).
 */
export async function changeShare(
  context: HouseholdContext,
  input: ShareChange,
): Promise<ChangeShareResult> {
  const id = input.member;
  if (!v.is(memberId, id)) return { ok: false, error: 'not-found' };
  return inHousehold(context.db, context.householdId, async (tx) => {
    const log = await changeLog(tx, context);
    const [row] = await tx
      .select(shareColumns)
      .from(members)
      .where(and(eq(members.id, id), isCurrentMember))
      .for('update');
    if (!row) return { ok: false as const, error: 'not-found' as const };
    if (!can(context.member, { action: 'share.edit', member: seen(row) })) {
      return { ok: false as const, error: 'not-allowed' as const };
    }
    const parsed = v.safeParse(changedShare, input);
    if (!parsed.success) return { ok: false as const, error: 'invalid' as const };
    const { percent, version } = parsed.output;
    const now = await thisWeek(tx, context);
    const shareNow = async (current: typeof row) => {
      const [share] = await sharesOf(tx, [current], now);
      if (!share) throw new Error('No share for a member.');
      return share;
    };
    if (row.version !== version) {
      return { ok: false as const, error: 'conflict' as const, current: await shareNow(row) };
    }
    if (row.sharePercent === percent) return { ok: true as const, share: await shareNow(row) };
    const [updated] = await tx
      .update(members)
      .set({ sharePercent: percent, version: nextVersion(members) })
      .where(atVersion(members, id, version))
      .returning(shareColumns);
    // The row is locked, so it is still at the version read.
    if (!updated) throw new Error('A locked member changed.');
    await keepShareChange(tx, await planningOf(tx), context.clock.now(), {
      householdId: context.householdId,
      memberId: id,
      previous: row.sharePercent,
      percent,
    });
    await log('share.changed', id);
    return { ok: true as const, share: await shareNow(updated) };
  });
}

const roleOrder: Record<Role, number> = { head: 0, adult: 1, child: 2 };
