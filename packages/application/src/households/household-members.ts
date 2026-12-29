import {
  accounts,
  invitations,
  members,
  ownAddress,
  type headProposals,
  type Transaction,
} from '@householdr/db';
import { can, type Member, type Role } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import { asMember, profile } from '../availability/whose';
import type { HouseholdContext } from './context';
import { mayDelete } from './delete-profile';
import { isCurrentMember } from './former-members';
import { isInvitable, type InvitingChildren } from './invitations';

// The members of a household as one of them sees them, and what that one may do for each: the list on
// the household's page and a member's own page both ask here, so they never disagree (ADR-0049 §6).

/** A member of the household, as the member viewing it sees them (ADR-0018 §3). */
export interface HouseholdMember {
  id: string;
  name: string;
  role: Role;
  /** Whether the viewer may do anything on the member's page: without it, nothing leads there. */
  openable: boolean;
  /**
   * The account that accepted the profile's invitation, which heads see (ADR-0010 §1, §5,
   * clarification; ADR-0012 §3); null for the viewer themselves and for everyone else, and for a
   * child's managed account, which accepted none and whose address is never shown (§7).
   */
  account: { name: string; email: string } | null;
  /**
   * Whether the viewer may invite the profile: a head, for one without an account, a child's only
   * from the consent age (§1, §5).
   */
  invitable: boolean;
  /** When the profile's invitation link stops working, if it has one the viewer may see. */
  invitationExpiresAt: Temporal.Instant | null;
  /** Whether the viewer may remove them: a head, for anyone but a head (ADR-0018 §4). */
  removable: boolean;
  /** Whether the viewer may unlink their account, or invite them again (ADR-0010 §5, §8). */
  unlinkable: boolean;
  /** Whether the viewer may correct anything of their profile (ADR-0012 §6). */
  correctable: boolean;
  /** Whether the viewer may propose them as head: a head, for an adult not yet asked (§3). */
  proposable: boolean;
  /**
   * The proposal that waits for their answer, and whether the head who made it steps down as they
   * accept; only heads see it here (§3, clarification).
   */
  headProposal: { id: string; stepsDown: boolean } | null;
}

/** What `memberRights` needs of a member. */
interface Profile {
  id: string;
  role: Role;
  accountId: string | null;
  hadAccount: boolean;
  birthDate: string | null;
}

/** What `memberRights` needs of the household. */
interface Place {
  country: string;
  timeZone: string;
  /** Whether it is a household of one, which has no weekly patterns (ADR-0036 §2). */
  alone: boolean;
}

/**
 * What `context.member` may do for member `row` on that member's page (ADR-0049 §6). All else there
 * is a head's too, for a child without an account, whose name they may correct as well.
 */
function memberRights(
  context: Pick<HouseholdContext, 'member' | 'clock'> & InvitingChildren,
  row: Profile,
  { alone, ...place }: Place,
) {
  const actor: Member = context.member;
  const member = asMember(row);
  return {
    // Whoever may correct anything may correct the name.
    correct: can(actor, { action: 'profile.name', member }),
    usualDays: !alone && can(actor, { action: 'availability.manage', member }),
    invite:
      can(actor, { action: 'household.invite' }) &&
      !member.hasAccount &&
      isInvitable(context, { ...place, ...row }),
    promote: can(actor, { action: 'member.promote', member }),
    unlink: can(actor, { action: 'account.unlink', member }),
    remove: can(actor, { action: 'member.remove', member }),
    delete: mayDelete(actor, row),
  };
}

/** The household's current members, or only `id`, with what `memberAsSeen` needs. */
export const memberRows = (tx: Transaction, id?: string) =>
  tx
    .select({
      ...profile,
      name: members.name,
      birthDate: members.birthDate,
      hadAccount: members.hadAccount,
      accountName: accounts.name,
      email: ownAddress,
      invitationExpiresAt: invitations.expiresAt,
    })
    .from(members)
    .leftJoin(accounts, eq(accounts.id, members.accountId))
    .leftJoin(invitations, eq(invitations.memberId, members.id))
    .where(and(isCurrentMember, id === undefined ? undefined : eq(members.id, id)));

type MemberRow = Awaited<ReturnType<typeof memberRows>>[number];

/** Member `row` as `context.member` sees them, and what they may do for them. */
export function memberAsSeen(
  context: Pick<HouseholdContext, 'member' | 'clock'> & InvitingChildren,
  row: MemberRow,
  place: Place,
  proposals: readonly (typeof headProposals.$inferSelect)[],
) {
  const rights = memberRights(context, row, place);
  const proposal = proposals.find(({ memberId }) => memberId === row.id);
  const seesAccount =
    row.id !== context.member.id &&
    can(context.member, { action: 'email.view', member: asMember(row) });
  const expiresAt =
    rights.invite && row.invitationExpiresAt
      ? Temporal.Instant.fromEpochMilliseconds(row.invitationExpiresAt.getTime())
      : null;
  const member: HouseholdMember = {
    id: row.id,
    name: row.name,
    role: row.role,
    openable: Object.values(rights).some(Boolean),
    account:
      seesAccount && row.accountName !== null && row.email !== null
        ? { name: row.accountName, email: row.email }
        : null,
    invitable: rights.invite,
    // A link that has expired is as good as none.
    invitationExpiresAt:
      expiresAt && Temporal.Instant.compare(expiresAt, context.clock.now()) > 0 ? expiresAt : null,
    removable: rights.remove,
    unlinkable: rights.unlink,
    correctable: rights.correct,
    proposable: rights.promote && !proposal,
    headProposal:
      rights.promote && proposal ? { id: proposal.id, stepsDown: proposal.stepsDown } : null,
  };
  return { member, rights };
}
