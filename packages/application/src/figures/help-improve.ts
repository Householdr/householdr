import {
  activityLog,
  announceChange,
  households,
  inHousehold,
  type Database,
} from '@householdr/db';
import { can } from '@householdr/domain';
import { eq, isNull } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import type { HouseholdContext } from '../households/membership';
import type { Clock } from '../ports';
import { countFromNextMonth } from './figures-from';

type NotAllowed = { ok: false; error: 'not-allowed' };

/** Whether the household helps improve Householdr, for a head to change (ADR-0052 §5). */
export async function helpsImprove(
  context: HouseholdContext,
): Promise<{ ok: true; on: boolean } | NotAllowed> {
  if (!can(context.member, { action: 'household.settings' })) {
    return { ok: false, error: 'not-allowed' };
  }
  const [household] = await inHousehold(context.db, context.householdId, (tx) =>
    tx.select({ on: households.helpsImprove }).from(households),
  );
  if (!household) throw new Error('The household of a member is gone.');
  return { ok: true, on: household.on };
}

const choice = v.object({ on: v.boolean() });

/**
 * Switches “Help improve Householdr” on or off, by a head (ADR-0052 §5): off, the household is in no
 * figure of the operator's from the next report on; on again, it counts from the next full month. It
 * says nothing of whether the operator left the household out, and changes nothing about that.
 */
export async function helpImprove(
  context: HouseholdContext,
  input: unknown,
): Promise<{ ok: true } | NotAllowed | { ok: false; error: 'invalid' }> {
  const parsed = v.safeParse(choice, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { on } = parsed.output;
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx) => {
    const { actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'household.settings' })) return { ok: false, error: 'not-allowed' };
    const now = context.clock.now();
    // Asking for what it already is changes nothing, such as from a page that was open for a while.
    const [changed] = await tx
      .update(households)
      .set({ helpsImprove: on })
      .where(eq(households.helpsImprove, !on))
      .returning({ id: households.id });
    if (!changed) return { ok: true };
    if (on) await countFromNextMonth(tx, now);
    await tx.insert(activityLog).values({
      householdId,
      at: new Date(now.epochMilliseconds),
      actorId: actor.id,
      action: 'household.helpImprove',
    });
    await announceChange(tx, 'household', actor.id);
    return { ok: true };
  });
}

const householdId = v.pipe(v.string(), v.uuid());

/**
 * Leaves household `household` out of the figures, or counts it again from the next full month, by
 * the operator, as someone in it objects (ADR-0052 §5, ADR-0012 §6). Nothing in the app shows it, nor
 * the activity log: in a household of two, that would tell who objected. With `preview`, it changes
 * nothing.
 */
export async function leaveOutOfFigures(
  { db, clock }: { db: Database; clock: Clock },
  { household, out }: { household?: unknown; out: boolean },
  { preview }: { preview: boolean },
): Promise<{ ok: true; changes: boolean } | { ok: false; error: 'no-household' }> {
  if (!v.is(householdId, household)) return { ok: false, error: 'no-household' };
  return inHousehold(db, household, async (tx) => {
    const [found] = await tx
      .select({ out: households.leftOutOfFigures })
      .from(households)
      .where(isNull(households.closedAt))
      .for('no key update');
    if (!found) return { ok: false, error: 'no-household' };
    const changes = found.out !== out;
    if (changes && !preview) {
      await tx.update(households).set({ leftOutOfFigures: out });
      if (!out) await countFromNextMonth(tx, clock.now());
    }
    return { ok: true, changes };
  });
}
