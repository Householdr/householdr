import {
  accountDataHouseholds,
  atVersion,
  households,
  inHousehold,
  members,
  nextVersion,
  type Transaction,
} from '@householdr/db';
import { canForAccount, householdDate } from '@householdr/domain';
import { and, desc, eq, ne } from 'drizzle-orm';
import * as v from 'valibot';
import type { AccountContext } from '../notifications/preferences';

/** How a household's history shows someone who is no longer in it (ADR-0018 §2, clarification). */
const waysShown = ['former member', 'name'] as const;

/** A household the account has left or was removed from, as its own page lists it. */
export interface FormerHousehold {
  householdId: string;
  /** Their former membership: one for each time they left. */
  member: string;
  household: string;
  /** Whether it is closed, so nobody can open it any more, until it is deleted. */
  closed: boolean;
  /** The name they had there. */
  name: string;
  /** The day they left, in the household's time zone. */
  leftOn: string;
  shownAs: (typeof waysShown)[number];
  /** The version a change is made from (ADR-0019 §5). */
  version: number;
}

/** Whether the account signed in may see and change this: only its own (ADR-0018 §2). */
const isOwn = ({ account }: AccountContext) =>
  canForAccount({ account, twoFactor: false }, 'account.details', {
    id: account,
    managed: false,
    guardians: [],
  });

/** The account's former memberships in the household of `tx`, the last one first. */
async function formerIn(tx: Transaction, account: string): Promise<FormerHousehold[]> {
  const rows = await tx
    .select({
      householdId: households.id,
      member: members.id,
      household: households.name,
      closedAt: households.closedAt,
      timeZone: households.timeZone,
      name: members.name,
      leftAt: members.leftAt,
      showsName: members.showsName,
      version: members.version,
    })
    .from(members)
    .innerJoin(households, eq(households.id, members.householdId))
    .where(eq(members.formerAccountId, account))
    .orderBy(desc(members.leftAt), members.id);
  return rows.map(({ timeZone, closedAt, leftAt, showsName, ...row }) => {
    if (!leftAt) throw new Error('A former member who hasn’t left.');
    const left = Temporal.Instant.fromEpochMilliseconds(leftAt.getTime());
    return {
      ...row,
      closed: closedAt !== null,
      leftOn: householdDate(left, timeZone).toString(),
      shownAs: showsName ? 'name' : 'former member',
    };
  });
}

type FormerHouseholdsResult =
  { ok: true; households: FormerHousehold[] } | { ok: false; error: 'not-allowed' };

/**
 * The households the account has left or was removed from, by name, with how the history of each
 * shows the person (ADR-0018 §2, clarifications), until the household is deleted. Of a household it
 * gives nothing but its name and whether it is closed.
 */
export async function formerHouseholdsOf(context: AccountContext): Promise<FormerHouseholdsResult> {
  if (!isOwn(context)) return { ok: false, error: 'not-allowed' };
  const { db, account } = context;
  const found = [];
  for (const id of await accountDataHouseholds(db, account)) {
    found.push(...(await inHousehold(db, id, (tx) => formerIn(tx, account))));
  }
  // The sort is stable, so the last time they left a household stays first.
  return { ok: true, households: found.sort((a, b) => a.household.localeCompare(b.household)) };
}

/** Which former membership a change is about. */
const which = v.object({
  household: v.pipe(v.string(), v.uuid()),
  member: v.pipe(v.string(), v.uuid()),
});

/** What changing it sends (CODE-12): the choice, and the version the form was loaded with. */
const choice = v.object({
  shownAs: v.picklist(waysShown),
  version: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

type ChangeShownAsResult =
  | { ok: true }
  | { ok: false; error: 'not-allowed' }
  /** Not a household the account has left, or one that was deleted since. */
  | { ok: false; error: 'not-found' }
  /** Not a way to be shown. */
  | { ok: false; error: 'invalid' }
  /** Changed to the other from another device since the form was loaded, so nothing was (ADR-0019 §5). */
  | { ok: false; error: 'conflict'; current: FormerHousehold };

/**
 * Changes how the history of a household the account has left shows the person, as "Former member"
 * or under their name: the choice stays theirs after leaving or being removed (ADR-0018 §2,
 * clarifications). It is quiet: nothing is logged, and nobody in the household is told. Choosing what
 * is saved already changes nothing, whatever the version (CODE-19).
 */
export async function changeShownAs(
  context: AccountContext,
  input: unknown,
): Promise<ChangeShownAsResult> {
  if (!isOwn(context)) return { ok: false, error: 'not-allowed' };
  const about = v.safeParse(which, input);
  if (!about.success) return { ok: false, error: 'not-found' };
  const parsed = v.safeParse(choice, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { household, member } = about.output;
  const { shownAs, version } = parsed.output;
  const showsName = shownAs === 'name';
  return inHousehold(context.db, household, async (tx): Promise<ChangeShownAsResult> => {
    const changed = await tx
      .update(members)
      .set({ showsName, version: nextVersion(members) })
      .where(
        and(
          atVersion(members, member, version),
          eq(members.formerAccountId, context.account),
          ne(members.showsName, showsName),
        ),
      )
      .returning({ id: members.id });
    if (changed.length > 0) return { ok: true };
    const former = await formerIn(tx, context.account);
    const current = former.find((one) => one.member === member);
    if (!current) return { ok: false, error: 'not-found' };
    if (current.shownAs === shownAs) return { ok: true };
    return { ok: false, error: 'conflict', current };
  });
}
