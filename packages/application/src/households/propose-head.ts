import {
  accounts,
  activityLog,
  headProposals,
  households,
  inHousehold,
  members,
  type Transaction,
} from '@householdr/db';
import { can, hasTwoFactors } from '@householdr/domain';
import { and, eq, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { asMember, profile } from '../availability/whose';
import { notifyProposedHead } from '../notifications/notify';
import { planningOf } from '../plans/planning';
import type { HouseholdContext } from './context';
import { isCurrentMember } from './former-members';
import { becomeAdult, dropHeadProposals, isHeadNow } from './head-proposals';
import { whom, type RemovingContext } from './remove-member';
import { signInMethods } from './sign-in-methods';

/** Member `memberId` of the household now, with their name. */
async function current(tx: Transaction, memberId: string) {
  const [row] = await tx
    .select({ ...profile, name: members.name })
    .from(members)
    .where(and(eq(members.id, memberId), isCurrentMember));
  return row;
}

type MemberToProposeResult =
  | {
      ok: true;
      household: string;
      name: string;
      /** Whether the head has to confirm it is them first (ADR-0010 §6). */
      confirm: boolean;
    }
  /** No such member in the household now. */
  | { ok: false; error: 'not-found' }
  /** Only a head with two factors proposes, and only an adult with an account (ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' };

/** The member a head is asked to confirm proposing as head (ADR-0010 §3, clarification). */
export async function memberToPropose(
  context: RemovingContext,
  input: unknown,
): Promise<MemberToProposeResult> {
  const parsed = v.safeParse(whom, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  return inHousehold(
    context.db,
    context.householdId,
    async (tx): Promise<MemberToProposeResult> => {
      const row = await current(tx, parsed.output.member);
      if (!row) return { ok: false, error: 'not-found' };
      if (!can(context.member, { action: 'member.promote', member: asMember(row) })) {
        return { ok: false, error: 'not-allowed' };
      }
      const [household] = await tx.select({ name: households.name }).from(households);
      if (!household) throw new Error('The household of a member is gone.');
      return {
        ok: true,
        household: household.name,
        name: row.name,
        confirm: !context.recentSignIn,
      };
    },
  );
}

type ProposeHeadResult =
  /** Also when they were asked already: the question that waits stays. */
  | { ok: true }
  /** No such member in the household now. */
  | { ok: false; error: 'not-found' }
  /** Only a head with two factors proposes, and only an adult with an account (ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  /** The head's sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' };

/**
 * A head proposes another adult with an account as head (ADR-0010 §3, clarification), which changes
 * nothing until that adult accepts (`answerHeadProposal`). They are told once; proposing someone who
 * is asked already changes nothing. It needs a recent sign-in, as handing over the role does (§6).
 */
export async function proposeHead(
  context: RemovingContext,
  input: unknown,
): Promise<ProposeHeadResult> {
  const parsed = v.safeParse(whom, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<ProposeHeadResult> => {
    // Locked, as every change of who the heads are locks it.
    await planningOf(tx, { lock: true });
    const row = await current(tx, parsed.output.member);
    if (!row) return { ok: false, error: 'not-found' };
    const allowed = can(context.member, { action: 'member.promote', member: asMember(row) });
    // Their own role as it is now: they may have stepped down a moment ago.
    if (!allowed || !(await isHeadNow(tx, context.member.id))) {
      return { ok: false, error: 'not-allowed' };
    }
    if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
    const [proposed] = await tx
      .insert(headProposals)
      .values({
        householdId,
        memberId: row.id,
        proposedBy: context.member.id,
        stepsDown: false,
      })
      .onConflictDoNothing()
      .returning({ id: headProposals.id });
    if (proposed) await notifyProposedHead(tx, { householdId, at: context.clock.now() }, row.id);
    return { ok: true };
  });
}

/** Which proposal a head withdraws (CODE-12). */
const which = v.object({ proposal: v.pipe(v.string(), v.uuid()) });

type WithdrawHeadProposalResult =
  /** Also when it was answered or withdrawn a moment ago: there is none to withdraw. */
  { ok: true } | { ok: false; error: 'not-allowed' };

/**
 * A head withdraws a proposal, whichever head made it (ADR-0010 §3, clarification). Nobody is told:
 * it is no longer asked.
 */
export async function withdrawHeadProposal(
  context: HouseholdContext,
  input: unknown,
): Promise<WithdrawHeadProposalResult> {
  const parsed = v.safeParse(which, input);
  if (!parsed.success) return { ok: true };
  return inHousehold(
    context.db,
    context.householdId,
    async (tx): Promise<WithdrawHeadProposalResult> => {
      await planningOf(tx, { lock: true });
      const [asked] = await tx
        .select(profile)
        .from(headProposals)
        .innerJoin(members, eq(members.id, headProposals.memberId))
        .where(eq(headProposals.id, parsed.output.proposal));
      if (!asked) return { ok: true };
      const allowed = can(context.member, { action: 'member.promote', member: asMember(asked) });
      if (!allowed || !(await isHeadNow(tx, context.member.id))) {
        return { ok: false, error: 'not-allowed' };
      }
      await tx.delete(headProposals).where(eq(headProposals.id, parsed.output.proposal));
      return { ok: true };
    },
  );
}

/** The answer to a proposal, which names it, so that it answers what the page asked (CODE-12). */
const answering = v.object({ ...which.entries, answer: v.picklist(['accept', 'decline']) });

type AnswerHeadProposalResult =
  | { ok: true }
  /** Not a proposal that asks the member acting, any more: it was withdrawn or no longer holds. */
  | { ok: false; error: 'gone' }
  /** Accepting waits until their account signs in with two factors (ADR-0010 §3). */
  | { ok: false; error: 'two-factors' }
  /** Not an answer. */
  | { ok: false; error: 'invalid' };

/**
 * The member acting accepts or declines becoming head, as a head asks them (ADR-0010 §3,
 * clarification). Accepting makes them head at once, needs an account with two factors, and is
 * logged as done by the head who proposed them (ADR-0018 §5). If that head was to step down, they
 * become an adult member at the same moment, so the household is never without a head. Declining
 * drops the proposal and tells nobody.
 */
export async function answerHeadProposal(
  context: HouseholdContext,
  input: unknown,
): Promise<AnswerHeadProposalResult> {
  const self = context.member;
  if (!can(self, { action: 'household.view' })) return { ok: false, error: 'gone' };
  const parsed = v.safeParse(answering, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { proposal, answer } = parsed.output;
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<AnswerHeadProposalResult> => {
    await planningOf(tx, { lock: true });
    const [asked] = await tx
      .select({
        by: headProposals.proposedBy,
        stepsDown: headProposals.stepsDown,
        accountId: members.accountId,
      })
      .from(headProposals)
      .innerJoin(members, eq(members.id, headProposals.memberId))
      .where(and(eq(headProposals.id, proposal), eq(headProposals.memberId, self.id)));
    if (!asked?.accountId) return { ok: false, error: 'gone' };
    if (answer === 'decline') {
      await tx.delete(headProposals).where(eq(headProposals.id, proposal));
      return { ok: true };
    }
    // Held as removing a passkey or turning TOTP off holds it, so neither can leave a new head
    // without two factors; after the household, as deleting an account takes them.
    await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.id, asked.accountId))
      .for('no key update');
    if (!hasTwoFactors(await signInMethods(tx, asked.accountId))) {
      return { ok: false, error: 'two-factors' };
    }
    await tx
      .update(members)
      .set({ role: 'head', version: sql`${members.version} + 1` })
      .where(eq(members.id, self.id));
    await dropHeadProposals(tx, self.id);
    if (asked.stepsDown) await becomeAdult(tx, asked.by);
    // Whether or not the household has started: it affects everyone (ADR-0018 §5, clarification).
    await tx.insert(activityLog).values({
      householdId,
      at: new Date(context.clock.now().epochMilliseconds),
      actorId: asked.by,
      action: 'member.promoted',
      subjectId: self.id,
    });
    return { ok: true };
  });
}
