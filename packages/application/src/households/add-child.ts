import { inHousehold, members } from '@householdr/db';
import { can, householdDate } from '@householdr/domain';
import * as v from 'valibot';
import { holdHousehold } from './actor';
import { name } from './name';
import { keepConsent, type ConsentingContext } from './parental-consent';
import { childBirthDate, problemsOf, type ProfileProblem } from './profile-fields';

/**
 * What adding a child's profile sends (CODE-12), on the household's date `today`: the child's name
 * and birth date, which makes them a child (ADR-0010 §7), and the head's consent, which is never
 * assumed (ADR-0010 §9, PRIN-14).
 */
const newChild = (today: Temporal.PlainDate) =>
  v.object({
    name,
    birthDate: childBirthDate(today),
    consent: v.literal(true),
  });

/** Why the new child's profile isn't accepted, in the form's order (CODE-12). */
const problemOrder = ['name', 'birthDate', 'adult', 'consent'] as const satisfies ProfileProblem[];
export type NewChildProblem = (typeof problemOrder)[number];

type AddChildResult =
  | { ok: true; memberId: string; name: string }
  /** Only heads add members, once signed in with two factors (ADR-0001 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  | { ok: false; error: 'invalid'; problems: NewChildProblem[] };

/**
 * Adds a child's profile to the household (ADR-0007 §1, §2), by a head who confirms that they hold
 * parental responsibility and want the profile. In one transaction, the head becomes the profile's
 * first guardian, and what they confirmed is kept with who did, when and the text they were shown
 * (ADR-0010 §9, ADR-0039 §2). The page then asks the head to let the child know (ADR-0012 §9).
 */
export async function addChild(
  context: ConsentingContext,
  input: unknown,
): Promise<AddChildResult> {
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx) => {
    // As drafting locks it: a plan drafted once they joined counts on them (ADR-0002 §1).
    const { planning, actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'household.invite' })) {
      return { ok: false as const, error: 'not-allowed' as const };
    }
    const { calendar } = planning;
    const now = context.clock.now();
    const parsed = v.safeParse(newChild(householdDate(now, calendar.timeZone)), input);
    if (!parsed.success) {
      return {
        ok: false as const,
        error: 'invalid' as const,
        problems: problemsOf(parsed.issues, problemOrder),
      };
    }
    const [child] = await tx
      .insert(members)
      .values({
        householdId,
        name: parsed.output.name,
        role: 'child',
        birthDate: parsed.output.birthDate.toString(),
        // When they joined (ADR-0005 §4, clarification).
        joinedAt: new Date(now.epochMilliseconds),
      })
      .returning({ id: members.id });
    if (!child) throw new Error('No child was added.');
    await keepConsent(tx, context, child.id);
    return { ok: true as const, memberId: child.id, name: parsed.output.name };
  });
}
