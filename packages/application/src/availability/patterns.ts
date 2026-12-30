import { availabilityPatterns, inHousehold, members, type Transaction } from '@householdr/db';
import {
  can,
  fortnightStarts,
  homePatternProblem,
  householdDate,
  nextTimesHere,
  placedFrom,
  weekdays,
  type Absence,
  type HomePattern,
  type HomePatternProblem,
  type HouseholdCalendar,
  type Member,
  type Window,
} from '@householdr/domain';
import { and, eq, isNull } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import { changeLog } from '../households/change-log';
import type { HouseholdContext } from '../households/membership';
import { planningOf } from '../plans/planning';
import { clockTime, day } from '../tasks/task-fields';
import { patternColumns, patternOf } from './stored-pattern';
import { memberOf } from './whose';

// When a member is normally here (ADR-0005 §2, clarification): one pattern at a time, set by
// themselves, or by a head for a child or a profile without an account (ADR-0018 §4).

const id = v.pipe(v.string(), v.uuid());
const weekday = v.picklist(weekdays);
const times = { from: clockTime, to: clockTime };

/** Whose pattern it is (CODE-12). */
const whose = v.object({ member: id });

/** A pattern in one of its shapes (CODE-12), whose rules are the domain's (`homePatternProblem`). */
const shape = v.variant('kind', [
  v.object({ kind: v.literal('days'), days: v.array(weekday), ...times }),
  v.object({ kind: v.literal('week'), fromDay: weekday, toDay: weekday, ...times }),
  v.object({ kind: v.literal('fortnight'), start: day, toDay: weekday, ...times }),
]);

/** The pattern the form was loaded with, if there was one: a change makes a new one (CODE-14). */
const loaded = v.object({ loaded: v.optional(id) });

/** A field of the form that sets a pattern, as a refusal names it. */
export type PatternField = 'kind' | 'days' | 'fromDay' | 'start' | 'from' | 'toDay' | 'to';

/** In the order the form shows them. */
const order: PatternField[] = ['kind', 'days', 'fromDay', 'start', 'from', 'toDay', 'to'];

/** The field each problem is about: one that is never away is about when it ends. */
const fieldOf: Record<HomePatternProblem, PatternField> = {
  days: 'days',
  start: 'start',
  'never-away': 'to',
};

/** How many of the next times someone is here a page shows. */
const shownTimes = 5;

/** A member's pattern, for whoever may change it. */
interface PatternView {
  id: string;
  pattern: HomePattern;
  /** The next times it has them here. */
  next: Window[];
}

type Refused =
  /** No member with that id in the household. */
  | { ok: false; error: 'not-found' }
  /** Not a member whose availability the member acting manages (ADR-0005 §2, ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' };

type Invalid = { ok: false; error: 'invalid'; fields: PatternField[] };

/** The member `input` names, if `actor` manages their availability. */
async function managed(tx: Transaction, actor: Member, input: unknown) {
  const target = v.safeParse(whose, input);
  const member = target.success ? await memberOf(tx, target.output.member) : undefined;
  if (!member) return { ok: false as const, error: 'not-found' as const };
  if (!can(actor, { action: 'availability.manage', member })) {
    return { ok: false as const, error: 'not-allowed' as const };
  }
  return { ok: true as const, member };
}

/** The pattern `input` gives, if it can be set on `today`, or the fields that are wrong. */
function validPattern(
  input: unknown,
  today: Temporal.PlainDate,
  calendar: HouseholdCalendar,
): { ok: true; pattern: HomePattern } | Invalid {
  const parsed = v.safeParse(shape, input);
  if (!parsed.success) {
    const keys = new Set(parsed.issues.map(({ path }) => path?.[0]?.key));
    return { ok: false, error: 'invalid', fields: order.filter((field) => keys.has(field)) };
  }
  const problem = homePatternProblem(parsed.output, today, calendar);
  if (problem) return { ok: false, error: 'invalid', fields: [fieldOf[problem]] };
  return { ok: true, pattern: parsed.output };
}

/** Member `memberId`'s pattern now, if they have one. */
async function currentOf(tx: Transaction, memberId: string) {
  const [row] = await tx
    .select()
    .from(availabilityPatterns)
    .where(and(eq(availabilityPatterns.memberId, memberId), isNull(availabilityPatterns.lastDay)));
  return row;
}

type ViewPatternResult =
  | {
      ok: true;
      name: string;
      /** None while they are always here. */
      current: PatternView | null;
      /** The days one of every other week can name as one it starts on. */
      starts: Absence;
    }
  | Refused;

/**
 * When a member is normally here, for whoever may change it: themselves, and heads for children and
 * profiles without an account. Everyone else sees only the days they are away (`viewAvailability`;
 * ADR-0018 §3).
 */
export async function viewPattern(
  context: HouseholdContext,
  input: unknown,
): Promise<ViewPatternResult> {
  return inHousehold(context.db, context.householdId, async (tx): Promise<ViewPatternResult> => {
    const target = await managed(tx, context.member, input);
    if (!target.ok) return target;
    const { calendar } = await planningOf(tx);
    const today = householdDate(context.clock.now(), calendar.timeZone);
    const [profile] = await tx
      .select({ name: members.name })
      .from(members)
      .where(eq(members.id, target.member.id));
    if (!profile) return { ok: false, error: 'not-found' };
    const row = await currentOf(tx, target.member.id);
    const pattern = row && placedFrom(patternOf(row), today);
    return {
      ok: true,
      name: profile.name,
      current: pattern
        ? { id: row.id, pattern, next: nextTimesHere(pattern, today, shownTimes, calendar) }
        : null,
      starts: fortnightStarts(today),
    };
  });
}

type PreviewPatternResult = { ok: true; pattern: HomePattern; next: Window[] } | Refused | Invalid;

/** What a pattern would mean, before it is set: the next times it has the member here. */
export async function previewPattern(
  context: HouseholdContext,
  input: unknown,
): Promise<PreviewPatternResult> {
  return inHousehold(context.db, context.householdId, async (tx): Promise<PreviewPatternResult> => {
    const target = await managed(tx, context.member, input);
    if (!target.ok) return target;
    const { calendar } = await planningOf(tx);
    const today = householdDate(context.clock.now(), calendar.timeZone);
    const given = validPattern(input, today, calendar);
    if (!given.ok) return given;
    const { pattern } = given;
    return { ok: true, pattern, next: nextTimesHere(pattern, today, shownTimes, calendar) };
  });
}

type ChangePatternResult =
  | { ok: true }
  | Refused
  /** Someone else changed it since the form was loaded: the page shows it as it is now. */
  | { ok: false; error: 'conflict' };

/**
 * Replaces the member's pattern with `next`, or with none, from today in the household's time zone.
 * The days before keep the one they had, for the weeks not settled yet; one set today was never
 * more than today's, so it goes.
 */
async function replace(
  tx: Transaction,
  context: HouseholdContext,
  input: unknown,
  given: (
    today: Temporal.PlainDate,
    calendar: HouseholdCalendar,
  ) => ReturnType<typeof validPattern> | null,
): Promise<ChangePatternResult | Invalid> {
  // Locks the household, so one change waits for another, and settling a week for both.
  const held = await holdHousehold(tx, context);
  const log = changeLog(tx, context, held);
  const target = await managed(tx, held.actor, input);
  if (!target.ok) return target;
  const { calendar } = held.planning;
  const today = householdDate(context.clock.now(), calendar.timeZone);
  const next = given(today, calendar);
  if (next && !next.ok) return next;
  const { member } = target;
  const current = await currentOf(tx, member.id);
  const form = v.safeParse(loaded, input);
  if (!form.success || form.output.loaded !== current?.id) return { ok: false, error: 'conflict' };
  if (current) {
    const which = eq(availabilityPatterns.id, current.id);
    if (current.firstDay >= today.toString()) await tx.delete(availabilityPatterns).where(which);
    else {
      const lastDay = today.subtract({ days: 1 }).toString();
      await tx.update(availabilityPatterns).set({ lastDay }).where(which);
    }
  }
  if (next) {
    await tx.insert(availabilityPatterns).values({
      householdId: context.householdId,
      memberId: member.id,
      ...patternColumns(next.pattern),
      firstDay: today.toString(),
    });
  }
  if (!member.hasAccount) await log('pattern.changed', member.id);
  return { ok: true };
}

/**
 * Sets when a member is normally here (ADR-0005 §2, clarification), in place of what was set. It
 * counts from today, as a planned absence does: a plan already made stays as it is, the next one
 * follows it, and the member's fair portion of a week counts the days as they were. A head acting
 * for a profile without an account is shown in the activity log once the household has started,
 * never what they set (ADR-0018 §5, clarification).
 */
export async function setPattern(
  context: HouseholdContext,
  input: unknown,
): Promise<ChangePatternResult | Invalid> {
  return inHousehold(context.db, context.householdId, (tx) =>
    replace(tx, context, input, (today, calendar) => validPattern(input, today, calendar)),
  );
}

/** Removes a member's pattern: from today they are always here again, as when setting one. */
export async function removePattern(
  context: HouseholdContext,
  input: unknown,
): Promise<ChangePatternResult> {
  return inHousehold(context.db, context.householdId, async (tx) => {
    const result = await replace(tx, context, input, () => null);
    // Nothing is given, so nothing is invalid.
    if (!result.ok && result.error === 'invalid') throw new Error('Removing takes no pattern.');
    return result;
  });
}
