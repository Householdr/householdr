import {
  accountGuardians,
  accountHouseholds,
  accounts,
  households,
  inHousehold,
  invitations,
  members,
  parentalConsents,
  profileGuardians,
  type Transaction,
} from '@householdr/db';
import { can } from '@householdr/domain';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { planningOf } from '../plans/planning';
import type { Clock } from '../ports';
import { consentAgeColumns, hasConsentAge } from './consent-age';
import type { HouseholdsContext } from './context';
import { isCurrentMember } from './former-members';
import { dropProfileRequests } from './guardians';
import { linkConsents, type ConsentingContext } from './parental-consent';
import { hasHeadPowers } from './sign-in-methods';

/** The children whose devices an account may sign in (ADR-0010 §4, §7), by name. */
export interface ChildrenToSignIn {
  /** Those with a managed account it guards. */
  accounts: ChildOfHouseholds[];
  /** Those with only a profile, whose account the first approval makes (`setUpManagedAccount`). */
  profiles: ChildProfile[];
  /** Those with only a profile who have the consent age, so nobody makes an account for them (§9). */
  ofAge: ChildProfile[];
}

/** A child's managed account, with what tells it from another of the same name. */
export interface ChildOfHouseholds {
  id: string;
  name: string;
  /** The names of the households the child is in with the guardian, by name. */
  households: string[];
}

interface ChildProfile {
  household: string;
  householdName: string;
  member: string;
  name: string;
}

/** A child's profile without an account, which one can be made for. */
export const withoutAccount = and(
  eq(members.role, 'child'),
  isNull(members.accountId),
  isNotNull(members.birthDate),
  isCurrentMember,
);

/**
 * The children whose managed account `account` guards (ADR-0010 §9), by name, whether or not it may
 * act for them now, which waits for two factors (§3).
 */
export async function managedChildrenOf(
  { db }: Pick<HouseholdsContext, 'db'>,
  account: string,
): Promise<{ id: string; name: string }[]> {
  const children = await db
    .select({ id: accounts.id, name: accounts.name })
    .from(accountGuardians)
    .innerJoin(accounts, eq(accounts.id, accountGuardians.childId))
    .where(and(eq(accountGuardians.guardianId, account), accounts.managed));
  return children.sort(byName);
}

/**
 * The children `managedChildrenOf` gives, with the names of the households they are in together
 * with `account`. One it isn't in stays out (ADR-0010 §7, clarification).
 */
export async function managedChildrenInHouseholds(
  context: Pick<HouseholdsContext, 'db'>,
  account: string,
): Promise<ChildOfHouseholds[]> {
  const children = await managedChildrenOf(context, account);
  if (children.length === 0) return [];
  const ids = children.map(({ id }) => id);
  const found = await Promise.all(
    (await accountHouseholds(context.db, account)).map((household) =>
      inHousehold(context.db, household, (tx) =>
        tx
          .select({ child: members.accountId, name: households.name })
          .from(members)
          .innerJoin(households, eq(households.id, members.householdId))
          .where(and(inArray(members.accountId, ids), isCurrentMember)),
      ),
    ),
  );
  const shared = found.flat().sort(byName);
  return children.map((child) => ({
    ...child,
    households: shared.filter((row) => row.child === child.id).map(({ name }) => name),
  }));
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/**
 * The children `account` may sign a device in for: none without two factors, or for 7 days after a
 * recovery with a code (ADR-0010 §3, ADR-0030 §2).
 */
export async function childrenToSignIn(
  context: HouseholdsContext & { clock: Clock },
  account: string,
): Promise<ChildrenToSignIn> {
  if (!(await hasHeadPowers(context, account))) return { accounts: [], profiles: [], ofAge: [] };
  const guarded = await managedChildrenInHouseholds(context, account);
  const found = await Promise.all(
    (await accountHouseholds(context.db, account)).map((household) =>
      inHousehold(context.db, household, async (tx) => {
        if ((await headIn(tx, account)) === undefined) return [];
        const children = await tx
          .select({
            ...consentAgeColumns,
            household: members.householdId,
            householdName: households.name,
            member: members.id,
            name: members.name,
          })
          .from(members)
          .innerJoin(households, eq(households.id, members.householdId))
          .innerJoin(profileGuardians, eq(profileGuardians.memberId, members.id))
          .where(and(eq(profileGuardians.accountId, account), withoutAccount));
        return children.map(({ birthDate, country, timeZone, ...profile }) => ({
          profile,
          ofAge: hasConsentAge(context.clock, { birthDate, country, timeZone }),
        }));
      }),
    ),
  );
  const those = (ofAge: boolean) =>
    found
      .flat()
      .filter((child) => child.ofAge === ofAge)
      .map(({ profile }) => profile)
      .sort(byName);
  return { accounts: guarded, profiles: those(false), ofAge: those(true) };
}

/** The member `account` is a head as in the household of `tx`, unless that is closed. */
async function headIn(tx: Transaction, account: string) {
  const [head] = await tx
    .select({ id: members.id })
    .from(members)
    .innerJoin(households, eq(households.id, members.householdId))
    .where(
      and(eq(members.accountId, account), eq(members.role, 'head'), isNull(households.closedAt)),
    );
  return head?.id;
}

/** What making a child's managed account needs, besides the transaction it is part of. */
export interface ManagedAccountContext extends Pick<ConsentingContext, 'clock' | 'consentText'> {
  /** The account of the guardian who does it, and its culture, which the child's starts with. */
  guardian: { account: string; culture: string };
}

/**
 * Makes the managed account of a child who has only a profile, as part of `tx`, which approves the
 * child's first device (ADR-0010 §7): by a guardian of the profile who is a head of its household and
 * consents, for a child below the consent age (§9). The profile's guardians guard the account too,
 * and its consent records move to it, with this new consent. The household is locked first, then the
 * profile, then the guardians' accounts by id, so of two guardians at once only one makes it.
 */
export async function setUpManagedAccount(
  tx: Transaction,
  { clock, consentText, guardian }: ManagedAccountContext,
  { household, member }: { household: string; member: string },
): Promise<{ ok: true; accountId: string } | { ok: false; error: 'not-allowed' }> {
  const refused = { ok: false, error: 'not-allowed' } as const;
  return inHousehold(tx, household, async (own) => {
    // Also what tells that there is such a household to lock.
    if ((await headIn(own, guardian.account)) === undefined) return refused;
    await planningOf(own, { lock: true });
    // Read again, now that nobody's role changes any more.
    const head = await headIn(own, guardian.account);
    if (head === undefined) return refused;
    const twoFactor = await hasHeadPowers({ db: own, clock }, guardian.account);
    const actor = { id: head, role: 'head', hasAccount: true, twoFactor } as const;
    if (!can(actor, { action: 'household.invite' })) return refused;
    const [child] = await own
      .select({ name: members.name, ...consentAgeColumns })
      .from(members)
      .innerJoin(households, eq(households.id, members.householdId))
      .where(and(eq(members.id, member), withoutAccount))
      .for('update', { of: members });
    if (!child || hasConsentAge(clock, child)) return refused;
    const guards = await own
      .select({ account: profileGuardians.accountId })
      .from(profileGuardians)
      .where(eq(profileGuardians.memberId, member));
    const guarding = guards.map(({ account }) => account);
    if (!guarding.includes(guardian.account)) return refused;
    // Held, so none of them is deleted before the child's account refers to them.
    const guardians = await own
      .select({ id: accounts.id })
      .from(accounts)
      .where(inArray(accounts.id, guarding))
      .orderBy(asc(accounts.id))
      .for('key share');
    const accountId = crypto.randomUUID();
    await own.insert(accounts).values({
      id: accountId,
      name: child.name,
      // One that can't get mail, and is never shown (§7, clarification).
      email: `${accountId}@managed.invalid`,
      culture: guardian.culture,
      managed: true,
      birthDate: child.birthDate,
    });
    await own
      .insert(accountGuardians)
      .values(guardians.map(({ id }) => ({ childId: accountId, guardianId: id })));
    await own.insert(parentalConsents).values({
      householdId: household,
      memberId: member,
      givenBy: guardian.account,
      givenAt: new Date(clock.now().epochMilliseconds),
      text: consentText.text,
      language: consentText.language,
    });
    await linkConsents(own, member, accountId);
    await giveAccount(own, member, accountId);
    return { ok: true, accountId } as const;
  });
}

/**
 * Links managed account `accountId` to child profile `member`, which its caller holds: a new one, or
 * the one the child has in another household (ADR-0010 §9).
 */
export async function giveAccount(tx: Transaction, member: string, accountId: string) {
  await tx
    .update(members)
    .set({ accountId, hadAccount: true, version: sql`${members.version} + 1` })
    .where(eq(members.id, member));
  // One made while the household's country let the child be invited (§9).
  await tx.delete(invitations).where(eq(invitations.memberId, member));
  // From now on, it is the account they decide about.
  await dropProfileRequests(tx, member);
}
