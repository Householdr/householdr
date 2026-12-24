import { headProposals, members, type Transaction } from '@householdr/db';
import { and, eq, or, sql } from 'drizzle-orm';
import { isCurrentMember } from './former-members';

// Proposals to become head, while they wait for their adult's answer (ADR-0010 §3, clarification).
// Everyone who changes one, or who ends what one needs, holds the planning lock (`planningOf`).

/**
 * Drops the proposals member `memberId` made and the one made to them: they are no longer who a
 * proposal needs, as they left, stepped down, or became head already.
 */
export async function dropHeadProposals(tx: Transaction, memberId: string) {
  await tx
    .delete(headProposals)
    .where(or(eq(headProposals.memberId, memberId), eq(headProposals.proposedBy, memberId)));
}

/**
 * Makes adult `memberId` head, as the last head leaves (`named` if they chose them), a named one
 * declines, or they accept a proposal: what still asked them to become head goes.
 */
export async function becomeHead(tx: Transaction, memberId: string, { named = false } = {}) {
  await tx
    .update(members)
    .set({ role: 'head', namedHead: named, version: sql`${members.version} + 1` })
    .where(eq(members.id, memberId));
  await dropHeadProposals(tx, memberId);
}

/** Whether member `memberId` is a head now, whatever they were when the request came in. */
export async function isHeadNow(tx: Transaction, memberId: string) {
  const [head] = await tx
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.id, memberId), eq(members.role, 'head'), isCurrentMember));
  return head !== undefined;
}

/**
 * Head `memberId` steps down: they become an adult member, and what they proposed goes, as
 * does their agreement to delete the household. Its caller
 * makes sure that another head remains.
 */
export async function becomeAdult(tx: Transaction, memberId: string) {
  await tx
    .update(members)
    .set({
      role: 'adult',
      namedHead: false,
      agreedToDelete: false,
      version: sql`${members.version} + 1`,
    })
    .where(eq(members.id, memberId));
  await dropHeadProposals(tx, memberId);
}
