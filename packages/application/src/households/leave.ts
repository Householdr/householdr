import { households, inHousehold, members } from '@householdr/db';
import { can, supportServiceIn, type Language, type SupportService } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { memberWaits, type MayWait, type RecoveryWaits } from '../accounts/recovery-wait';
import type { TellingContext } from './closing';
import { endOwnMembership, leavingOutcome } from './end-own-membership';
import { isCurrentMember } from './former-members';
import type { HouseholdContext } from './membership';

/**
 * What leaving sends (CODE-12): how the household's history shows the member from now on, as
 * "Former member" or under their name (ADR-0018 §2, clarification), and from the household's last
 * head, who they name head, if anyone: empty leaves it to the rule (ADR-0018 §2, clarification).
 * Nothing else is asked, no reason (ADR-0018 §2). With them, what the page said leaving does to
 * the household, as `leaveOptions` gave it.
 */
const leaving = v.object({
  shownAs: v.picklist(['former member', 'name']),
  successor: v.optional(v.union([v.literal(''), v.pipe(v.string(), v.uuid())]), ''),
  expected: v.optional(
    v.union([v.picklist(['', 'closes', 'agreed']), v.pipe(v.string(), v.uuid())]),
    '',
  ),
});

type LeaveHouseholdResult =
  /**
   * `closed` when leaving closed the household, as nobody with an account was left to head it, or
   * every other head had agreed to delete it.
   */
  | { ok: true; closed?: true }
  /**
   * Not a member who can leave on their own: a child can't (ADR-0010 §10), or they left a moment
   * ago.
   */
  | { ok: false; error: 'not-allowed' }
  /** The member the last head named can't become head: not an adult of it with an account. */
  | { ok: false; error: 'successor' }
  /** Leaving does something else to the household by now than the page they sent said. */
  | { ok: false; error: 'changed' }
  /** Not a way to be shown, or not a member to name. */
  | { ok: false; error: 'invalid' }
  /** It would close the household, which waits after a recovery with a code (ADR-0030 §2). */
  | RecoveryWaits;

/**
 * The member acting leaves the household, at once and without anyone's permission (ADR-0005 §4,
 * ADR-0018 §2, with their clarifications): they become a former member, shown as they chose unless
 * it closes the household, and leave every plan of a week not yet over. The last head's role passes
 * at that moment, to whoever they named, who is asked later whether they take it on, or else to the
 * adult with an account longest in the household. With no other adult with an account to become
 * head, leaving closes the household at that moment: nobody can open it any more, nothing is
 * planned for it, and its members are told a day later (ADR-0018 §2, clarification; ADR-0035). So
 * it does when every other head agreed to delete it, who can restore it (ADR-0012 §6,
 * clarification). Leaving does what the page said, or changes nothing, so the page can say how it
 * is now: that the household closes or stays, and who becomes head by the rule. The household sees
 * only that they are no longer in it, and who its heads are: nothing is logged, and only its heads
 * are told, in the app, that the membership ended; not even whoever gets a task of theirs is
 * (ADR-0018 §7–§8; ADR-0014 §2, clarification). An adult they named head is told so, as the
 * membership change a head needs.
 */
export async function leaveHousehold(
  context: HouseholdContext & MayWait & TellingContext,
  input: unknown,
): Promise<LeaveHouseholdResult> {
  const self = context.member;
  if (!can(self, { action: 'member.leave', member: self })) {
    return { ok: false, error: 'not-allowed' };
  }
  const parsed = v.safeParse(leaving, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { householdId, clock, queue } = context;
  const { shownAs, successor, expected } = parsed.output;
  return inHousehold(context.db, householdId, async (tx) => {
    // Only what the page said is done, so this is asked for whatever closes the household.
    const mayWait = (expected === 'closes' || expected === 'agreed') && !context.byOperator;
    if (mayWait && (await memberWaits(tx, clock, self.id))) {
      return { ok: false, error: 'recovery-wait' } as const;
    }
    return endOwnMembership(tx, { householdId, clock, queue }, self.id, {
      showsName: shownAs === 'name',
      successor: successor === '' ? null : successor,
      expected,
    });
  });
}

type LeaveOptionsResult =
  | {
      ok: true;
      household: string;
      /** The member's name, which they can choose to appear under (ADR-0018 §2, clarification). */
      name: string;
      /**
       * For the household's last head, who can become head as they leave, longest in it first,
       * the first being who the role goes to if they name no one (ADR-0018 §2, clarification); null
       * for anyone else. Empty when nobody can: leaving then closes the household, which the page
       * warns of (ADR-0018 §2, clarification).
       */
      successors: { id: string; name: string }[] | null;
      /** What the page says leaving does to the household, which it sends back (`leavingOutcome`). */
      expected: string;
      /** The support service of the household's country for the reader, if there is one (ADR-0018 §8). */
      support: SupportService | null;
    }
  /** Not a member who can leave on their own (ADR-0010 §10). */
  | { ok: false; error: 'not-allowed' };

/**
 * What the leave page shows the member acting before they leave (ADR-0018 §2, §8, with their
 * clarifications): the household, their name for the choice of how its history shows them, who can
 * become head if they are the last head, and the support service for domestic violence of its
 * country, in the reader's `language` if it has one of its own.
 */
export async function leaveOptions(
  context: HouseholdContext,
  language?: Language,
): Promise<LeaveOptionsResult> {
  const self = context.member;
  if (!can(self, { action: 'member.leave', member: self })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx): Promise<LeaveOptionsResult> => {
    const [household] = await tx
      .select({ name: households.name, country: households.country })
      .from(households);
    if (!household) throw new Error('The household of a member is gone.');
    // Their role as it is now: the last head leaving may have just passed theirs to them.
    const [own] = await tx
      .select({ id: members.id, name: members.name, role: members.role })
      .from(members)
      .where(and(eq(members.id, self.id), isCurrentMember));
    if (!own) return { ok: false, error: 'not-allowed' };
    const { outcome, candidates } = await leavingOutcome(tx, own);
    return {
      ok: true,
      household: household.name,
      name: own.name,
      successors: candidates,
      expected: outcome,
      support: supportServiceIn(household.country, language) ?? null,
    };
  });
}
