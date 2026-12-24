import { createHash, randomBytes } from 'node:crypto';
import {
  accounts,
  countAllowed,
  householdPaused,
  households,
  inHousehold,
  invitationHousehold,
  invitations,
  members,
  profileGuardians,
  type Database,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { can, type Role } from '@householdr/domain';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { queueAccountEmail } from '../accounts/account-email';
import { planningOf } from '../plans/planning';
import type { Clock } from '../ports';
import { endAccountLink } from './account-link';
import { consentAgeColumns, hasConsentAge } from './consent-age';
import type { HouseholdContext } from './context';
import { isCurrentMember } from './former-members';
import { dropProfileRequests } from './guardians';
import { isHeadNow } from './head-proposals';
import { linkConsents } from './parental-consent';
import { endPause, passHeadRole } from './suspension';

/** How long an invitation link works (ADR-0010 §5). */
const linkLifetime = { hours: 7 * 24 } as const;

/** Whether children are invited too, from the consent age: it has a release flag (CODE-20). */
export interface InvitingChildren {
  children?: boolean;
}

/**
 * Whether a profile is one that heads invite: an adult's, or a child's from the consent age (ADR-0010
 * §1, §5).
 */
export const isInvitable = (
  { clock, children = false }: { clock: Clock } & InvitingChildren,
  profile: { role: Role } & Parameters<typeof hasConsentAge>[1],
): boolean =>
  profile.role === 'adult' ||
  (children && profile.role === 'child' && hasConsentAge(clock, profile));

/**
 * What opening or accepting an invitation needs, before any household is known: the database, or
 * the transaction that creates the account accepting it.
 */
export interface InvitationContext extends InvitingChildren {
  db: Database | Transaction;
  clock: Clock;
}

/** What accepting one needs besides: the queue, for the e-mail to an account it replaces. */
interface AcceptingContext extends InvitationContext {
  queue: JobQueue;
}

/** What a head making a link needs besides the household. */
export interface InvitingContext extends InvitingChildren {
  /** The keyed hash a count is kept under (ADR-0017 §5, clarification). */
  counterKey: (kind: 'invitations:day', household: string) => string;
}

/** The links the heads of one household make: 20 within 24 hours of the first (ADR-0017 §5). */
const invitationsAllowed = { max: 20, window: Temporal.Duration.from({ hours: 24 }) };

/**
 * Counts one more link of the household's heads in `tx`, or says that they are used up. Its
 * caller already holds the member's row, and makes the link right after, once nothing else can
 * refuse it: so the count is always locked last, and a link that isn't made isn't counted.
 */
export const countInvitation = (
  tx: Transaction,
  { householdId, clock, counterKey }: HouseholdContext & InvitingContext,
) =>
  countAllowed(
    tx,
    [{ key: counterKey('invitations:day', householdId), ...invitationsAllowed }],
    clock.now(),
  );

/** The hash of a link's token, which is all the database keeps of it (SEC-7). */
const hashOf = (token: string) => createHash('sha256').update(token).digest('base64url');

/** A token from a link: 32 random bytes in base64url, so 43 characters (CODE-12). */
const linkToken = v.pipe(v.string(), v.regex(/^[\w-]{43}$/));

/** Which profile a head invites, or whose link they revoke (CODE-12). */
const whom = v.object({ member: v.pipe(v.string(), v.uuid()) });

type InviteResult =
  /** The link's token, shown to the head once: only its hash is kept. */
  | { ok: true; token: string; expiresAt: Temporal.Instant }
  /** Only heads invite, once signed in with two factors (ADR-0001 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  /** No profile without an account by that id in the household, or a child's too young for one. */
  | { ok: false; error: 'not-found' }
  /** The household's heads made 20 links within 24 hours: again later (ADR-0017 §5). */
  | { ok: false; error: 'later' };

/**
 * Makes the invitation link of a profile without an account (ADR-0010 §5): random, single use, for 7
 * days, replacing any link the profile had. Children are invited only from the consent age (§1, §9).
 */
export async function invite(
  context: HouseholdContext & InvitingContext,
  input: unknown,
): Promise<InviteResult> {
  if (!can(context.member, { action: 'household.invite' })) {
    return { ok: false, error: 'not-allowed' };
  }
  const parsed = v.safeParse(whom, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const memberId = parsed.output.member;
  return inHousehold(context.db, context.householdId, async (tx) => {
    const [invitable] = await tx
      .select({ accountId: members.accountId, role: members.role, ...consentAgeColumns })
      .from(members)
      .innerJoin(households, eq(households.id, members.householdId))
      .where(and(eq(members.id, memberId), isCurrentMember))
      .for('update', { of: members });
    if (!invitable || invitable.accountId !== null || !isInvitable(context, invitable)) {
      return { ok: false, error: 'not-found' };
    }
    if (!(await countInvitation(tx, context))) return { ok: false, error: 'later' };
    return { ok: true, ...(await makeInvitation(tx, context, memberId)) };
  });
}

/** Who invites a person again whose profile has an account: a head, or the operator (ADR-0030 §3, §4). */
interface InvitedAgain {
  invitedAgainBy?: string | null;
  byOperator?: boolean;
}

/**
 * Makes the link of member `memberId`, whose row the caller holds, replacing any it had. With
 * `invitedAgainBy`, the head who invites the person again, accepting it ends the link of the account
 * the profile has (ADR-0030 §3).
 */
export async function makeInvitation(
  tx: Transaction,
  { householdId, clock }: Pick<HouseholdContext, 'householdId' | 'clock'>,
  memberId: string,
  { invitedAgainBy = null, byOperator = false }: InvitedAgain = {},
) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = clock.now().add(linkLifetime);
  const link = {
    tokenHash: hashOf(token),
    expiresAt: new Date(expiresAt.epochMilliseconds),
    invitedAgainBy,
    byOperator,
  };
  await tx
    .insert(invitations)
    .values({ memberId, householdId, ...link })
    .onConflictDoUpdate({ target: invitations.memberId, set: link });
  return { token, expiresAt };
}

type RevokeInvitationResult = { ok: true } | { ok: false; error: 'not-allowed' };

/** Revokes the link of a profile, if it has one: it no longer works (ADR-0010 §5). */
export async function revokeInvitation(
  context: HouseholdContext,
  input: unknown,
): Promise<RevokeInvitationResult> {
  if (!can(context.member, { action: 'household.invite' })) {
    return { ok: false, error: 'not-allowed' };
  }
  const parsed = v.safeParse(whom, input);
  if (parsed.success) {
    await inHousehold(context.db, context.householdId, (tx) =>
      tx.delete(invitations).where(eq(invitations.memberId, parsed.output.member)),
    );
  }
  return { ok: true };
}

/** An invitation as the person opening its link sees it. */
export interface OpenInvitation {
  /** The household's name. */
  household: string;
  /** The name of the profile the link joins. */
  profile: string;
  /** The household's country, which with a new account's language makes its culture (ADR-0016 §2). */
  country: string;
}

/** The household of a link's `token` and the token's hash, if the token has an invitation. */
async function findInvitation(context: InvitationContext, token: unknown) {
  if (!v.is(linkToken, token)) return null;
  const tokenHash = hashOf(token);
  const householdId = await invitationHousehold(context.db, tokenHash);
  if (!householdId) return null;
  return { householdId, tokenHash };
}

/**
 * The invitation of a link's `token`, if it still works: not used, revoked, replaced or expired
 * (ADR-0010 §5), nor for a child who is below the consent age by now (§9, clarification), nor held up
 * by whether its household is paused (ADR-0030 §4). Anyone holding the link may see what it invites
 * to.
 */
export async function openInvitation(
  context: InvitationContext,
  token: unknown,
): Promise<OpenInvitation | null> {
  const found = await findInvitation(context, token);
  if (!found) return null;
  const now = new Date(context.clock.now().epochMilliseconds);
  return inHousehold(context.db, found.householdId, async (tx) => {
    const [row] = await tx
      .select({
        household: households.name,
        profile: members.name,
        role: members.role,
        ...consentAgeColumns,
        expiresAt: invitations.expiresAt,
        byOperator: invitations.byOperator,
      })
      .from(invitations)
      .innerJoin(members, eq(members.id, invitations.memberId))
      .innerJoin(households, eq(households.id, invitations.householdId))
      .where(and(eq(invitations.tokenHash, found.tokenHash), isCurrentMember));
    if (!row || row.expiresAt <= now) return null;
    if ((await householdPaused(tx, found.householdId)) !== row.byOperator) return null;
    if (row.role === 'child' && !isInvitable(context, row)) return null;
    return { household: row.household, profile: row.profile, country: row.country };
  });
}

type AcceptInvitationResult =
  | { ok: true; householdId: string }
  /**
   * The link doesn't work any more: used, revoked, replaced or expired (ADR-0010 §5), the child
   * below the consent age by now (§9, clarification), or its household closed (ADR-0018 §2,
   * clarification).
   */
  | { ok: false; error: 'expired' }
  /** The account already has a profile in that household (§5). */
  | { ok: false; error: 'member' }
  /** A child's account, managed or their own, for a profile that is an adult's (§7, clarification). */
  | { ok: false; error: 'for-an-adult' }
  /** An adult's account, for a child's profile (§5, clarification). */
  | { ok: false; error: 'for-a-child' }
  /** A child's own account, whose birth date isn't the profile's (§5, clarification). */
  | { ok: false; error: 'birth-date' }
  /** The account's e-mail address isn't confirmed, which joining a household needs (§1). */
  | { ok: false; error: 'not-allowed' };

/**
 * Accepts the invitation of a link's `token` for the signed-in account `accountId`: links it to the
 * profile, which keeps its history, and uses up the link (ADR-0010 §5). If the person was invited
 * again, the link of the account the profile had ends (ADR-0030 §3). Whoever holds the link can
 * accept it; heads see who did.
 *
 * A child's profile is accepted by an account that is the child's own: a new one, which `created` says
 * was made for it and which gets the profile's birth date, or one with that same date. Its consent
 * records go with the account, and its guardians, who stay the profile's only, are each e-mailed
 * (ADR-0010 §5, §9, clarifications).
 */
export async function acceptInvitation(
  context: AcceptingContext,
  accountId: string,
  token: unknown,
  { created = false }: { created?: boolean } = {},
): Promise<AcceptInvitationResult> {
  const found = await findInvitation(context, token);
  if (!found) return { ok: false, error: 'expired' };
  return inHousehold(context.db, found.householdId, async (tx) => {
    // The household first, as leaving locks it: the last adult with an account either sees who
    // joins, or closes the household before anyone does (ADR-0018 §2, clarification).
    await planningOf(tx, { lock: true });
    const [open] = await tx
      .select({ id: households.id })
      .from(households)
      .where(isNull(households.closedAt));
    if (!open) return { ok: false, error: 'expired' } as const;
    const now = new Date(context.clock.now().epochMilliseconds);
    // Then the profile, before its invitation, as inviting it again does: the two would otherwise
    // wait for each other in a circle.
    const [invited] = await tx
      .select({ memberId: invitations.memberId })
      .from(invitations)
      .where(eq(invitations.tokenHash, found.tokenHash));
    if (!invited) return { ok: false, error: 'expired' } as const;
    const [profile] = await tx
      .select({
        id: members.id,
        role: members.role,
        accountId: members.accountId,
        ...consentAgeColumns,
      })
      .from(members)
      .innerJoin(households, eq(households.id, members.householdId))
      .where(and(eq(members.id, invited.memberId), isCurrentMember))
      .for('update', { of: members });
    // Read again once it is held, and locked, so that of two people accepting the same link at once
    // only one gets it.
    const [invitation] = await tx
      .select({
        expiresAt: invitations.expiresAt,
        invitedAgainBy: invitations.invitedAgainBy,
        byOperator: invitations.byOperator,
      })
      .from(invitations)
      .where(eq(invitations.tokenHash, found.tokenHash))
      .for('update');
    if (!invitation || invitation.expiresAt <= now) return { ok: false, error: 'expired' } as const;
    const [already] = await tx
      .select({ id: members.id })
      .from(members)
      .where(eq(members.accountId, accountId));
    if (already) return { ok: false, error: 'member' } as const;
    const { householdId } = found;
    const { byOperator } = invitation;
    // The operator's works only while the household is paused, and no other does then (ADR-0030 §4).
    if ((await householdPaused(tx, householdId)) !== byOperator) {
      return { ok: false, error: 'expired' } as const;
    }
    // A head's account is never replaced by a head (ADR-0018 §4), nor one nobody was invited again for.
    if (!profile || !(byOperator ? profile.role === 'head' : isInvitable(context, profile))) {
      return { ok: false, error: 'expired' } as const;
    }
    const { guardians, own } = await holdAccounts(tx, accountId, profile);
    // Before the address, which a managed account has none of to confirm.
    if (own.birthDate !== null && profile.birthDate === null) {
      return { ok: false, error: 'for-an-adult' } as const;
    }
    if (!own.verified) return { ok: false, error: 'not-allowed' } as const;
    if (!created && own.birthDate !== profile.birthDate) {
      const error = own.birthDate === null ? 'for-a-child' : 'birth-date';
      return { ok: false, error } as const;
    }
    if (byOperator) await endPause(tx, householdId, context.clock);
    if (profile.accountId !== null) {
      const by = invitation.invitedAgainBy;
      // Only a head ends a link, so whoever invited them again still is one; or the operator does.
      if (!byOperator && (by === null || !(await isHeadNow(tx, by)))) {
        return { ok: false, error: 'expired' } as const;
      }
      const { clock, queue } = context;
      const link = { memberId: profile.id, accountId: profile.accountId, by };
      await endAccountLink(tx, { householdId, clock, queue }, link);
    }
    await tx
      .update(members)
      .set({ accountId, hadAccount: true, version: sql`${members.version} + 1` })
      .where(eq(members.id, profile.id));
    await tx.delete(invitations).where(eq(invitations.memberId, profile.id));
    // From now on, the profile is theirs.
    await dropProfileRequests(tx, profile.id);
    if (profile.role === 'child') {
      if (created) {
        await tx
          .update(accounts)
          .set({ birthDate: profile.birthDate })
          .where(eq(accounts.id, accountId));
      }
      await linkConsents(tx, profile.id, accountId);
      for (const guardian of guardians) {
        await queueAccountEmail(tx, context.queue, guardian, 'child-took-over');
      }
    }
    // They are its head from now on; another suspended one no longer is (ADR-0018 §8).
    if (byOperator) await passHeadRole(tx, householdId, context.clock);
    return { ok: true, householdId } as const;
  });
}

/**
 * Holds the account accepting an invitation, the one it replaces, and those of the profile's
 * guardians, by id: none of them is deleted before the e-mails refer to them. Gives the guardians, and
 * what is asked of the account accepting: a confirmed address, and a birth date, which only a child's
 * has.
 */
async function holdAccounts(
  tx: Transaction,
  accountId: string,
  profile: { id: string; accountId: string | null },
) {
  const guarding = await tx
    .select({ id: profileGuardians.accountId })
    .from(profileGuardians)
    .where(eq(profileGuardians.memberId, profile.id));
  const guardians = guarding.map(({ id }) => id);
  const replaced = profile.accountId === null ? [] : [profile.accountId];
  const held = await tx
    .select({ id: accounts.id, verified: accounts.emailVerified, birthDate: accounts.birthDate })
    .from(accounts)
    .where(inArray(accounts.id, [accountId, ...replaced, ...guardians]))
    .orderBy(asc(accounts.id))
    .for('key share');
  const own = held.find(({ id }) => id === accountId);
  if (!own) throw new Error('The account accepting an invitation is gone.');
  return { guardians, own };
}
