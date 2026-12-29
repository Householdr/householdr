import {
  accounts,
  accountSuspended,
  households,
  inHousehold,
  members,
  profileGuardians,
  type Transaction,
} from '@householdr/db';
import { can } from '@householdr/domain';
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import * as v from 'valibot';
import { canForGuarded } from '../accounts/account';
import { guardiansOf, reportTooYoung } from '../accounts/take-over';
import { planningOf } from '../plans/planning';
import {
  giveAccount,
  managedChildrenInHouseholds,
  withoutAccount,
  type ChildOfHouseholds,
} from './child-devices';
import { guardiansWithASay } from './guardians';
import { whom, type RemovingContext } from './remove-member';

// A child's managed account in another household (ADR-0010 §9): a head there who guards the account
// links it to the child's profile.

/** The account of the head who acts, while they are one in a household that is open. */
async function headsAccount(tx: Transaction, { member }: Pick<RemovingContext, 'member'>) {
  if (!can(member, { action: 'household.invite' })) return null;
  const [head] = await tx
    .select({ account: members.accountId })
    .from(members)
    .innerJoin(households, eq(households.id, members.householdId))
    .where(and(eq(members.id, member.id), eq(members.role, 'head'), isNull(households.closedAt)));
  return head?.account ?? null;
}

type AccountsToLinkResult =
  | {
      ok: true;
      household: string;
      name: string;
      /** The managed accounts they guard that have no profile here, with the households they share. */
      children: ChildOfHouseholds[];
      /** Whether the head has to confirm it is them first (ADR-0010 §6). */
      confirm: boolean;
    }
  /** No child here now by that id, with a profile only. */
  | { ok: false; error: 'not-found' }
  /** Not a head with two factors. */
  | { ok: false; error: 'not-allowed' };

/**
 * The accounts a head may link to a child's profile, by name (ADR-0010 §9). Of the households a child
 * is in, it has only those the head is in too (ADR-0018 §6).
 */
export async function accountsToLink(
  context: RemovingContext,
  input: unknown,
): Promise<AccountsToLinkResult> {
  const parsed = v.safeParse(whom, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const found = await inHousehold(context.db, context.householdId, async (tx) => {
    const account = await headsAccount(tx, context);
    if (account === null) return 'not-allowed' as const;
    const [profile] = await tx
      .select({ name: members.name, household: households.name })
      .from(members)
      .innerJoin(households, eq(households.id, members.householdId))
      .where(and(eq(members.id, parsed.output.member), withoutAccount));
    if (!profile) return 'not-found' as const;
    const here = await tx
      .select({ account: members.accountId })
      .from(members)
      .where(isNotNull(members.accountId));
    return { ...profile, account, here: new Set(here.map((member) => member.account)) };
  });
  if (typeof found === 'string') return { ok: false, error: found };
  const { account, here, ...profile } = found;
  const children = await managedChildrenInHouseholds(context, account);
  return {
    ok: true,
    ...profile,
    children: children.filter(({ id }) => !here.has(id)),
    confirm: !context.recentSignIn,
  };
}

type LinkManagedAccountResult =
  | { ok: true }
  /** No child here now by that id, with a profile only. */
  | { ok: false; error: 'not-found' }
  /** Not a head with two factors who guards that managed account. */
  | { ok: false; error: 'not-allowed' }
  /** The sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' }
  /** The child's account is suspended (ADR-0018 §8). */
  | { ok: false; error: 'suspended' }
  /** The account has a profile here already. */
  | { ok: false; error: 'member' }
  /** The profile has another birth date than the account: one is corrected first (ADR-0010 §1). */
  | { ok: false; error: 'birth-date' }
  /**
   * Others with a say over the profile don't guard the account yet, and are invited to it first. By
   * name if they are a member here now, or else null.
   */
  | { ok: false; error: 'guardians'; guardians: (string | null)[] };

const linking = v.object({ ...whom.entries, child: v.pipe(v.string(), v.uuid()) });

/**
 * Links a child's managed account to their profile in another household (ADR-0010 §9, clarification):
 * by a head there who guards the account, once everyone with a say over the profile (ADR-0029) guards
 * it too. The profile keeps its name, guardians and consents, and the account's guardians guard it
 * from then on. Nobody is told, and the activity log doesn't show it.
 *
 * It locks the household, then the profile, and then the child's account and those of the guardians by
 * id, and reads everything again, so neither who guards the child nor the birth date changes meanwhile.
 */
export async function linkManagedAccount(
  context: RemovingContext,
  input: unknown,
): Promise<LinkManagedAccountResult> {
  const parsed = v.safeParse(linking, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const { member, child } = parsed.output;
  const { db, clock, householdId } = context;
  return inHousehold(db, householdId, async (tx): Promise<LinkManagedAccountResult> => {
    await planningOf(tx, { lock: true });
    const account = await headsAccount(tx, context);
    if (account === null) return { ok: false, error: 'not-allowed' };
    const [profile] = await tx
      .select({ birthDate: members.birthDate })
      .from(members)
      .where(and(eq(members.id, member), withoutAccount))
      .for('update');
    if (!profile) return { ok: false, error: 'not-found' };
    const withASay = await guardiansWithASay(tx, member);
    const theirs = [
      ...withASay.map((guardian) => guardian.account),
      ...(await guardiansOf(tx, child)),
    ];
    await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(inArray(accounts.id, [child, account, ...theirs]))
      .orderBy(asc(accounts.id))
      .for('no key update');
    if (!(await canForGuarded({ db: tx, clock }, account, 'account.link', child))) {
      return { ok: false, error: 'not-allowed' };
    }
    if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
    const [held] = await tx
      .select({ birthDate: accounts.birthDate, suspended: accountSuspended(accounts.id) })
      .from(accounts)
      .where(eq(accounts.id, child));
    if (held?.suspended) return { ok: false, error: 'suspended' };
    if ((await tx.$count(members, eq(members.accountId, child))) > 0) {
      return { ok: false, error: 'member' };
    }
    if (held?.birthDate !== profile.birthDate) return { ok: false, error: 'birth-date' };
    const guardians = await guardiansOf(tx, child);
    const missing = withASay.filter((guardian) => !guardians.includes(guardian.account));
    if (missing.length > 0) {
      return { ok: false, error: 'guardians', guardians: await namesHere(tx, missing) };
    }
    await giveAccount(tx, member, child);
    await tx
      .insert(profileGuardians)
      .values(guardians.map((accountId) => ({ householdId, memberId: member, accountId })))
      .onConflictDoNothing();
    // They may be taking it over, and not have the consent age here (ADR-0043 §5).
    await reportTooYoung(tx, clock, child);
    return { ok: true };
  });
}

/** The names of `guardians` who are a member of the household now, and null for each who isn't. */
async function namesHere(tx: Transaction, guardians: readonly { account: string }[]) {
  const ids = guardians.map(({ account }) => account);
  const here = await tx
    .select({ account: members.accountId, name: members.name })
    .from(members)
    .where(inArray(members.accountId, ids));
  return ids.map((id) => here.find(({ account }) => account === id)?.name ?? null);
}
