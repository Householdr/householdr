import {
  accountGuardians,
  accounts,
  accountSuspended,
  activityLog,
  guardianRequests,
  members,
  profileGuardians,
  type Database,
  type Transaction,
} from '@householdr/db';
import { isAdultOn } from '@householdr/domain';
import { and, asc, eq, gte, isNull, ne, not, notExists, or, sql } from 'drizzle-orm';
import { alias, union } from 'drizzle-orm/pg-core';

/**
 * The members of the household whose guardian member `guardian`'s account is, by id: of a child's
 * profile, or of the account a child has (ADR-0010 §9, clarification).
 */
export async function childrenGuardedBy(tx: Transaction, guardian: string): Promise<Set<string>> {
  const child = alias(members, 'child');
  const rows = await union(
    tx
      .select({ id: profileGuardians.memberId })
      .from(profileGuardians)
      .innerJoin(members, eq(members.accountId, profileGuardians.accountId))
      .where(eq(members.id, guardian)),
    tx
      .select({ id: child.id })
      .from(child)
      .innerJoin(accountGuardians, eq(accountGuardians.childId, child.accountId))
      .innerJoin(members, eq(members.accountId, accountGuardians.guardianId))
      .where(eq(members.id, guardian)),
  );
  return new Set(rows.map(({ id }) => id));
}

/** The members of the household who guard child profile `member`. */
export async function guardiansOf(tx: Transaction, member: string): Promise<Set<string>> {
  const guardians = await tx
    .select({ id: members.id })
    .from(profileGuardians)
    .innerJoin(members, eq(members.accountId, profileGuardians.accountId))
    .where(eq(profileGuardians.memberId, member));
  return new Set(guardians.map(({ id }) => id));
}

/**
 * The children without an account whose swap offers member `guardian` may answer on `today` as their
 * guardian, by id (ADR-0047 §1): read as it is now, so the right is gone the moment they step down as
 * guardian, leave the household or are suspended, or the child turns 18 or gets an account.
 */
export async function childrenAnsweredFor(
  tx: Transaction,
  guardian: string,
  today: Temporal.PlainDate,
): Promise<Set<string>> {
  const child = alias(members, 'child');
  const rows = await tx
    .select({ id: child.id, birthDate: child.birthDate })
    .from(profileGuardians)
    .innerJoin(child, eq(child.id, profileGuardians.memberId))
    .innerJoin(members, eq(members.accountId, profileGuardians.accountId))
    .where(
      and(
        eq(members.id, guardian),
        eq(child.role, 'child'),
        isNull(child.accountId),
        not(accountSuspended(members.accountId)),
      ),
    );
  return new Set(
    rows
      // The job that makes them an adult may still have to run.
      .filter(
        ({ birthDate }) => !birthDate || !isAdultOn(Temporal.PlainDate.from(birthDate), today),
      )
      .map(({ id }) => id),
  );
}

/**
 * The guardians of child profile `child` who have a say in changes to it (ADR-0029), by account, with
 * the member each is or was here last: every guardian has, except one who left the household
 * themself. Their last membership tells: they left if it ended and the activity log doesn't show that
 * a head removed them (ADR-0018 §5), or unlinked an account since, other than this child's, which the
 * log doesn't say whose it was. One without a membership here, now or before, keeps their say, as
 * does one whose account a head unlinked.
 */
export async function guardiansWithASay(
  tx: Transaction,
  child: string,
): Promise<{ account: string; member: string | null }[]> {
  const memberships = await tx
    .select({
      account: profileGuardians.accountId,
      member: members.id,
      leftAt: members.leftAt,
      removal: activityLog.id,
    })
    .from(profileGuardians)
    .leftJoin(
      members,
      or(
        eq(members.accountId, profileGuardians.accountId),
        eq(members.formerAccountId, profileGuardians.accountId),
      ),
    )
    .leftJoin(
      activityLog,
      or(
        and(eq(activityLog.subjectId, members.id), eq(activityLog.action, 'member.removed')),
        and(
          eq(activityLog.action, 'account.unlinked'),
          gte(activityLog.at, members.leftAt),
          sql`${activityLog.subjectId} is distinct from ${child}`,
        ),
      ),
    )
    .where(eq(profileGuardians.memberId, child))
    .orderBy(sql`${members.leftAt} asc nulls last`);
  // The one they have now comes last, or else the one that ended last.
  const last = new Map(memberships.map((membership) => [membership.account, membership]));
  return [...last.values()].filter(({ leftAt, removal }) => leftAt === null || removal !== null);
}

/**
 * The accounts of the guardians of `child` with a say in changes to it, other than member `actor`;
 * all of them when nobody knows any more which member that was, null.
 */
export const othersWithASay = async (
  tx: Transaction,
  { child, actor }: { child: string; actor: string | null },
): Promise<string[]> =>
  (await guardiansWithASay(tx, child))
    .filter(({ member }) => actor === null || member !== actor)
    .map(({ account }) => account);

/** Whether another guardian of child profile `child` than member `actor` has a say in changes to it. */
export const anotherGuardianHasASay = async (
  tx: Transaction,
  about: { child: string; actor: string | null },
): Promise<boolean> => (await othersWithASay(tx, about)).length > 0;

/** Ends what is asked about profile `member`, once it isn't there to decide about any more. */
export const dropProfileRequests = (tx: Transaction, member: string) =>
  tx.delete(guardianRequests).where(eq(guardianRequests.memberId, member));

/**
 * Whether child profile `child`, or its account `account`, has a guardian among the members of its
 * household now: once the account is gone, only they can act as one there (ADR-0010 §10,
 * clarification).
 */
export async function hasGuardianHere(
  tx: Transaction,
  child: string,
  account: string,
): Promise<boolean> {
  const [ofProfile] = await tx
    .select({ id: members.id })
    .from(profileGuardians)
    .innerJoin(members, eq(members.accountId, profileGuardians.accountId))
    .where(eq(profileGuardians.memberId, child))
    .limit(1);
  return ofProfile !== undefined || (await accountGuardiansHere(tx, account)).length > 0;
}

/** The guardians of child's account `account` who are members of the household of `tx`, by id. */
const accountGuardiansHere = (tx: Transaction, account: string) =>
  tx
    .select({ accountId: accountGuardians.guardianId, householdId: members.householdId })
    .from(accountGuardians)
    .innerJoin(members, eq(members.accountId, accountGuardians.guardianId))
    .where(eq(accountGuardians.childId, account))
    .orderBy(accountGuardians.guardianId);

/**
 * Makes the guardians of `account`, which is about to be deleted, guard its child profile `child` too
 * where they are a member of its household, so that they still do afterwards (ADR-0010 §10). Its
 * caller holds the account, so its guardians stay the same.
 */
export async function keepGuardians(tx: Transaction, child: string, account: string) {
  const here = await accountGuardiansHere(tx, account);
  if (here.length === 0) return;
  await tx
    .insert(profileGuardians)
    .values(here.map((guardian) => ({ ...guardian, memberId: child })))
    .onConflictDoNothing();
}

/** A child's profile that one account alone guards. */
export interface OnlyGuarded {
  id: string;
  name: string;
  /** The account the child has, or had while they were in the household. */
  account: string | null;
}

/** The children's profiles in the household of `tx` that only `account` guards, by name. */
export async function profilesOnlyGuardedBy(
  tx: Transaction,
  account: string,
): Promise<OnlyGuarded[]> {
  const others = alias(profileGuardians, 'others');
  const another = tx
    .select({ id: others.id })
    .from(others)
    .where(and(eq(others.memberId, profileGuardians.memberId), ne(others.accountId, account)));
  return tx
    .select({
      id: members.id,
      name: members.name,
      account: sql<string | null>`coalesce(${members.accountId}, ${members.formerAccountId})`,
    })
    .from(profileGuardians)
    .innerJoin(members, eq(members.id, profileGuardians.memberId))
    .where(and(eq(profileGuardians.accountId, account), notExists(another)))
    .orderBy(asc(members.name), asc(members.id));
}

/**
 * The children's accounts that only `account` guards (ADR-0010 §9), by name, without those of
 * `profiles`, which it guards alone too: each child counts once.
 */
export async function accountsOnlyGuardedBy(
  db: Database | Transaction,
  account: string,
  profiles: readonly OnlyGuarded[],
): Promise<{ id: string; name: string }[]> {
  const others = alias(accountGuardians, 'others');
  const another = db
    .select({ id: others.guardianId })
    .from(others)
    .where(and(eq(others.childId, accountGuardians.childId), ne(others.guardianId, account)));
  const alone = await db
    .select({ id: accounts.id, name: accounts.name })
    .from(accountGuardians)
    .innerJoin(accounts, eq(accounts.id, accountGuardians.childId))
    .where(and(eq(accountGuardians.guardianId, account), notExists(another)))
    .orderBy(asc(accounts.name), asc(accounts.id));
  const counted = new Set(profiles.map((profile) => profile.account));
  return alone.filter(({ id }) => !counted.has(id));
}
