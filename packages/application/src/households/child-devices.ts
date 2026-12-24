import {
  accountGuardians,
  accountHouseholds,
  accounts,
  households,
  inHousehold,
  members,
  parentalConsents,
  profileGuardians,
  type Transaction,
} from '@householdr/db';
import { can } from '@householdr/domain';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { planningOf } from '../plans/planning';
import type { Clock } from '../ports';
import type { HouseholdsContext } from './context';
import { isCurrentMember } from './former-members';
import type { ConsentingContext } from './parental-consent';
import { hasHeadPowers } from './sign-in-methods';

/** The children whose devices an account may sign in (ADR-0010 §4, §7), by name. */
export interface ChildrenToSignIn {
  /** Those with a managed account it guards. */
  accounts: { id: string; name: string }[];
  /** Those with only a profile, whose account the first approval makes (`setUpManagedAccount`). */
  profiles: { household: string; householdName: string; member: string; name: string }[];
}

/** A child's profile without an account, which one can be made for. */
const withoutAccount = and(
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

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/**
 * The children `account` may sign a device in for: none without two factors, or for 7 days after a
 * recovery with a code (ADR-0010 §3, ADR-0030 §2).
 */
export async function childrenToSignIn(
  context: HouseholdsContext & { clock: Clock },
  account: string,
): Promise<ChildrenToSignIn> {
  if (!(await hasHeadPowers(context, account))) return { accounts: [], profiles: [] };
  const guarded = await managedChildrenOf(context, account);
  const profiles = await Promise.all(
    (await accountHouseholds(context.db, account)).map((household) =>
      inHousehold(context.db, household, async (tx) => {
        if ((await headIn(tx, account)) === undefined) return [];
        return tx
          .select({
            household: members.householdId,
            householdName: households.name,
            member: members.id,
            name: members.name,
          })
          .from(members)
          .innerJoin(households, eq(households.id, members.householdId))
          .innerJoin(profileGuardians, eq(profileGuardians.memberId, members.id))
          .where(and(eq(profileGuardians.accountId, account), withoutAccount));
      }),
    ),
  );
  return { accounts: guarded, profiles: profiles.flat().sort(byName) };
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
 * consents (§9). The profile's guardians and consent records move to the account, with this new
 * consent. The household is locked first, then the profile, then the guardians' accounts by id, so
 * of two guardians at once only one makes it.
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
      .select({ name: members.name, birthDate: members.birthDate })
      .from(members)
      .where(and(eq(members.id, member), withoutAccount))
      .for('update');
    if (!child) return refused;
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
    await own.delete(profileGuardians).where(eq(profileGuardians.memberId, member));
    await own.insert(parentalConsents).values({
      householdId: household,
      memberId: member,
      givenBy: guardian.account,
      givenAt: new Date(clock.now().epochMilliseconds),
      text: consentText.text,
      language: consentText.language,
    });
    await own
      .update(parentalConsents)
      .set({ childAccountId: accountId })
      .where(eq(parentalConsents.memberId, member));
    await own
      .update(members)
      .set({ accountId, hadAccount: true, version: sql`${members.version} + 1` })
      .where(eq(members.id, member));
    return { ok: true, accountId } as const;
  });
}
