import { inHousehold, tasks } from '@householdr/db';
import { can, householdDate } from '@householdr/domain';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import type { HouseholdContext } from '../households/membership';
import { oneOffInput, refusedOneOffFields, type OneOffField } from './one-off-fields';
import { placeOneOff, type PlacedOneOff } from './place-one-off';
import { logOneOff } from './stored-one-off';

type AddOneOffResult =
  | ({
      ok: true;
      taskId: string;
      name: string;
    } & PlacedOneOff)
  /** A profile without an account never acts for itself (ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' }
  /** The fields that aren't valid, in the form's order. */
  | { ok: false; error: 'invalid'; fields: OneOffField[] };

/**
 * Adds a one-off task (ADR-0004 §4), by any member with an account, children included (ADR-0006
 * §3, clarification): on its one date, flexible within that date's week, or up to its deadline if
 * it has one, rolling over or lapsing as chosen (ADR-0002 §2, clarification). The activity log
 * names it (ADR-0018 §5, clarification). It goes into a plan already made, or is left to the drafts
 * (`placeOneOff`).
 */
export async function addOneOff(
  context: HouseholdContext,
  input: unknown,
): Promise<AddOneOffResult> {
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<AddOneOffResult> => {
    // Locked, as drafting locks it, so a draft being made meanwhile sees it or allocates around it.
    const { planning, actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'oneOff.add' })) return { ok: false, error: 'not-allowed' };
    const { calendar } = planning;
    const now = context.clock.now();
    const today = householdDate(now, calendar.timeZone);
    const parsed = v.safeParse(oneOffInput(today), input);
    if (!parsed.success) {
      return { ok: false, error: 'invalid', fields: refusedOneOffFields(parsed.issues) };
    }
    const { name, duration, date, deadline, onMiss } = parsed.output;
    const [task] = await tx
      .insert(tasks)
      .values({
        householdId,
        name,
        duration,
        once: date.toString(),
        deadline: deadline?.toString(),
        addedBy: context.member.id,
        timing: 'flexible',
        onMiss,
      })
      .returning({ id: tasks.id });
    if (!task) throw new Error('No task was written.');
    await logOneOff(tx, context, 'one-off.added', name);
    const placing = { householdId, planning, now, actor: context.member.id };
    const placed = await placeOneOff(tx, placing, {
      id: task.id,
      duration,
      date,
      deadline,
      onMiss,
    });
    return { ok: true, taskId: task.id, name, ...placed };
  });
}
