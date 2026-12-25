import {
  accountDataHouseholds,
  accountHouseholds,
  accountGuardians,
  accounts,
  headProposals,
  householdPaused,
  households,
  inHousehold,
  invitations,
  members,
  ownAddress,
  profileGuardians,
  type Transaction,
} from '@householdr/db';
import {
  can,
  comingPlanTimes,
  householdDate,
  mayRemovePasskey,
  mayTurnOffTotp,
  planWeek,
  type Member,
  type Role,
} from '@householdr/domain';
import { and, eq, exists, isNull, or } from 'drizzle-orm';
import * as v from 'valibot';
import { planningOf, type Planning } from '../plans/planning';
import type { Clock } from '../ports';
import { hasTasks } from '../tasks/has-tasks';
import { headsOf } from './closing';
import type { HouseholdContext, HouseholdsContext } from './context';
import { isCurrentMember } from './former-members';
import { isInvitable, type InvitingChildren } from './invitations';
import { keepOpened, utcDay } from './last-opened';
import { hasHeadPowers, signInMethods } from './sign-in-methods';
import { isLastHead, successors } from './succession';

export type { HouseholdContext, HouseholdsContext } from './context';

const householdId = v.pipe(v.string(), v.uuid());

/** The member `accountId` is in household `id`, and the day that was last opened; null if it isn't. */
async function memberIn(
  context: HouseholdsContext & { clock: Clock },
  accountId: string,
  id: string,
): Promise<{ member: Member; lastOpenedOn: string } | null> {
  if (!v.is(householdId, id)) return null;
  // Nobody opens a closed household any more (ADR-0018 §2, clarification).
  const [found] = await inHousehold(context.db, id, (tx) =>
    tx
      .select({ id: members.id, role: members.role, lastOpenedOn: households.lastOpenedOn })
      .from(members)
      .innerJoin(households, eq(households.id, members.householdId))
      .where(and(eq(members.accountId, accountId), isNull(households.closedAt))),
  );
  if (!found) return null;
  const { lastOpenedOn, ...member } = found;
  const twoFactor = await hasHeadPowers(context, accountId);
  return { member: { ...member, hasAccount: true, twoFactor }, lastOpenedOn };
}

/**
 * The member the signed-in account is in household `id`, as permissions see them, or null if it is
 * none of its members: what the guard checks before anything in a household (ADR-0017 §2). Head
 * powers wait for two factors: a passkey, or a password with TOTP (ADR-0010 §3). For 7 days after a
 * recovery with a code they wait too, as without them (ADR-0030 §2).
 */
export async function membership(
  context: HouseholdsContext & { clock: Clock },
  accountId: string,
  id: string,
): Promise<Member | null> {
  return (await memberIn(context, accountId, id))?.member ?? null;
}

/**
 * What the guard finds for the signed-in account in household `id` (ADR-0017 §2): the member it is
 * there; `paused`, for a member of a household nobody can run, whose pages only say so; or null,
 * whether or not the household exists. With `opens`, a member who gets in opens it, and the day is
 * kept (ADR-0012 §2, clarification).
 */
export async function householdAccess(
  context: HouseholdsContext & { clock: Clock },
  accountId: string,
  id: string,
  { opens }: { opens: boolean },
): Promise<Member | 'paused' | null> {
  const found = await memberIn(context, accountId, id);
  if (!found) return null;
  const { member, lastOpenedOn } = found;
  // Its heads are suspended, so none of them gets here (ADR-0018 §8): only a child, or an adult
  // whose account is still managed (ADR-0010 §7).
  if (member.role !== 'head') {
    const paused = await inHousehold(context.db, id, (tx) => householdPaused(tx, id));
    if (paused) return 'paused';
  }
  if (opens && lastOpenedOn < utcDay(context.clock)) {
    await inHousehold(context.db, id, (tx) => keepOpened(tx, context.clock));
  }
  return member;
}

/** A household of the signed-in account, as the list of them shows it. */
export interface AccountHousehold {
  id: string;
  name: string;
  /** The account's role in it. */
  role: Role;
  /** Whether they are a head and it is in setup, which the start page resumes (ADR-0007 §2). */
  settingUp: boolean;
}

/**
 * The households the signed-in account is a member of, by name: found before one is set, then each
 * read under its own row-level security (ADR-0008 §9, clarification). An account only ever lists
 * its own.
 */
export async function accountHouseholdList(
  context: HouseholdsContext,
  accountId: string,
): Promise<AccountHousehold[]> {
  const ids = await accountHouseholds(context.db, accountId);
  const list = await Promise.all(
    ids.map((id) =>
      inHousehold(context.db, id, async (tx) => {
        const [household] = await tx
          .select({ name: households.name, firstPlanWeek: households.firstPlanWeek })
          .from(households);
        const [member] = await tx
          .select({ role: members.role })
          .from(members)
          .where(eq(members.accountId, accountId));
        if (!household || !member) throw new Error('A household without the account in it.');
        const settingUp = member.role === 'head' && household.firstPlanWeek === null;
        return { id, name: household.name, role: member.role, settingUp };
      }),
    ),
  );
  return list.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * Whether the account must keep two factors (ADR-0010 §3): it is a guardian of a child's account or
 * profile, or a head, in any household that isn't closed. Read in `tx`, so it needs no second
 * connection, and one household after another, as each is read under its own row-level security.
 */
async function keepsTwoFactors(tx: Transaction, accountId: string) {
  const guards = eq(accountGuardians.guardianId, accountId);
  if ((await tx.$count(accountGuardians, guards)) > 0) return true;
  for (const id of await accountDataHouseholds(tx, accountId)) {
    const [found] = await inHousehold(tx, id, (own) => {
      const asHead = own
        .select({ id: members.id })
        .from(members)
        .where(and(eq(members.accountId, accountId), eq(members.role, 'head')));
      const asGuardian = own
        .select({ id: profileGuardians.id })
        .from(profileGuardians)
        .where(eq(profileGuardians.accountId, accountId));
      return own
        .select({ id: households.id })
        .from(households)
        .where(and(isNull(households.closedAt), or(exists(asHead), exists(asGuardian))));
    });
    if (found) return true;
  }
  return false;
}

/**
 * Whether the account may turn TOTP off: a head or a guardian must keep two factors, so one without a
 * passkey is refused (ADR-0010 §3). It is all read in `tx`, the transaction that turns it off, once
 * it holds the account's row.
 */
export async function mayTurnOffTwoFactor(accountId: string, tx: Transaction): Promise<boolean> {
  const required = await keepsTwoFactors(tx, accountId);
  return mayTurnOffTotp(await signInMethods(tx, accountId), required);
}

/**
 * Whether the account may remove its passkey `passkeyId`: a head or a guardian must keep two
 * factors, so one left with neither another passkey nor a password with TOTP is refused (ADR-0010
 * §3, clarification). It is all read in `tx`, the transaction that removes it, once it holds the
 * account's row.
 */
export async function mayRemoveAccountPasskey(
  accountId: string,
  passkeyId: string,
  tx: Transaction,
): Promise<boolean> {
  const required = await keepsTwoFactors(tx, accountId);
  return mayRemovePasskey(await signInMethods(tx, accountId, passkeyId), required);
}

/** A member of the household, as the member viewing it sees them (ADR-0018 §3). */
export interface HouseholdMember {
  id: string;
  name: string;
  role: Role;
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

type ViewHouseholdResult =
  | {
      ok: true;
      name: string;
      members: HouseholdMember[];
      /** Whether the member viewing it may add members: a head with two factors (ADR-0001 §2). */
      mayAddMembers: boolean;
      /** Whether they may leave it on their own: anyone but a child (ADR-0010 §10, ADR-0018 §2). */
      mayLeave: boolean;
      /** Whether they may change the household's settings, which only heads do (ADR-0007 §2). */
      mayChangeSettings: boolean;
      /** Whether they may start it: a head, while it is in setup (ADR-0007 §2 step 7). */
      mayStart: boolean;
      /** Whether it has a task, which it needs to start (ADR-0007 §2, clarification). */
      hasTasks: boolean;
      /**
       * If the household's last head named them head as they left, and they haven't said yet
       * whether they take it on: whether they may decline it, which the only adult with an account
       * can't (ADR-0018 §2, clarification). Null otherwise.
       */
      namedHead: { mayDecline: boolean } | null;
      /**
       * If a head asks the member viewing it to become head: which proposal, who asks, and whether
       * that head steps down as they accept, which they can once they sign in with two factors
       * (ADR-0010 §3, clarification). Null otherwise.
       */
      askedAsHead: {
        proposal: string;
        by: string;
        stepsDown: boolean;
        needsTwoFactors: boolean;
      } | null;
      /**
       * For a head, once deleting the household has started: whether they agreed, and whether they
       * may confirm or cancel it (ADR-0012 §6, clarification). Null otherwise.
       */
      deletion: { agreed: boolean; mayAct: boolean } | null;
      /** Whether they may step down as head (ADR-0018 §4). */
      mayStepDown: boolean;
      /**
       * Whether they are a head who acts as head only once their account signs in with two factors,
       * and is asked to set them up (ADR-0010 §3, ADR-0018 §2).
       */
      needsTwoFactors: boolean;
      /**
       * Once it started on the week start day, until that first plan week begins: the week, and
       * when the heads see its draft and everyone its plan (ADR-0006 §2, ADR-0007 §3).
       */
      firstPlan: {
        week: Temporal.PlainDate;
        draftAt: Temporal.ZonedDateTime;
        publishAt: Temporal.ZonedDateTime;
      } | null;
    }
  | { ok: false; error: 'not-allowed' };

const roleOrder: Record<Role, number> = { head: 0, adult: 1, child: 2 };

/**
 * The household's name and its members, heads first, then adults and children, each by name
 * (ADR-0007 §1, ADR-0018 §3).
 */
export async function viewHousehold(
  context: HouseholdContext & InvitingChildren,
): Promise<ViewHouseholdResult> {
  if (!can(context.member, { action: 'household.view' }))
    return { ok: false, error: 'not-allowed' };
  return inHousehold(context.db, context.householdId, async (tx) => {
    const [household] = await tx
      .select({
        name: households.name,
        country: households.country,
        timeZone: households.timeZone,
      })
      .from(households);
    if (!household) throw new Error('The household of a member is gone.');
    const rows = await tx
      .select({
        id: members.id,
        name: members.name,
        role: members.role,
        birthDate: members.birthDate,
        accountId: members.accountId,
        accountName: accounts.name,
        email: ownAddress,
        invitationExpiresAt: invitations.expiresAt,
      })
      .from(members)
      .leftJoin(accounts, eq(accounts.id, members.accountId))
      .leftJoin(invitations, eq(invitations.memberId, members.id))
      .where(isCurrentMember);
    const mayInvite = can(context.member, { action: 'household.invite' });
    const now = context.clock.now();
    const proposals = await tx.select().from(headProposals);
    const list = rows.map((row): HouseholdMember => {
      const hasAccount = row.accountId !== null;
      const seen = { id: row.id, role: row.role, hasAccount, twoFactor: false };
      const mayPropose = can(context.member, { action: 'member.promote', member: seen });
      const proposal = proposals.find(({ memberId }) => memberId === row.id);
      const others = row.id !== context.member.id;
      const account =
        others && row.accountName !== null && row.email !== null
          ? can(context.member, { action: 'email.view', member: seen })
            ? { name: row.accountName, email: row.email }
            : null
          : null;
      const invitable = mayInvite && !hasAccount && isInvitable(context, { ...household, ...row });
      const expiresAt =
        invitable && row.invitationExpiresAt
          ? Temporal.Instant.fromEpochMilliseconds(row.invitationExpiresAt.getTime())
          : null;
      return {
        id: row.id,
        name: row.name,
        role: row.role,
        account,
        invitable,
        // A link that has expired is as good as none.
        invitationExpiresAt:
          expiresAt && Temporal.Instant.compare(expiresAt, now) > 0 ? expiresAt : null,
        proposable: mayPropose && !proposal,
        headProposal:
          mayPropose && proposal ? { id: proposal.id, stepsDown: proposal.stepsDown } : null,
        removable: can(context.member, { action: 'member.remove', member: seen }),
        unlinkable: can(context.member, { action: 'account.unlink', member: seen }),
        // Whoever may correct anything may correct the name.
        correctable: can(context.member, { action: 'profile.name', member: seen }),
      };
    });
    list.sort((a, b) => roleOrder[a.role] - roleOrder[b.role] || a.name.localeCompare(b.name));
    const mayChangeSettings = can(context.member, { action: 'household.settings' });
    const planning = await planningOf(tx);
    // Their role as it is now: answering the last head's naming may have just changed it.
    const [own] = await tx
      .select({ id: members.id, role: members.role, namedHead: members.namedHead })
      .from(members)
      .where(eq(members.id, context.member.id));
    const namedHead = own?.namedHead
      ? {
          mayDecline:
            !(await isLastHead(tx, own)) ||
            (await successors(tx, { suspended: 'left out' })).length > 0,
        }
      : null;
    const heads = await headsOf(tx);
    const head = heads.find(({ id }) => id === context.member.id);
    const asked = proposals.find(({ memberId }) => memberId === context.member.id);
    return {
      ok: true as const,
      name: household.name,
      members: list,
      mayAddMembers: mayInvite,
      mayLeave: can(context.member, { action: 'member.leave', member: context.member }),
      mayChangeSettings,
      // Starting is a setting of the household's, which only heads change (ADR-0007 §2).
      mayStart: mayChangeSettings && !planning.firstWeek,
      hasTasks: await hasTasks(tx),
      namedHead,
      askedAsHead: asked
        ? {
            proposal: asked.id,
            by: rows.find(({ id }) => id === asked.proposedBy)?.name ?? '',
            stepsDown: asked.stepsDown,
            needsTwoFactors: !context.member.twoFactor,
          }
        : null,
      deletion:
        head && heads.some(({ agreed }) => agreed)
          ? { agreed: head.agreed, mayAct: can(context.member, { action: 'household.delete' }) }
          : null,
      mayStepDown: own?.role === 'head',
      needsTwoFactors: own?.role === 'head' && !context.member.twoFactor,
      firstPlan: firstPlanOf(planning, context.clock.now()),
    };
  });
}

/**
 * The household's first plan, while its week is still to come at `now`: that week, and when the
 * scheduler drafts and publishes it (ADR-0006 §2, ADR-0007 §3). None in setup, nor once it began.
 */
function firstPlanOf({ calendar, timings, firstWeek }: Planning, now: Temporal.Instant) {
  const { timeZone } = calendar;
  if (!firstWeek || Temporal.PlainDate.compare(householdDate(now, timeZone), firstWeek) >= 0) {
    return null;
  }
  const times = comingPlanTimes(now, planWeek(firstWeek, calendar), calendar, timings);
  return {
    week: firstWeek,
    draftAt: times.draft.toZonedDateTimeISO(timeZone),
    publishAt: times.publish.toZonedDateTimeISO(timeZone),
  };
}
