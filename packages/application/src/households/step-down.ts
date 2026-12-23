import { headProposals, households, inHousehold, members, type Transaction } from '@householdr/db';
import { can } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { notifyProposedHead } from '../notifications/notify';
import { planningOf } from '../plans/planning';
import { becomeAdult, isHeadNow } from './head-proposals';
import type { RemovingContext } from './remove-member';
import { isLastHead, successors } from './succession';

/**
 * What stepping down does: they stop being head `at once`, as another head remains, or once a
 * `successor` they propose accepts, as the household's last head (ADR-0018 §4, clarification).
 */
type Outcome = 'at once' | 'successor';

/** The proposal the head acting waits for to step down, if they made one: whom they asked. */
async function waitingFor(tx: Transaction, self: string) {
  const [waiting] = await tx
    .select({ proposal: headProposals.id, name: members.name })
    .from(headProposals)
    .innerJoin(members, eq(members.id, headProposals.memberId))
    .where(and(eq(headProposals.proposedBy, self), eq(headProposals.stepsDown, true)));
  return waiting ?? null;
}

type StepDownOptionsResult =
  | {
      ok: true;
      household: string;
      /** What the page says stepping down does, which it sends back. */
      expected: Outcome;
      /** For the last head, who can become head, longest in the household first; else empty. */
      successors: { id: string; name: string }[];
      /** For the last head, whom they asked already and wait for, if anyone. */
      waiting: { proposal: string; name: string } | null;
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
      const last = await isLastHead(tx, self);
      return {
        ok: true,
        household: household.name,
        expected: last ? 'successor' : 'at once',
        successors: last ? await successors(tx) : [],
        waiting: last ? await waitingFor(tx, self.id) : null,
        needsTwoFactors: last && !self.twoFactor,
        confirm: !context.recentSignIn,
      };
    },
  );
}

/** What stepping down sends (CODE-12): what the page said it does, and the last head's successor. */
const steppingDown = v.object({
  expected: v.picklist(['at once', 'successor']),
  successor: v.optional(v.pipe(v.string(), v.uuid())),
});

type StepDownResult =
  /** `waits` until the successor the last head proposed accepts. */
  | { ok: true; waits: boolean }
  /** Not a head, or the last one, without the two factors proposing needs (ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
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
 * changes nothing, as leaving does (ADR-0018 §2, clarification). It needs a recent sign-in, as
 * handing over the role does (ADR-0010 §6), and isn't logged, as it takes power from nobody else.
 */
export async function stepDown(context: RemovingContext, input: unknown): Promise<StepDownResult> {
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
    if (!context.recentSignIn) return { ok: false, error: 'not-recent' };
    const outcome: Outcome = (await isLastHead(tx, self)) ? 'successor' : 'at once';
    if (outcome !== expected) return { ok: false, error: 'changed' };
    if (outcome === 'at once') {
      await becomeAdult(tx, self.id);
      return { ok: true, waits: false };
    }
    if (!self.twoFactor) return { ok: false, error: 'not-allowed' };
    // They wait for one successor at a time, whom the page then shows instead of the choice.
    if (await waitingFor(tx, self.id)) return { ok: false, error: 'changed' };
    const next = (await successors(tx)).find(({ id }) => id === successor);
    if (!next) return { ok: false, error: 'successor' };
    // Someone they asked already without stepping down is asked anew: accepting now does more, so
    // an answer to the earlier question no longer counts. They are told only once.
    const earlier = await tx
      .delete(headProposals)
      .where(eq(headProposals.memberId, next.id))
      .returning({ id: headProposals.id });
    await tx
      .insert(headProposals)
      .values({ householdId, memberId: next.id, proposedBy: self.id, stepsDown: true });
    if (earlier.length === 0) {
      await notifyProposedHead(tx, { householdId, at: context.clock.now() }, next.id);
    }
    return { ok: true, waits: true };
  });
}
