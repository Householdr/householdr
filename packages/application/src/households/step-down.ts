import { headProposals, households, inHousehold, type Transaction } from '@householdr/db';
import { can, type Member } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import { memberWaits, type RecoveryWaits } from '../accounts/recovery-wait';
import { notifyHeadRole } from '../notifications/notify';
import { planningOf } from '../plans/planning';
import { closeHousehold, closesWithout, type TellingContext } from './closing';
import { becomeAdult, isHeadNow } from './head-proposals';
import type { RemovingContext } from './remove-member';
import { isLastHead, successors } from './succession';

/**
 * What stepping down does: they stop being head `at once`, as another head remains, which `closes`
 * the household if every other head agreed to delete it (ADR-0012 §6, clarification); or once a
 * `successor` they propose accepts, as the household's last head (ADR-0018 §4, clarification).
 */
const outcomes = ['at once', 'closes', 'successor'] as const;
type Outcome = (typeof outcomes)[number];

/** What stepping down does for head `self` now. */
async function outcomeFor(tx: Transaction, self: Pick<Member, 'id' | 'role'>): Promise<Outcome> {
  if (await isLastHead(tx, self)) return 'successor';
  return (await closesWithout(tx, self.id)) ? 'closes' : 'at once';
}

type StepDownOptionsResult =
  | {
      ok: true;
      household: string;
      /** What the page says stepping down does, which it sends back. */
      expected: Outcome;
      /** For the last head, who can become head, longest in the household first; else empty. */
      successors: { id: string; name: string }[];
      /** Whether the last head must first secure their account, as proposing needs (ADR-0010 §3). */
      needsTwoFactors: boolean;
      /** Whether they have to confirm it is them first (ADR-0010 §6). */
      confirm: boolean;
    }
  /** Not a head. */
  | { ok: false; error: 'not-allowed' };

/** What the page for stepping down shows the head acting (ADR-0018 §4, clarification). */
export async function stepDownOptions(context: RemovingContext): Promise<StepDownOptionsResult> {
  const self = context.member;
  if (!can(self, { action: 'member.stepDown', member: self })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(
    context.db,
    context.householdId,
    async (tx): Promise<StepDownOptionsResult> => {
      if (!(await isHeadNow(tx, self.id))) return { ok: false, error: 'not-allowed' };
      const [household] = await tx.select({ name: households.name }).from(households);
      if (!household) throw new Error('The household of a member is gone.');
      const expected = await outcomeFor(tx, self);
      const last = expected === 'successor';
      return {
        ok: true,
        household: household.name,
        expected,
        successors: last ? await successors(tx, { suspended: 'left out' }) : [],
        needsTwoFactors: last && !self.twoFactor,
        confirm: !context.recentSignIn,
      };
    },
  );
}

/** What stepping down sends (CODE-12): what the page said it does, and the last head's successor. */
const steppingDown = v.object({
  expected: v.picklist(outcomes),
  successor: v.optional(v.pipe(v.string(), v.uuid())),
});

type StepDownResult =
  /** `waits` until the successor the last head proposed accepts; `closed` if the household did. */
  | { ok: true; waits: boolean; closed?: true }
  /** Not a head, or the last one, without the two factors proposing needs (ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  | RecoveryWaits
  /** Their sign-in isn't recent: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' }
  /** Stepping down does something else by now than the page they sent said. */
  | { ok: false; error: 'changed' }
  /** The last head named no one who can become head: an adult of it with an account. */
  | { ok: false; error: 'successor' }
  /** Not what the page sends. */
  | { ok: false; error: 'invalid' };

/**
 * The head acting steps down, and becomes an adult member (ADR-0018 §4, ADR-0010 §3,
 * clarifications): at once while another head remains, and for the household's last head once the
 * successor they propose accepts, so it is never without one. It does what the page said, or
 * changes nothing, as leaving does (ADR-0018 §2, clarification). Asking again replaces what the last
 * head asked before. It needs a recent sign-in, as handing over the role does (ADR-0010 §6), and
 * isn't logged, as it takes power from nobody else.
 */
export async function stepDown(
  context: RemovingContext & TellingContext,
  input: unknown,
): Promise<StepDownResult> {
  const self = context.member;
  if (!can(self, { action: 'member.stepDown', member: self })) {
    return { ok: false, error: 'not-allowed' };
  }
  const parsed = v.safeParse(steppingDown, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { expected, successor } = parsed.output;
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<StepDownResult> => {
    // Locked, as leaving locks it: of two heads stepping down at once, one stays the last.
    await planningOf(tx, { lock: true });
    if (!(await isHeadNow(tx, self.id))) return { ok: false, error: 'not-allowed' };
    if (await memberWaits(tx, context.clock, self.id)) return { ok: false, error: 'recovery-wait' };
    if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
    const outcome = await outcomeFor(tx, self);
    if (outcome !== expected) return { ok: false, error: 'changed' };
    if (outcome !== 'successor') {
      await becomeAdult(tx, self.id);
      if (outcome === 'at once') return { ok: true, waits: false };
      await closeHousehold(tx, context.clock.now(), { queue: context.queue, by: self.id });
      return { ok: true, waits: false, closed: true };
    }
    if (!self.twoFactor) return { ok: false, error: 'not-allowed' };
    const next = (await successors(tx, { suspended: 'left out' })).find(
      ({ id }) => id === successor,
    );
    if (!next) return { ok: false, error: 'successor' };
    await tx.delete(headProposals).where(eq(headProposals.proposedBy, self.id));
    await tx
      .insert(headProposals)
      .values({ householdId, memberId: next.id, proposedBy: self.id, stepsDown: true });
    const at = context.clock.now();
    await notifyHeadRole(tx, { householdId, at }, { kind: 'head.proposed', member: next.id });
    return { ok: true, waits: true };
  });
}
