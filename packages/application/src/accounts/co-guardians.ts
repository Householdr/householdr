import {
  accountDataHouseholds,
  accountGuardians,
  accounts,
  accountSuspended,
  countAllowed,
  guardianInvitations,
  households,
  inHousehold,
  members,
  profileGuardians,
  type AccountEmailKind,
  type Database,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { canForAccount } from '@householdr/domain';
import { and, asc, eq, inArray, lte, or } from 'drizzle-orm';
import * as v from 'valibot';
import { hashOf, linkLifetime, linkToken, newToken } from '../households/link-token';
import { keepGuardiansConsent, type ConsentText } from '../households/parental-consent';
import { hasHeadPowers } from '../households/sign-in-methods';
import type { Clock } from '../ports';
import { accountOf, canForGuarded } from './account';
import { queueAccountEmail } from './account-email';
import { couldThemself, dropAnswersOf, dropRequestsAbout } from './guardian-requests';
import { againIfJoined, Joined } from './joined';
import { recoveryWait, type RecoveryWaits } from './recovery-wait';
import { guardiansOf } from './take-over';

// Who guards a child's managed account changes here: a guardian invites another adult with a link, who
// accepts with a consent of their own, and each can only step down themself (ADR-0010 §9, ADR-0018 §6).

interface GuardiansContext {
  db: Database;
  clock: Clock;
}

/** A guardian signed in, for what takes a recent sign-in (ADR-0010 §6). */
interface ByGuardian extends GuardiansContext {
  account: string;
  recentSignIn: boolean;
}

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

/** Which child it is about (CODE-12). */
const whose = v.object({ child: v.pipe(v.string(), v.uuid()) });

/** The links one guardian makes: 20 within 24 hours of the first (ADR-0017 §5). */
const linksAllowed = { max: 20, window: Temporal.Duration.from({ hours: 24 }) };

/** The guardians of a child, and whether someone is invited as one, as a guardian sees it. */
export interface Guardians {
  /** By name, with the one who asks as `me`. */
  guardians: { name: string; me: boolean }[];
  /** Until when the link works that is out, if one is. */
  invitedUntil: Temporal.Instant | null;
}

/**
 * Who guards the managed account of `child`, for guardian `account`: each of them sees the others by
 * name, so nobody guards the child unseen (ADR-0018 §6, clarification). Null for whoever may not act
 * for the child now.
 */
export async function guardiansFor(
  { db, clock }: GuardiansContext,
  account: string,
  child: string,
): Promise<Guardians | null> {
  if (!(await canForGuarded({ db, clock }, account, 'guardian.invite', child))) return null;
  const rows = await db
    .select({ id: accounts.id, name: accounts.name })
    .from(accountGuardians)
    .innerJoin(accounts, eq(accounts.id, accountGuardians.guardianId))
    .where(eq(accountGuardians.childId, child))
    .orderBy(asc(accounts.name), asc(accounts.id));
  const [link] = await db
    .select({ expiresAt: guardianInvitations.expiresAt })
    .from(guardianInvitations)
    .where(eq(guardianInvitations.childId, child));
  const until = link && Temporal.Instant.fromEpochMilliseconds(link.expiresAt.getTime());
  return {
    guardians: rows.map(({ id, name }) => ({ name, me: id === account })),
    invitedUntil: until && Temporal.Instant.compare(until, clock.now()) > 0 ? until : null,
  };
}

type InviteGuardianResult =
  /** The link's token, shown once: only its hash is kept. */
  | { ok: true; token: string }
  /** Not a guardian of that child who may act for them now (ADR-0010 §3, ADR-0030 §2). */
  | { ok: false; error: 'not-allowed' }
  /** The child's account is suspended, so the operator does it by hand (ADR-0018 §2). */
  | { ok: false; error: 'suspended' }
  /** The sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' }
  /** They made 20 links within 24 hours: again later (ADR-0017 §5). */
  | { ok: false; error: 'later' };

/**
 * Makes the link with which another adult becomes a guardian of a child too (ADR-0010 §9): random,
 * single use, for 7 days, in place of any link there was for the child.
 */
export async function inviteGuardian(
  {
    db,
    clock,
    account,
    recentSignIn,
    counterKey,
  }: ByGuardian & {
    /** The keyed hash a count is kept under (ADR-0017 §5, clarification). */
    counterKey: (kind: 'guardian-invitations:day', account: string) => string;
  },
  input: unknown,
): Promise<InviteGuardianResult> {
  const parsed = v.safeParse(whose, input);
  if (!parsed.success) return { ok: false, error: 'not-allowed' };
  const { child } = parsed.output;
  return db.transaction(async (tx): Promise<InviteGuardianResult> => {
    const [held] = await tx
      .select({ suspended: accountSuspended(accounts.id) })
      .from(accounts)
      .where(eq(accounts.id, child))
      .for('no key update');
    if (!(await couldThemself({ db: tx, clock }, account, 'guardian.invite', child))) {
      return { ok: false, error: 'not-allowed' };
    }
    if (held?.suspended) return { ok: false, error: 'suspended' };
    if (!recentSignIn) return { ok: false, error: 'not-recent' };
    const now = clock.now();
    const allowance = { key: counterKey('guardian-invitations:day', account), ...linksAllowed };
    if (!(await countAllowed(tx, [allowance], now))) return { ok: false, error: 'later' };
    const token = newToken();
    const link = {
      ...{ invitedBy: account, tokenHash: hashOf(token), createdAt: asDate(now) },
      expiresAt: asDate(now.add(linkLifetime)),
    };
    await tx
      .insert(guardianInvitations)
      .values({ childId: child, ...link })
      .onConflictDoUpdate({ target: guardianInvitations.childId, set: link });
    return { ok: true, token };
  });
}

/** Revokes the link that is out for a child, whichever guardian made it. Returns whether they may. */
export async function revokeGuardianInvitation(
  { db, clock }: GuardiansContext,
  account: string,
  input: unknown,
): Promise<boolean> {
  const parsed = v.safeParse(whose, input);
  if (!parsed.success) return false;
  const { child } = parsed.output;
  if (!(await canForGuarded({ db, clock }, account, 'guardian.invite', child))) return false;
  await db.delete(guardianInvitations).where(eq(guardianInvitations.childId, child));
  return true;
}

/** Why someone can't become a guardian now, though the link works. */
type NotReady =
  /** They are one already. */
  | 'already'
  /** A child's account, managed or their own: a guardian is an adult. */
  | 'for-an-adult'
  /** It takes two factors (ADR-0010 §3). */
  | 'two-factors'
  /** It waits for 7 days after a recovery with a code (ADR-0030 §2). */
  | 'recovery-wait';

/**
 * The child whose guardian the link of `token` makes someone, or null if it doesn't work any more:
 * used, revoked, replaced or expired; or the one who made it couldn't make it now; or the child runs
 * the account themself by now, or it is suspended.
 */
async function invitedTo(
  { db, clock }: { db: Database | Transaction; clock: Clock },
  token: unknown,
): Promise<{ child: string; name: string } | null> {
  if (!v.is(linkToken, token)) return null;
  const [link] = await db
    .select({
      child: accounts.id,
      name: accounts.name,
      suspended: accountSuspended(accounts.id),
      invitedBy: guardianInvitations.invitedBy,
      expiresAt: guardianInvitations.expiresAt,
    })
    .from(guardianInvitations)
    .innerJoin(accounts, eq(accounts.id, guardianInvitations.childId))
    .where(eq(guardianInvitations.tokenHash, hashOf(token)));
  if (!link || link.suspended || link.expiresAt <= asDate(clock.now())) return null;
  const { child, name, invitedBy } = link;
  if (!(await couldThemself({ db, clock }, invitedBy, 'guardian.invite', child))) return null;
  return { child, name };
}

async function notReady(
  context: { db: Database | Transaction; clock: Clock },
  account: string,
  child: string,
): Promise<NotReady | null> {
  const [own] = await context.db
    .select({ managed: accounts.managed, birthDate: accounts.birthDate })
    .from(accounts)
    .where(eq(accounts.id, account));
  if (!own || own.managed || own.birthDate !== null) return 'for-an-adult';
  if ((await guardiansOf(context.db, child)).includes(account)) return 'already';
  if (await recoveryWait(context, account)) return 'recovery-wait';
  return (await hasHeadPowers(context, account)) ? null : 'two-factors';
}

/** What the link of `token` invites `account` to, if it still works, and what is in the way. */
export async function openGuardianInvitation(
  context: GuardiansContext,
  account: string,
  token: unknown,
): Promise<{ child: string; problem: NotReady | null } | null> {
  const link = await invitedTo(context, token);
  if (!link) return null;
  return { child: link.name, problem: await notReady(context, account, link.child) };
}

/** Whether the link of `token` still works: all that someone signed out learns of it. */
export const guardianInvitationWorks = async (
  context: GuardiansContext,
  token: unknown,
): Promise<boolean> => (await invitedTo(context, token)) !== null;

type AcceptGuardianResult =
  | { ok: true }
  /** The link doesn't work any more (`invitedTo`). */
  | { ok: false; error: 'expired' }
  | { ok: false; error: NotReady }
  /** The sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' }
  /** They didn't consent to the child's use, which is never assumed (PRIN-14). */
  | { ok: false; error: 'consent' };

/**
 * Makes `account` a guardian of the child whose link's `token` they hold, with their own consent
 * (ADR-0010 §9), and uses the link up: of the child's account, and of its profiles (`profilesOf`).
 * Every guardian is e-mailed, the new one too. A warning that the account is deleted unused is
 * forgotten, so the new guardian gets one first (ADR-0033). What the guardians were deciding ends, as
 * they decide together with the new one from now on.
 */
export async function acceptGuardianInvitation(
  {
    db,
    clock,
    account,
    recentSignIn,
    queue,
    consentText,
  }: ByGuardian & { queue: JobQueue; consentText: ConsentText },
  { token, consent }: { token: unknown; consent: unknown },
): Promise<AcceptGuardianResult> {
  return againIfJoined(db, async (tx): Promise<AcceptGuardianResult> => {
    const context = { db: tx, clock };
    const found = await invitedTo(context, token);
    if (!found) return { ok: false, error: 'expired' };
    const { child } = found;
    const homes = await holdGuardians(tx, child, account);
    // Read again once it is all held: of two people with the same link, only one gets it.
    if (!(await invitedTo(context, token))) return { ok: false, error: 'expired' };
    const problem = await notReady(context, account, child);
    if (problem) return { ok: false, error: problem };
    if (!recentSignIn) return { ok: false, error: 'not-recent' };
    if (consent !== true) return { ok: false, error: 'consent' };
    const [used] = await tx
      .delete(guardianInvitations)
      .where(eq(guardianInvitations.childId, child))
      .returning({ child: guardianInvitations.childId });
    // Revoked at that very moment.
    if (!used) return { ok: false, error: 'expired' };
    await tx.insert(accountGuardians).values({ childId: child, guardianId: account });
    const profiles: string[] = [];
    for (const householdId of homes) {
      await inHousehold(tx, householdId, async (own) => {
        const theirs = await profilesOf(own, child);
        if (theirs.length === 0) return;
        profiles.push(...theirs);
        await own
          .insert(profileGuardians)
          .values(theirs.map((memberId) => ({ householdId, memberId, accountId: account })))
          .onConflictDoNothing();
      });
    }
    await dropRequestsAbout(tx, { child, profiles });
    await keepGuardiansConsent(tx, { child, account, consentText, now: clock.now() });
    await tx
      .update(accounts)
      .set({ warningQueuedOn: null, deletionDay: null })
      .where(eq(accounts.id, child));
    await tellAll(tx, queue, await guardiansOf(tx, child), 'guardian-joined');
    return { ok: true };
  });
}

/** Whether `child` has no other guardian, so the one there is can't step down. */
export const isLastGuardian = async ({ db }: Pick<GuardiansContext, 'db'>, child: string) =>
  (await guardiansOf(db, child)).length < 2;

type StepDownGuardianResult =
  | { ok: true }
  /** Not a guardian of that child. */
  | { ok: false; error: 'not-allowed' }
  | RecoveryWaits
  /** The sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' }
  /** Nobody else guards the child. */
  | { ok: false; error: 'last' };

/**
 * Ends the guardianship of `account` over a child, which only they themself can do, while another
 * guardian remains (ADR-0010 §9, ADR-0018 §6): of the child's account, and of its profiles (`profilesOf`).
 * The consent they gave is kept, as proof. What they asked the others, their answers and the link they
 * made go too, and so does what a guardian asked who is the only one now. Every guardian is e-mailed,
 * whoever stepped down too.
 */
export async function stepDownAsGuardian(
  { db, clock, account, recentSignIn, queue }: ByGuardian & { queue: JobQueue },
  input: unknown,
): Promise<StepDownGuardianResult> {
  const parsed = v.safeParse(whose, input);
  if (!parsed.success) return { ok: false, error: 'not-allowed' };
  const { child } = parsed.output;
  return againIfJoined(db, async (tx): Promise<StepDownGuardianResult> => {
    const homes = await holdGuardians(tx, child, account);
    // Two factors aren't needed for it: a guardian can always step down (ADR-0018 §6).
    const who = { account, twoFactor: false };
    if (!canForAccount(who, 'guardian.stepDown', await accountOf(tx, child))) {
      return { ok: false, error: 'not-allowed' };
    }
    if (await recoveryWait({ db: tx, clock }, account))
      return { ok: false, error: 'recovery-wait' };
    // Read once held: whoever else steps down, or deletes their account, is gone by now.
    const guardians = await guardiansOf(tx, child);
    if (guardians.length < 2) return { ok: false, error: 'last' };
    if (!recentSignIn) return { ok: false, error: 'not-recent' };
    await tx
      .delete(accountGuardians)
      .where(and(eq(accountGuardians.childId, child), eq(accountGuardians.guardianId, account)));
    const profiles: string[] = [];
    for (const householdId of homes) {
      await inHousehold(tx, householdId, async (own) => {
        const theirs = await profilesOf(own, child);
        profiles.push(...theirs);
        await own
          .delete(profileGuardians)
          .where(
            and(
              eq(profileGuardians.accountId, account),
              inArray(profileGuardians.memberId, theirs),
            ),
          );
      });
    }
    await tx
      .delete(guardianInvitations)
      .where(
        and(eq(guardianInvitations.childId, child), eq(guardianInvitations.invitedBy, account)),
      );
    // Of two guardians, the other decides alone from now on: what they asked has nobody to answer it.
    const over = guardians.length === 2 ? guardians : [account];
    await dropRequestsAbout(tx, { child, profiles }, over);
    await dropAnswersOf(tx, account, { child, profiles });
    await tellAll(tx, queue, guardians, 'guardian-left');
    return { ok: true };
  });
}

/**
 * The profiles that are guarded with the account of `child` in a household: the one linked to it, and
 * those it had when the child left (ADR-0010 §9). Not one that was unlinked from it: that is no longer
 * the account's, and may be linked to another.
 */
async function profilesOf(own: Transaction, child: string): Promise<string[]> {
  const theirs = await own
    .select({ id: members.id })
    .from(members)
    .where(or(eq(members.accountId, child), eq(members.formerAccountId, child)));
  return theirs.map(({ id }) => id);
}

/**
 * Holds what changing who guards `child` needs until `tx` ends: the households the child has or had a
 * profile in, by id, closed ones too as those can be restored, whose ids it gives; and then, by id, the
 * child's account, those of its guardians, and `account`. So nobody else changes it meanwhile, by
 * deleting an account either. It throws `Joined` if the child joined another household before the
 * account was held.
 */
async function holdGuardians(tx: Transaction, child: string, account: string): Promise<string[]> {
  const listed = (await accountDataHouseholds(tx, child)).toSorted();
  const homes: string[] = [];
  for (const id of listed) {
    const [held] = await inHousehold(tx, id, (own) =>
      own.select({ id: households.id }).from(households).for('no key update'),
    );
    // Not one that was deleted since it was listed.
    if (held) homes.push(id);
  }
  await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(inArray(accounts.id, [child, account, ...(await guardiansOf(tx, child))]))
    .orderBy(asc(accounts.id))
    .for('no key update');
  if ((await accountDataHouseholds(tx, child)).some((id) => !listed.includes(id))) {
    throw new Joined();
  }
  return homes;
}

/** E-mails each of `guardians` that who guards a child changed, without saying who or which child. */
async function tellAll(
  tx: Transaction,
  queue: JobQueue,
  guardians: readonly string[],
  kind: Extract<AccountEmailKind, 'guardian-joined' | 'guardian-left'>,
) {
  for (const guardian of guardians.toSorted()) await queueAccountEmail(tx, queue, guardian, kind);
}

/** The links `account` made that are out, for its export (ADR-0012 §6). */
export async function guardianInvitationsToExport(db: Database, account: string) {
  return db
    .select({
      child: accounts.name,
      madeAt: guardianInvitations.createdAt,
      until: guardianInvitations.expiresAt,
    })
    .from(guardianInvitations)
    .innerJoin(accounts, eq(accounts.id, guardianInvitations.childId))
    .where(eq(guardianInvitations.invitedBy, account))
    .orderBy(asc(guardianInvitations.createdAt));
}

/** Deletes the links nobody used in time (ADR-0012 §2, clarification), and says how many. */
export async function deleteExpiredGuardianInvitations({ db, clock }: GuardiansContext) {
  const expired = await db
    .delete(guardianInvitations)
    .where(lte(guardianInvitations.expiresAt, asDate(clock.now())))
    .returning({ child: guardianInvitations.childId });
  return expired.length;
}
