import { headProposals, households, inHousehold, members } from '@householdr/db';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import { firstRounds } from '../burdens/first-round';
import { childrenToSignIn } from './child-devices';
import type { HouseholdContext } from './context';
import { profileToCorrect } from './correct-profile';
import { memberAsSeen, memberRows, type HouseholdMember } from './household-members';
import { onlyMemberOf } from './household-of-one';
import type { InvitingChildren } from './invitations';
import { accountsToLink } from './link-account';
import { whom } from './remove-member';
import { waysBack } from './unlink-account';

type Correction = Extract<Awaited<ReturnType<typeof profileToCorrect>>, { ok: true }>;

type ViewMemberResult =
  | {
      ok: true;
      /** The household's name. */
      household: string;
      member: HouseholdMember;
      /** Whether it is the page of the member acting. */
      own: boolean;
      /** The profile, with what of it they may correct (ADR-0012 §6), or null if nothing. */
      correction: Omit<Correction, 'ok' | 'household' | 'own' | 'deletable'> | null;
      /** Whether they may set when the member is usually here (ADR-0005 §2). */
      usualDays: boolean;
      /** Whether they may invite whose account they may unlink again (ADR-0010 §8). */
      invitableAgain: boolean;
      /** Whether they look after an account that can be linked to the profile (ADR-0010 §9). */
      accountToLink: boolean;
      /**
       * Whether they can set up the child's first device, or can't as the child has the consent age
       * and makes an account of their own (ADR-0010 §7, §9). Null if neither is theirs to do.
       */
      device: 'set-up' | 'consent-age' | null;
      /** For a child without an account, their first round of the comparison game (ADR-0007 §4). */
      firstRound: 'offered' | 'done' | null;
      /** Whether they may delete the profile: a head, one that never had an account (ADR-0012 §6). */
      deletable: boolean;
    }
  /** No such member in the household now. */
  | { ok: false; error: 'not-found' }
  /** Nothing on the member's page is theirs to do (ADR-0049 §6). */
  | { ok: false; error: 'not-allowed' };

/**
 * A member's page: all that the member acting may do for them (ADR-0049 §6). Each of these is
 * checked again when it is done.
 */
export async function viewMember(
  context: HouseholdContext & InvitingChildren,
  input: unknown,
): Promise<ViewMemberResult> {
  const parsed = v.safeParse(whom, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const id = parsed.output.member;
  const found = await inHousehold(context.db, context.householdId, async (tx) => {
    const [row] = await memberRows(tx, id);
    if (!row) return 'not-found' as const;
    const [household] = await tx
      .select({
        name: households.name,
        country: households.country,
        timeZone: households.timeZone,
      })
      .from(households);
    if (!household) throw new Error('The household of a member is gone.');
    const alone = (await onlyMemberOf(tx)) !== undefined;
    const proposals = await tx.select().from(headProposals).where(eq(headProposals.memberId, id));
    const { member, rights } = memberAsSeen(context, row, { ...household, alone }, proposals);
    if (!member.openable) return 'not-allowed' as const;
    const [self] = await tx
      .select({ account: members.accountId })
      .from(members)
      .where(eq(members.id, context.member.id));
    return {
      household: household.name,
      member,
      rights,
      hasAccount: row.accountId !== null,
      account: self?.account ?? null,
      invitableAgain: rights.unlink && (await waysBack(tx, context, member)).invitable,
    };
  });
  if (typeof found === 'string') return { ok: false, error: found };
  const { household, member, rights, hasAccount, account, invitableAgain } = found;
  const own = id === context.member.id;
  // A child without an account, for whom a head does the rest.
  const child = !own && member.role === 'child' && !hasAccount && rights.correct;
  return {
    ok: true,
    household,
    member,
    own,
    correction: rights.correct ? await correctionOf(context, id) : null,
    usualDays: rights.usualDays,
    invitableAgain,
    ...(child
      ? await forChild(context, id, account)
      : { accountToLink: false, device: null, firstRound: null }),
    deletable: rights.delete,
  };
}

/** What the member acting may correct of member `id`, if they still may. */
async function correctionOf(context: HouseholdContext, id: string) {
  const result = await profileToCorrect(context, { member: id });
  if (!result.ok) return null;
  const { profile, details, guarded, asked } = result;
  return { profile, details, guarded, asked };
}

/** What the head whose account is `account` may do for child `id`, who has none. */
async function forChild(
  context: HouseholdContext & InvitingChildren,
  id: string,
  account: string | null,
) {
  const round = (await firstRounds(context)).children.find(({ child }) => child === id);
  const firstRound = round ? (round.done ? ('done' as const) : ('offered' as const)) : null;
  // The rest is about accounts for children, which have a release flag (CODE-20).
  if (!context.children || account === null) {
    return { accountToLink: false, device: null, firstRound };
  }
  const linkable = await accountsToLink({ ...context, recentSignIn: false }, { member: id });
  const { profiles, ofAge } = await childrenToSignIn(context, account);
  const isThem = ({ member }: { member: string }) => member === id;
  const device = profiles.some(isThem)
    ? ('set-up' as const)
    : ofAge.some(isThem)
      ? ('consent-age' as const)
      : null;
  return { accountToLink: linkable.ok && linkable.children.length > 0, device, firstRound };
}
