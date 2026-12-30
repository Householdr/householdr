import { inHousehold, ledgerEntries, members, type Transaction } from '@householdr/db';
import {
  can,
  correctionReasons,
  maxCorrection,
  wholePoints,
  type CorrectionReason,
} from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import { changeLog } from '../households/change-log';
import type { HouseholdContext } from '../households/context';
import { isCurrentMember } from '../households/former-members';
import { planningOf } from '../plans/planning';
import { balancesOf } from './balances';

const id = v.pipe(v.string(), v.uuid());

/** What a correction changes the balance by, and why (ADR-0002 §7, clarification). */
const correction = v.object({
  direction: v.picklist(['up', 'down']),
  points: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(maxCorrection)),
  reason: v.picklist(correctionReasons),
});

/** What a head fills in, in the form's order. */
const fields = ['direction', 'points', 'reason'] as const;
export type CorrectionField = (typeof fields)[number];

/** The entry's own id, which the check gave, and the balance the head saw before confirming. */
const confirmation = v.object({ id, before: v.pipe(v.number(), v.integer()) });

type Refused =
  /** Only a head with two factors corrects a balance (ADR-0010 §3, ADR-0017 §2). */
  | { ok: false; error: 'not-allowed' }
  /** No current member: a former member's balance is frozen (ADR-0005 §4). Nor before the start. */
  | { ok: false; error: 'not-found' };

/** The member whose balance is corrected, as it stands. */
interface Corrected {
  id: string;
  name: string;
  /** Exactly, in points. */
  balance: number;
}

/** Current member `member`, if the household has started: nothing counts before (ADR-0007 §2). */
async function memberOf(tx: Transaction, member: unknown): Promise<Corrected | undefined> {
  if (!v.is(id, member) || !(await planningOf(tx)).firstWeek) return undefined;
  const [row] = await tx
    .select({ id: members.id, name: members.name })
    .from(members)
    .where(and(eq(members.id, member), isCurrentMember));
  return row && { ...row, balance: (await balancesOf(tx)).get(row.id) ?? 0 };
}

/** The member's name and balance, in whole points, before a head corrects it (ADR-0002 §7). */
export async function balanceToCorrect(
  context: HouseholdContext,
  input: { member: unknown },
): Promise<{ ok: true; id: string; name: string; balance: number } | Refused> {
  if (!can(context.member, { action: 'ledger.correct' })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    const member = await memberOf(tx, input.member);
    if (!member) return { ok: false, error: 'not-found' };
    return { ok: true, ...member, balance: wholePoints(member.balance) };
  });
}

/** What a correction would do, for the head to confirm. */
interface CheckedCorrection {
  /** The id its entry gets, so that confirming twice posts it once. */
  id: string;
  /** What it changes the balance by, in points. */
  change: number;
  reason: CorrectionReason;
  /** The balance before and after, in whole points. */
  before: number;
  after: number;
}

type CorrectBalanceResult =
  /** Posted, now or by the same confirmation before. */
  | { ok: true; posted: true }
  /** Nothing is posted yet: what confirming does. `changed` if the balance changed meanwhile. */
  | { ok: true; posted: false; changed: boolean; check: CheckedCorrection }
  | { ok: false; error: 'invalid'; fields: CorrectionField[] }
  | Refused;

/**
 * A head corrects a current member's balance, their own included, by a number of points and for one
 * of a fixed list of reasons (ADR-0002 §7, clarification). It first says what the balance becomes;
 * sent back with that check's `id` and `before`, it is posted as a new ledger entry, which every
 * member sees with who, what and why, and the activity log shows that it was made (ADR-0018 §5).
 * If the balance changed since, as when another head corrected it or a week was settled, the check
 * is made again instead. It counts in the plans from the next draft or re-allocation (§3).
 */
export async function correctBalance(
  context: HouseholdContext,
  input: { member: unknown; id?: unknown; before?: unknown } & Record<CorrectionField, unknown>,
): Promise<CorrectBalanceResult> {
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<CorrectBalanceResult> => {
    // It holds the planning lock, so no week is settled, nobody leaves and no one else corrects
    // meanwhile.
    const held = await holdHousehold(tx, context);
    const log = changeLog(tx, context, held);
    if (!can(held.actor, { action: 'ledger.correct' })) {
      return { ok: false, error: 'not-allowed' };
    }
    const member = await memberOf(tx, input.member);
    if (!member) return { ok: false, error: 'not-found' };
    const parsed = v.safeParse(correction, input);
    if (!parsed.success) {
      const { nested } = v.flatten<typeof correction>(parsed.issues);
      const invalid = fields.filter((field) => nested?.[field]);
      return { ok: false, error: 'invalid', fields: invalid };
    }
    const { direction, points, reason } = parsed.output;
    const change = direction === 'up' ? points : -points;
    const confirmed = v.safeParse(confirmation, input);
    if (confirmed.success) {
      const [posted] = await tx
        .select({ id: ledgerEntries.id })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.id, confirmed.output.id));
      if (posted) return { ok: true, posted: true };
    }
    const before = wholePoints(member.balance);
    if (!confirmed.success || confirmed.output.before !== before) {
      const after = wholePoints(member.balance + change);
      const check = { id: crypto.randomUUID(), change, reason, before, after };
      return { ok: true, posted: false, changed: confirmed.success, check };
    }
    await tx.insert(ledgerEntries).values({
      id: confirmed.output.id,
      householdId,
      memberId: member.id,
      kind: 'correction',
      change,
      at: new Date(context.clock.now().epochMilliseconds),
      correctedBy: context.member.id,
      reason,
    });
    await log('balance.corrected', member.id);
    return { ok: true, posted: true };
  });
}
