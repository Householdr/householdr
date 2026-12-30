import {
  households,
  inHousehold,
  members,
  parentalConsents,
  type Database,
  type Transaction,
} from '@householdr/db';
import { can, type Member } from '@householdr/domain';
import { and, eq, ne, or, sql, type SQL } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from './actor';
import {
  askOthers,
  isAskedOfProfile,
  profileWish,
  requestStands,
  type Asker,
  type NotAsked,
} from '../accounts/guardian-requests';
import { asMember } from '../availability/whose';
import { notifyMembershipEnded } from '../notifications/notify';
import { planningOf, type Planning } from '../plans/planning';
import type { Clock } from '../ports';
import { shareColumns, type ShareRow } from '../shares/member-share';
import { changeLog } from './change-log';
import { closeHousehold, isClosed } from './closing';
import { emptyProfile } from './empty-profile';
import { endMembership } from './end-membership';
import { isCurrentMember, isDeletableFormer } from './former-members';
import { anotherGuardianHasASay, guardiansWithASay, othersWithASay } from './guardians';
import { whom, type RemovingContext } from './remove-member';

/**
 * Whether `actor` may delete the profile in `row`: a head, one that never had an account. Once it
 * had one, it can be removed, not deleted, also for a current member (ADR-0012 §6, clarification).
 */
export const mayDelete = (
  actor: Member,
  row: Pick<ShareRow, 'id' | 'role' | 'accountId'> & { hadAccount: boolean },
) => !row.hadAccount && can(actor, { action: 'profile.delete', member: asMember(row) });

/** Member `id` of the household, now or before, if `which` holds, locked until the transaction ends. */
async function lockedProfile(tx: Transaction, id: string, which: SQL | undefined) {
  const [row] = await tx
    .select({
      ...shareColumns,
      hadAccount: members.hadAccount,
      formerAccountId: members.formerAccountId,
      former: sql<boolean>`${members.leftAt} is not null`,
    })
    .from(members)
    .where(and(eq(members.id, id), which))
    .for('update');
  return row;
}

/**
 * Member `id` of the household now, or a former member who never had an account (ADR-0012 §6,
 * clarification), locked until the transaction ends.
 */
const lockedDeletable = (tx: Transaction, id: string) =>
  lockedProfile(tx, id, or(isCurrentMember, isDeletableFormer));

/** Deletes the profile in `row`, which its caller locked: by head `by`, or else by the operator. */
async function endProfile(
  tx: Transaction,
  ending: { householdId: string; planning: Planning; now: Temporal.Instant },
  row: ShareRow & { former: boolean },
  by?: string,
) {
  if (row.former) {
    await emptyProfile(tx, ending, row);
    return;
  }
  // Only a profile with history is still there after its membership ended.
  await emptyProfile(tx, ending, row, () =>
    endMembership(tx, ending, row.id, {
      showsName: false,
      ...(by === undefined ? {} : { removedBy: by }),
    }),
  );
  const { householdId, now: at } = ending;
  await notifyMembershipEnded(
    tx,
    { householdId, at, ...(by === undefined ? {} : { actor: by }) },
    row.id,
  );
}

/** Why a profile isn't deleted, or shown to be. */
type NotDeletable =
  /** No such member in the household now, nor a former one whose profile they may delete. */
  | { ok: false; error: 'not-found' }
  /** Only a head with two factors deletes, and only one that never had an account (ADR-0012 §6). */
  | { ok: false; error: 'not-allowed' };

/**
 * What whoever may not delete `row` gets: for a former member's, the same as for one that isn't
 * there, whichever it is.
 */
const notAllowed = ({ former }: { former: boolean }): NotDeletable => ({
  ok: false,
  error: former ? 'not-found' : 'not-allowed',
});

type ProfileToDeleteResult =
  | {
      ok: true;
      household: string;
      /** Null for a former member, whom the household sees as "Former member" (ADR-0018 §2). */
      name: string | null;
      /** Whether a parental consent record outlives it (ADR-0012 §5). */
      consent: boolean;
      /** Whether that record keeps a birth date too: an adult's profile has none any more. */
      birthDate: boolean;
      /** Whether another guardian has a say, so this head can't delete it (ADR-0029). */
      guarded: boolean;
      /** Whether something is asked about the profile already. */
      asked: boolean;
      /** Whether the head has to confirm it is them first (ADR-0010 §6). */
      confirm: boolean;
      /** Whether the activity log shows it: once the household has started (ADR-0018 §5). */
      logged: boolean;
    }
  | NotDeletable;

/** The profile a head is asked to confirm deleting (ADR-0012 §6). */
export async function profileToDelete(
  context: RemovingContext,
  input: unknown,
): Promise<ProfileToDeleteResult> {
  const parsed = v.safeParse(whom, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  return inHousehold(
    context.db,
    context.householdId,
    async (tx): Promise<ProfileToDeleteResult> => {
      const row = await lockedDeletable(tx, parsed.output.member);
      if (!row) return { ok: false, error: 'not-found' };
      if (!mayDelete(context.member, row)) {
        return notAllowed(row);
      }
      const [household] = await tx
        .select({ name: households.name, firstPlanWeek: households.firstPlanWeek })
        .from(households);
      if (!household) throw new Error('The household of a member is gone.');
      const consents = await tx
        .select({ id: parentalConsents.id })
        .from(parentalConsents)
        .where(eq(parentalConsents.memberId, row.id))
        .limit(1);
      return {
        ok: true,
        household: household.name,
        name: row.former ? null : row.name,
        consent: consents.length > 0,
        birthDate: row.birthDate !== null,
        guarded: await anotherGuardianHasASay(tx, { child: row.id, actor: context.member.id }),
        asked: await isAskedOfProfile({ db: tx, clock: context.clock }, row.id),
        confirm: !context.recentSignIn,
        logged: household.firstPlanWeek !== null,
      };
    },
  );
}

type DeleteProfileResult =
  /** `former` if it was a former member's. */
  | { ok: true; former?: true }
  | NotDeletable
  /** Another guardian of the child has a say (ADR-0029). */
  | { ok: false; error: 'guarded' }
  /** The head's sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' };

type AskToDeleteResult =
  | { ok: true }
  | NotDeletable
  /** Nobody else has a say, so there is nobody to ask. */
  | { ok: false; error: 'alone' }
  | { ok: false; error: 'not-recent' }
  | NotAsked;

/**
 * A head asks the guardians with a say to agree to deleting the profile of a child in the household
 * (ADR-0029), with a recent sign-in, as deleting it takes.
 */
export async function askToDeleteProfile(
  context: RemovingContext & { asks: Asker },
  input: unknown,
): Promise<AskToDeleteResult> {
  const parsed = v.safeParse(whom, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const { householdId, clock } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<AskToDeleteResult> => {
    const { actor } = await holdHousehold(tx, context);
    const row = await lockedDeletable(tx, parsed.output.member);
    // The operator decides about a former member's.
    if (!row || row.former) return { ok: false, error: 'not-found' };
    if (!mayDelete(actor, row)) return notAllowed(row);
    const others = await othersWithASay(tx, { child: row.id, actor: context.member.id });
    if (others.length === 0) return { ok: false, error: 'alone' };
    if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
    const wish = profileWish({ householdId, memberId: row.id });
    return askOthers({ tx, clock }, context.asks, others, wish);
  });
}

/**
 * A head deletes a profile that never had an account (ADR-0012 §6), unless another guardian of the
 * child has a say (ADR-0029) and didn't agree to it in `request`. The membership ends as when they
 * remove the member, which needs a recent sign-in (ADR-0010 §6) and is in the activity log once the
 * household has started (ADR-0018 §5). What the profile says about the person goes: with nothing in
 * the household's history, all of it, and otherwise all but the record the others' balances depend
 * on (`emptyProfile`).
 *
 * The profile of a former member who never had an account goes the same way, without a membership
 * to end: the log says that a former member's was deleted, not whose (§6, clarification).
 */
export async function deleteProfile(
  context: RemovingContext & { request?: string },
  input: unknown,
): Promise<DeleteProfileResult> {
  const parsed = v.safeParse(whom, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<DeleteProfileResult> => {
    // Before the member's row, the order Start locks them in.
    const held = await holdHousehold(tx, context);
    const { planning, actor } = held;
    const log = changeLog(tx, context, held);
    const row = await lockedDeletable(tx, parsed.output.member);
    if (!row) return { ok: false, error: 'not-found' };
    if (!mayDelete(actor, row)) {
      return notAllowed(row);
    }
    if (context.request !== undefined) {
      const wish = profileWish({ householdId, memberId: row.id });
      const holding = { db: tx, clock: context.clock };
      const stands = await requestStands(holding, context.request, wish);
      if (stands === 'waiting') return { ok: false, error: 'guarded' };
      if (stands === 'lapsed') return notAllowed(row);
    } else if (await anotherGuardianHasASay(tx, { child: row.id, actor: context.member.id })) {
      return { ok: false, error: 'guarded' };
    }
    if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
    const now = context.clock.now();
    // Logged first, while the profile is there to be named.
    if (row.former) await log('profile.deleted', null);
    else await log('member.removed', row.id);
    await endProfile(tx, { householdId, planning, now }, row, context.member.id);
    return row.former ? { ok: true, former: true } : { ok: true };
  });
}

/** Whose profile the operator deletes, and in which household. */
const profileNamed = v.object({
  household: v.pipe(v.string(), v.uuid()),
  ...whom.entries,
});

type DeleteByOperatorResult =
  | {
      ok: true;
      /** Whether it is a former member's. */
      former: boolean;
      /** Whether an account was linked to it before. */
      hadAccount: boolean;
      /** How many parental consent records are kept (ADR-0012 §5, clarifications). */
      consents: number;
      /** The accounts of the child's guardians with a say (ADR-0029), for the operator to hear. */
      guardians: string[];
    }
  /** No such profile in that household, or one that is deleted already. */
  | { ok: false; error: 'not-found' }
  /**
   * An account is linked to it, so its holder does this in the app: a member's, or a former member's
   * that is still there, and has the choice how the household shows them (ADR-0018 §2).
   */
  | { ok: false; error: 'has-account' };

/**
 * The operator deletes the profile of someone who has no account and objects to it (ADR-0012 §6,
 * clarification): what is left is what a head's deleting leaves. It may have had an account, unlike
 * one that a head deletes, as it is the person's own wish. So it goes as leaving does (ADR-0018 §2,
 * §8): the heads are told that a membership ended, and nothing is logged. Whether a guardian
 * disagrees is the operator's to find out. It changes nothing with `preview`.
 */
export async function deleteProfileByOperator(
  context: { db: Database; clock: Clock },
  input: unknown,
  { preview }: { preview: boolean },
): Promise<DeleteByOperatorResult> {
  const parsed = v.safeParse(profileNamed, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const { household: householdId, member } = parsed.output;
  return inHousehold(context.db, householdId, async (tx): Promise<DeleteByOperatorResult> => {
    const [household] = await tx.select({ id: households.id }).from(households);
    if (!household) return { ok: false, error: 'not-found' };
    const planning = await planningOf(tx, { lock: true });
    // One that is deleted already has no name.
    const row = await lockedProfile(tx, member, ne(members.name, ''));
    if (!row) return { ok: false, error: 'not-found' };
    if (row.accountId !== null || row.formerAccountId !== null) {
      return { ok: false, error: 'has-account' };
    }
    const consents = await tx.$count(parentalConsents, eq(parentalConsents.memberId, row.id));
    const guardians = (await guardiansWithASay(tx, row.id)).map(({ account }) => account);
    if (!preview) {
      const now = context.clock.now();
      await endProfile(tx, { householdId, planning, now }, row);
      // In one closed already, this clears what closing clears, and keeps the moment it closed.
      if (await isClosed(tx)) await closeHousehold(tx, now, null);
    }
    const { former, hadAccount } = row;
    return { ok: true, former, hadAccount, consents, guardians };
  });
}
