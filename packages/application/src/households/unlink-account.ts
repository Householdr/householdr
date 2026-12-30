import {
  accounts,
  households,
  inHousehold,
  invitations,
  members,
  ownAddress,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { can, type Member } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { asMember, profile } from '../availability/whose';
import { holdHousehold } from './actor';
import { endAccountLink } from './account-link';
import { consentAgeColumns } from './consent-age';
import { isCurrentMember } from './former-members';
import { countInvitation, isInvitable, makeInvitation, type InvitingContext } from './invitations';
import { whom, type RemovingContext } from './remove-member';

// A head ends the link between an account and a member's profile (ADR-0010 §5, §8; ADR-0030 §3): at
// once, or by inviting the person again, as another account accepts.

type NotUnlinkable =
  /** No member with an account by that id in the household now. */
  | { ok: false; error: 'not-found' }
  /** Only a head with two factors unlinks, and never a head's account (ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' };

/** The head's sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
type NotRecent = { ok: false; error: 'not-recent' };

/**
 * The member of `input` with their account, if head `actor` may unlink it, locked until the
 * transaction ends.
 */
async function unlinkable(tx: Transaction, actor: Member, input: unknown) {
  const parsed = v.safeParse(whom, input);
  const [row] = parsed.success
    ? await tx
        .select({ ...profile, name: members.name })
        .from(members)
        .where(and(eq(members.id, parsed.output.member), isCurrentMember))
        .for('update')
    : [];
  if (!row?.accountId) return { ok: false, error: 'not-found' } as const;
  if (!can(actor, { action: 'account.unlink', member: asMember(row) })) {
    return { ok: false, error: 'not-allowed' } as const;
  }
  return { ok: true, member: { ...row, accountId: row.accountId } } as const;
}

type AccountToUnlinkResult =
  | {
      ok: true;
      household: string;
      name: string;
      /**
       * The account's own name and address, as heads see them (ADR-0010 §5); no address of a
       * managed account, whose generated one is never shown (§7, clarification).
       */
      account: { name: string; email: string | null };
      /**
       * Whether they may be invited again: an adult, or a child from the consent age whose account is
       * their own (ADR-0010 §8, clarification).
       */
      invitable: boolean;
      /**
       * For a child with a managed account, how they get an account here again once it is unlinked: a
       * guardian approves a device, or from the consent age by a link (ADR-0010 §7, §9). Null for
       * anyone else.
       */
      managedChild: 'device' | 'link' | null;
      /** Until when a link to invite them again works, if there is one. */
      invitationExpiresAt: Temporal.Instant | null;
      /** Whether the head has to confirm it is them first (ADR-0010 §6). */
      confirm: boolean;
      /** Whether the activity log shows it: once the household has started (ADR-0018 §5). */
      logged: boolean;
    }
  | NotUnlinkable;

/** The member whose account a head may unlink, or whom they may invite again. */
export async function accountToUnlink(
  context: RemovingContext & Pick<InvitingContext, 'children'>,
  input: unknown,
): Promise<AccountToUnlinkResult> {
  return inHousehold(
    context.db,
    context.householdId,
    async (tx): Promise<AccountToUnlinkResult> => {
      const found = await unlinkable(tx, context.member, input);
      if (!found.ok) return found;
      const { member } = found;
      const [household] = await tx
        .select({ name: households.name, firstPlanWeek: households.firstPlanWeek })
        .from(households);
      const [account] = await tx
        .select({ name: accounts.name, email: ownAddress })
        .from(accounts)
        .where(eq(accounts.id, member.accountId));
      if (!household || !account) throw new Error('A member without their household or account.');
      const [invitation] = await tx
        .select({ expiresAt: invitations.expiresAt })
        .from(invitations)
        .where(eq(invitations.memberId, member.id));
      const expiresAt =
        invitation && Temporal.Instant.fromEpochMilliseconds(invitation.expiresAt.getTime());
      return {
        ok: true,
        household: household.name,
        name: member.name,
        account,
        ...(await waysBack(tx, context, member)),
        // A link that has expired is as good as none.
        invitationExpiresAt:
          expiresAt && Temporal.Instant.compare(expiresAt, context.clock.now()) > 0
            ? expiresAt
            : null,
        confirm: !context.recentSignIn,
        logged: household.firstPlanWeek !== null,
      };
    },
  );
}

type UnlinkAccountResult = { ok: true } | NotUnlinkable | NotRecent;

/**
 * A head unlinks a member's account from their profile, at once (ADR-0010 §5): the profile stays,
 * without an account, and what ends with the link is in `endAccountLink`.
 */
export async function unlinkAccount(
  context: RemovingContext & { queue: JobQueue },
  input: unknown,
): Promise<UnlinkAccountResult> {
  return inHousehold(context.db, context.householdId, async (tx): Promise<UnlinkAccountResult> => {
    // The household before the member's row, the order Start locks them in.
    const { planning, actor } = await holdHousehold(tx, context);
    const found = await unlinkable(tx, actor, input);
    if (!found.ok) return found;
    if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
    const { id: memberId, accountId } = found.member;
    await endAccountLink(
      tx,
      { ...context, planning },
      { memberId, accountId, by: context.member.id },
    );
    return { ok: true };
  });
}

/**
 * Whether `member` may be invited again (ADR-0010 §8, clarification). Not a child with a managed
 * account: a guardian approves a device for it instead, and `managedChild` says how that is once it
 * is unlinked. Nobody does that for an adult's, which was managed until they turned 18 (§7,
 * clarification).
 */
export async function waysBack(
  tx: Transaction,
  context: Pick<RemovingContext, 'clock'> & Pick<InvitingContext, 'children'>,
  member: { id: string },
): Promise<{ invitable: boolean; managedChild: 'device' | 'link' | null }> {
  const [row] = await tx
    .select({ role: members.role, managed: accounts.managed, ...consentAgeColumns })
    .from(members)
    .innerJoin(households, eq(households.id, members.householdId))
    .innerJoin(accounts, eq(accounts.id, members.accountId))
    .where(eq(members.id, member.id));
  const invitable = row !== undefined && isInvitable(context, row);
  if (!row?.managed || row.role !== 'child') return { invitable, managedChild: null };
  return { invitable: false, managedChild: invitable ? 'link' : 'device' };
}

type InviteAgainResult =
  /** The link's token, shown to the head once: only its hash is kept. */
  | { ok: true; token: string; expiresAt: Temporal.Instant }
  | NotUnlinkable
  | NotRecent
  /** The household's heads made 20 links within 24 hours: again later (ADR-0017 §5). */
  | { ok: false; error: 'later' };

/**
 * A head invites someone again who can't get back into their account (ADR-0010 §8): a link as any
 * other, which replaces the one before. Their account stays linked until another accepts it
 * (ADR-0030 §3).
 */
export async function inviteAgain(
  context: RemovingContext & InvitingContext,
  input: unknown,
): Promise<InviteAgainResult> {
  return inHousehold(context.db, context.householdId, async (tx): Promise<InviteAgainResult> => {
    const { actor } = await holdHousehold(tx, context);
    const found = await unlinkable(tx, actor, input);
    if (!found.ok) return found;
    if (!(await waysBack(tx, context, found.member)).invitable)
      return { ok: false, error: 'not-allowed' };
    if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
    if (!(await countInvitation(tx, context))) return { ok: false, error: 'later' };
    return {
      ok: true,
      ...(await makeInvitation(tx, context, found.member.id, {
        invitedAgainBy: context.member.id,
      })),
    };
  });
}
