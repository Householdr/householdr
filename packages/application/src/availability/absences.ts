import {
  absences,
  activityLog,
  availabilityPatterns,
  awayPeriods,
  inHousehold,
  members,
  unavailabilities,
  type Transaction,
} from '@householdr/db';
import {
  can,
  householdDate,
  plannableDays,
  unavailableDays,
  unplannableEnds,
  wholeDaysAway,
  type Absence,
  type AbsenceEnd,
  type Role,
} from '@householdr/domain';
import { and, asc, eq, gt, gte, isNull, or } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import { changeLog } from '../households/change-log';
import { isCurrentMember } from '../households/former-members';
import type { HouseholdContext } from '../households/membership';
import { planningOf } from '../plans/planning';
import { draftsBefore, plansAround, type PublishedAround } from './plans-around';
import { storedPattern } from './stored-pattern';
import { asMember, memberOf, profile, today } from './whose';

/** A field of the form that adds an absence, as a refusal names it. */
export type AbsenceField = 'firstDay' | 'lastDay';

const fieldOf: Record<AbsenceEnd, AbsenceField> = { from: 'firstDay', to: 'lastDay' };

const id = v.pipe(v.string(), v.uuid());

/** Whether `text` names a day that exists, which the ISO format alone allows 30 February for. */
function isDay(text: string) {
  try {
    Temporal.PlainDate.from(text, { overflow: 'reject' });
    return true;
  } catch {
    return false;
  }
}

const day = v.pipe(
  v.string(),
  v.isoDate(),
  v.check(isDay),
  v.transform((text) => Temporal.PlainDate.from(text)),
);

/** Whose absence is added or removed (CODE-12). */
const whose = v.object({ member: id });

/**
 * The days of a new absence (CODE-12), as `YYYY-MM-DD`: whole days in the household's time zone,
 * both included (ADR-0005 §2, clarification). One that isn't a day is missing, which the domain
 * refuses along with any problem of the other. Nothing else is asked: no reason, place or detail
 * (ADR-0012 §2, ADR-0018 §3).
 */
const dayOrMissing = v.fallback(v.optional(day), undefined);
const days = v.object({ firstDay: dayOrMissing, lastDay: dayOrMissing });

/** Which absence is removed (CODE-12). */
const which = v.object({ absence: id });

/**
 * Absences still current or to come on the household's date `today`: the ones the page shows and
 * that can be removed. Past ones stay as the membership's record (ADR-0012 §5).
 */
const notOver = (today: Temporal.PlainDate) => gte(absences.lastDay, today.toString());

/** Days away as they are stored. */
const stored = ({ firstDay, lastDay }: { firstDay: string; lastDay: string }): Absence => ({
  from: Temporal.PlainDate.from(firstDay),
  to: Temporal.PlainDate.from(lastDay),
});

/** What a change to `days` away leaves as it is, for member `memberId` if they are new and theirs. */
const around = async (
  tx: Transaction,
  { clock }: HouseholdContext,
  days: Absence,
  memberId?: string,
) => plansAround(tx, { planning: await planningOf(tx), now: clock.now() }, days, memberId);

type AddAbsenceResult =
  /** With the published plans they touch, if any, which stay as they are (ADR-0005 §2). */
  | { ok: true; absenceId: string; published?: PublishedAround | undefined }
  /** No member with that id in the household. */
  | { ok: false; error: 'not-found' }
  /**
   * The member acting may not manage that member's availability: only their own, and a head's
   * for children and profiles without an account (ADR-0005 §2, ADR-0018 §4).
   */
  | { ok: false; error: 'not-allowed' }
  /**
   * The days that can't be planned: not a date, a first day in the past, a last day before the
   * first, or a day more than a year ahead.
   */
  | { ok: false; error: 'invalid'; fields: AbsenceField[] };

/**
 * Plans an absence for a member of the household (ADR-0005 §2). It may overlap others: the domain
 * takes their union, so nothing is merged or refused. A head acting for a profile without an
 * account is shown in the activity log once the household has started, never the days
 * (ADR-0018 §5); before, the start entry lists it (ADR-0007 §2). Anyone's own days away affect
 * nobody else, so they aren't logged.
 */
export async function addAbsence(
  context: HouseholdContext,
  input: unknown,
): Promise<AddAbsenceResult> {
  const target = v.safeParse(whose, input);
  if (!target.success) return { ok: false, error: 'not-found' };
  return inHousehold(context.db, context.householdId, async (tx): Promise<AddAbsenceResult> => {
    const held = await holdHousehold(tx, context);
    const log = changeLog(tx, context, held);
    const member = await memberOf(tx, target.output.member);
    if (!member) return { ok: false, error: 'not-found' };
    if (!can(held.actor, { action: 'availability.manage', member })) {
      return { ok: false, error: 'not-allowed' };
    }
    const { firstDay, lastDay } = v.parse(days, input);
    const ends = unplannableEnds({ from: firstDay, to: lastDay }, await today(tx, context));
    // With no end refused, both are days; the last two checks only tell TypeScript so.
    if (ends.length > 0 || !firstDay || !lastDay) {
      return { ok: false, error: 'invalid', fields: ends.map((end) => fieldOf[end]) };
    }
    const [added] = await tx
      .insert(absences)
      .values({
        householdId: context.householdId,
        memberId: member.id,
        firstDay: firstDay.toString(),
        lastDay: lastDay.toString(),
      })
      .returning({ id: absences.id });
    if (!added) throw new Error('No absence was added.');
    if (!member.hasAccount) await log('absence.added', member.id);
    const published = await around(tx, context, { from: firstDay, to: lastDay }, member.id);
    return { ok: true, absenceId: added.id, published };
  });
}

type RemoveAbsenceResult =
  /** With the published plans they touch, if any, which stay as they are (ADR-0005 §2). */
  | { ok: true; published?: PublishedAround | undefined }
  /** No current or upcoming absence with that id in the household: it may be removed already. */
  | { ok: false; error: 'not-found' }
  /** Not an absence the member acting may manage (ADR-0005 §2, ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' };

/**
 * Removes a current or upcoming absence (ADR-0005 §2): changing one is removing it and adding. Logged
 * as adding one is, for a profile without an account, once the household has started.
 */
export async function removeAbsence(
  context: HouseholdContext,
  input: unknown,
): Promise<RemoveAbsenceResult> {
  const parsed = v.safeParse(which, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const absenceId = parsed.output.absence;
  return inHousehold(context.db, context.householdId, async (tx): Promise<RemoveAbsenceResult> => {
    const held = await holdHousehold(tx, context);
    const log = changeLog(tx, context, held);
    const [found] = await tx
      .select({
        memberId: absences.memberId,
        firstDay: absences.firstDay,
        lastDay: absences.lastDay,
      })
      .from(absences)
      .where(and(eq(absences.id, absenceId), notOver(await today(tx, context))));
    const member = found && (await memberOf(tx, found.memberId));
    if (!member) return { ok: false, error: 'not-found' };
    if (!can(held.actor, { action: 'availability.manage', member })) {
      return { ok: false, error: 'not-allowed' };
    }
    const removed = await tx
      .delete(absences)
      .where(eq(absences.id, absenceId))
      .returning({ id: absences.id });
    if (removed.length === 0) return { ok: false, error: 'not-found' };
    if (!member.hasAccount) await log('absence.removed', member.id);
    return { ok: true, published: await around(tx, context, stored(found)) };
  });
}

/** A planned absence as the availability page shows it. */
export interface AbsenceView extends Absence {
  id: string;
}

/** A member of the household and when they are away, as every member sees it (ADR-0018 §3). */
export interface MemberAvailability {
  id: string;
  name: string;
  role: Role;
  /** Their current and upcoming absences, by first day. */
  absences: AbsenceView[];
  /**
   * The whole days in the next four weeks their pattern has them away, never its days or times
   * (ADR-0005 §2, ADR-0018 §3, clarifications).
   */
  usuallyAway: Absence[];
  /**
   * The last day of their "I can't today", while it lasts: its days, never when it was said
   * (ADR-0005 §3, clarification).
   */
  unavailableUntil: Temporal.PlainDate | null;
  /** Whether the member viewing may add and remove their absences (ADR-0005 §2, ADR-0018 §4). */
  mayManage: boolean;
}

/** When the whole household is away together, which every member sees (ADR-0005 §5). */
export interface HouseholdAway {
  /** Its current and upcoming periods away, by first day. */
  periods: AbsenceView[];
  /** Whether the member viewing may add and remove them: heads only. */
  mayManage: boolean;
}

type ViewAvailabilityResult =
  | {
      ok: true;
      household: HouseholdAway;
      members: MemberAvailability[];
      /** The days a new absence can fall on, for the form's hints (CODE-12). */
      plannable: Absence;
      /** The days "I can't today" can last up to, today first (ADR-0005 §3, clarification). */
      unavailableDays: Temporal.PlainDate[];
      /**
       * For a head, the weeks whose draft was made before days away in it changed, soonest first
       * (ADR-0005 §2, ADR-0006 §2): they can draft it again.
       */
      draftsBefore: Absence[];
    }
  | { ok: false; error: 'not-allowed' };

// As the household's page lists its members (ADR-0007 §1).
const roleOrder: Record<Role, number> = { head: 0, adult: 1, child: 2 };

/**
 * Who in the household is away when: every member, heads first, then adults and children, each by
 * name, with their current and upcoming absences. Every member sees that others are away, as date
 * ranges, and nothing else, since nothing else is stored (ADR-0018 §3, ADR-0012 §3).
 */
export async function viewAvailability(context: HouseholdContext): Promise<ViewAvailabilityResult> {
  if (!can(context.member, { action: 'household.view' })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    const { calendar } = await planningOf(tx);
    const date = householdDate(context.clock.now(), calendar.timeZone);
    const list = await tx
      .select({ ...profile, name: members.name })
      .from(members)
      .where(isCurrentMember);
    list.sort((a, b) => roleOrder[a.role] - roleOrder[b.role] || a.name.localeCompare(b.name));
    const away = await tx
      .select({
        id: absences.id,
        memberId: absences.memberId,
        firstDay: absences.firstDay,
        lastDay: absences.lastDay,
      })
      .from(absences)
      .where(notOver(date))
      .orderBy(asc(absences.firstDay), asc(absences.lastDay), asc(absences.id));
    const patterns = await tx
      .select()
      .from(availabilityPatterns)
      .where(
        or(
          isNull(availabilityPatterns.lastDay),
          gte(availabilityPatterns.lastDay, date.toString()),
        ),
      );
    const now = context.clock.now();
    const cannot = await tx
      .select({ memberId: unavailabilities.memberId, endsAt: unavailabilities.endsAt })
      .from(unavailabilities)
      .where(gt(unavailabilities.endsAt, new Date(now.epochMilliseconds)));
    // The day of its last moment: it ends at 00:00 after it.
    const lastDayOf = (memberId: string) => {
      const ends = cannot.filter((row) => row.memberId === memberId).map((row) => row.endsAt);
      if (ends.length === 0) return null;
      const last = Math.max(...ends.map((end) => end.getTime())) - 1;
      return householdDate(Temporal.Instant.fromEpochMilliseconds(last), calendar.timeZone);
    };
    const together = await tx
      .select({ id: awayPeriods.id, firstDay: awayPeriods.firstDay, lastDay: awayPeriods.lastDay })
      .from(awayPeriods)
      .where(gte(awayPeriods.lastDay, date.toString()))
      .orderBy(asc(awayPeriods.firstDay), asc(awayPeriods.lastDay), asc(awayPeriods.id));
    return {
      ok: true as const,
      household: {
        periods: together.map((period) => ({
          id: period.id,
          from: Temporal.PlainDate.from(period.firstDay),
          to: Temporal.PlainDate.from(period.lastDay),
        })),
        mayManage: can(context.member, { action: 'household.away' }),
      },
      plannable: plannableDays(date),
      unavailableDays: unavailableDays(date, calendar),
      draftsBefore: can(context.member, { action: 'plan.draft' })
        ? await draftsBefore(tx, date)
        : [],
      members: list.map((row) => ({
        id: row.id,
        name: row.name,
        role: row.role,
        absences: away
          .filter((absence) => absence.memberId === row.id)
          .map((absence) => ({
            id: absence.id,
            from: Temporal.PlainDate.from(absence.firstDay),
            to: Temporal.PlainDate.from(absence.lastDay),
          })),
        usuallyAway: wholeDaysAway(
          patterns
            .filter((pattern) => pattern.memberId === row.id)
            .map((pattern) => storedPattern(pattern, date)),
          date,
          28,
          calendar,
        ),
        unavailableUntil: lastDayOf(row.id),
        mayManage: can(context.member, { action: 'availability.manage', member: asMember(row) }),
      })),
    };
  });
}

/**
 * Logs that a head marked the household away, or removed a time it is away: an entry of the
 * activity log without a subject or any day (ADR-0018 §5, clarification). Like the household's
 * settings, it affects everyone, so it is logged before the start too.
 */
async function logAway(
  tx: Transaction,
  context: HouseholdContext,
  action: 'away.added' | 'away.removed',
) {
  await tx.insert(activityLog).values({
    householdId: context.householdId,
    at: new Date(context.clock.now().epochMilliseconds),
    actorId: context.member.id,
    action,
  });
}

type AddAwayPeriodResult =
  /** With the published plans they touch, if any, which stay as they are (ADR-0005 §2). */
  | { ok: true; periodId: string; published?: PublishedAround | undefined }
  /** Only heads mark the household away (ADR-0005 §5), once signed in with two factors. */
  | { ok: false; error: 'not-allowed' }
  /** The days that can't be planned, by the same rule as a member's absence. */
  | { ok: false; error: 'invalid'; fields: AbsenceField[] };

/**
 * Marks a period when the whole household is away together, by a head (ADR-0005 §5). Its days are
 * planned like an absence's: from today up to a year ahead. It may overlap another: plans take
 * their union. The activity log says a head marked the household away, never which days
 * (ADR-0018 §5, clarification).
 */
export async function addAwayPeriod(
  context: HouseholdContext,
  input: unknown,
): Promise<AddAwayPeriodResult> {
  return inHousehold(context.db, context.householdId, async (tx): Promise<AddAwayPeriodResult> => {
    // As settling locks it, so that a week never settles without it.
    const { actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'household.away' })) return { ok: false, error: 'not-allowed' };
    const { firstDay, lastDay } = v.parse(days, input);
    const ends = unplannableEnds({ from: firstDay, to: lastDay }, await today(tx, context));
    // With no end refused, both are days; the last two checks only tell TypeScript so.
    if (ends.length > 0 || !firstDay || !lastDay) {
      return { ok: false, error: 'invalid', fields: ends.map((end) => fieldOf[end]) };
    }
    const [added] = await tx
      .insert(awayPeriods)
      .values({
        householdId: context.householdId,
        firstDay: firstDay.toString(),
        lastDay: lastDay.toString(),
      })
      .returning({ id: awayPeriods.id });
    if (!added) throw new Error('No period away was added.');
    await logAway(tx, context, 'away.added');
    const published = await around(tx, context, { from: firstDay, to: lastDay });
    return { ok: true, periodId: added.id, published };
  });
}

type RemoveAwayPeriodResult =
  /** With the published plans they touch, if any, which stay as they are (ADR-0005 §2). */
  | { ok: true; published?: PublishedAround | undefined }
  | { ok: false; error: 'not-allowed' }
  /** No current or upcoming period away with that id in the household: it may be removed already. */
  | { ok: false; error: 'not-found' };

/**
 * Removes a current or upcoming period when the household is away, by a head (ADR-0005 §5), which
 * the activity log shows as marking it is, never the days (ADR-0018 §5, clarification).
 */
export async function removeAwayPeriod(
  context: HouseholdContext,
  input: unknown,
): Promise<RemoveAwayPeriodResult> {
  const parsed = v.safeParse(v.object({ period: id }), input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  return inHousehold(context.db, context.householdId, async (tx) => {
    // As settling locks it, so that a week never settles with it still there.
    const { actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'household.away' })) {
      return { ok: false as const, error: 'not-allowed' as const };
    }
    const date = await today(tx, context);
    const removed = await tx
      .delete(awayPeriods)
      .where(
        and(eq(awayPeriods.id, parsed.output.period), gte(awayPeriods.lastDay, date.toString())),
      )
      .returning({ firstDay: awayPeriods.firstDay, lastDay: awayPeriods.lastDay });
    const [period] = removed;
    if (!period) return { ok: false as const, error: 'not-found' as const };
    await logAway(tx, context, 'away.removed');
    return { ok: true as const, published: await around(tx, context, stored(period)) };
  });
}
