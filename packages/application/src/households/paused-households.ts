import {
  accounts,
  householdPaused,
  households,
  inHousehold,
  members,
  suspensions,
  type Database,
  type Transaction,
} from '@householdr/db';
import { and, eq, isNull } from 'drizzle-orm';
import * as v from 'valibot';
import { accountNamed, isAccountNamed } from '../accounts/named-account';
import type { Clock } from '../ports';
import { cancelDeletion, closeHousehold, closingOf, standsStillSince } from './closing';
import { makeInvitation } from './invitations';
import { pausedSince } from './suspension';

// What only the operator does for a paused household, which nobody in it can (ADR-0030 §4).

interface OperatorContext {
  db: Database;
  clock: Clock;
}

const householdId = v.pipe(v.string(), v.uuid());

/** No open household by that id that is paused now. */
type NotPaused = { ok: false; error: 'not-paused' };

/** Works in household `id`, held as leaving holds it, if it is open and paused. */
async function whilePaused<T>(
  { db }: OperatorContext,
  id: unknown,
  work: (tx: Transaction, household: string) => Promise<T>,
): Promise<T | NotPaused> {
  if (!v.is(householdId, id)) return { ok: false, error: 'not-paused' };
  return inHousehold(db, id, async (tx) => {
    const [open] = await tx
      .select({ id: households.id })
      .from(households)
      .where(isNull(households.closedAt))
      .for('no key update');
    if (!open) return { ok: false, error: 'not-paused' };
    return (await householdPaused(tx, id)) ? work(tx, id) : { ok: false, error: 'not-paused' };
  });
}

type InviteHeadResult =
  /** The link's token, shown to the operator once: only its hash is kept. */
  | { ok: true; token: string; expiresAt: Temporal.Instant }
  | NotPaused
  /** The account named isn't a suspended head there. */
  | { ok: false; error: 'not-head' }
  /** This isn't for someone suspended for misuse. */
  | { ok: false; error: 'misuse' };

/**
 * Invites a head of a paused household again, by the account they had (ADR-0030 §4): the account
 * that accepts takes over the profile and the head role, and the household resumes. The link is as
 * any invitation's (ADR-0010 §5).
 */
export async function inviteHeadAgain(
  context: OperatorContext,
  input: { household?: unknown; account?: unknown; email?: unknown },
): Promise<InviteHeadResult> {
  const named = v.safeParse(accountNamed, input);
  return whilePaused(context, input.household, async (tx, household) => {
    if (!named.success) return { ok: false, error: 'not-head' };
    const [head] = await tx
      .select({ id: members.id, reason: suspensions.reason })
      .from(members)
      .innerJoin(accounts, eq(accounts.id, members.accountId))
      .innerJoin(
        suspensions,
        and(eq(suspensions.accountId, accounts.id), isNull(suspensions.endedAt)),
      )
      .where(and(isAccountNamed(named.output), eq(members.role, 'head')))
      .for('update', { of: members });
    if (!head) return { ok: false, error: 'not-head' };
    if (head.reason === 'misuse') return { ok: false, error: 'misuse' };
    const made = await makeInvitation(
      tx,
      { householdId: household, clock: context.clock },
      head.id,
      { byOperator: true },
    );
    return { ok: true, ...made };
  });
}

/**
 * Closes a paused household (ADR-0030 §4), which is deleted 14 days later as any closed one
 * (ADR-0012 §6), and says since when it was paused. Whether that is long enough is the operator's
 * to see. One closed already whose 14 days stand still, as nobody can restore it, is deleted 14
 * days later too (ADR-0012 §6, clarifications): it was `closed`, and stood still `since`. It
 * changes nothing with `preview`.
 */
export async function closePausedHousehold(
  context: OperatorContext,
  input: { household?: unknown },
  { preview }: { preview: boolean },
): Promise<{ ok: true; since: Temporal.Instant; closed: boolean } | NotPaused> {
  const { household } = input;
  if (!v.is(householdId, household)) return { ok: false, error: 'not-paused' };
  const closed = await inHousehold(context.db, household, async (tx) => {
    await tx.select({ id: households.id }).from(households).for('no key update');
    const closing = await closingOf(tx);
    const since = closing && (await standsStillSince(tx, context.clock, closing));
    if (!since) return null;
    if (!preview) {
      // Nobody can restore it any more, so it is as if it closed now.
      await cancelDeletion(tx);
      await tx.update(households).set({
        closedAt: new Date(context.clock.now().epochMilliseconds),
        deletionStoppedAt: null,
        deletionStoodStill: 0,
      });
    }
    return {
      ...{ ok: true as const, closed: true },
      since: Temporal.Instant.fromEpochMilliseconds(since.getTime()),
    };
  });
  if (closed) return closed;
  return whilePaused(context, household, async (tx) => {
    const since = await pausedSince(tx);
    // Nobody is told (ADR-0035).
    if (!preview) await closeHousehold(tx, context.clock.now(), null);
    return { ok: true, since, closed: false } as const;
  });
}
