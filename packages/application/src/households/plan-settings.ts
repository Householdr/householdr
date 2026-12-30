import {
  activityLog,
  announceChange,
  atVersion,
  households,
  inHousehold,
  nextVersion,
  plans,
  type ActivityAction,
  type Transaction,
} from '@householdr/db';
import {
  can,
  changeStartDay,
  draftChoices,
  householdDate,
  isStartDayFixed,
  nextPlanWeek,
  planWeek,
  publishChoices,
  rebalanceRates,
  type HouseholdCalendar,
  type RebalancePreset,
} from '@householdr/domain';
import { and, eq, max, notExists } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from './actor';
import { redraftFrom } from '../plans/draft-plan';
import { planningOf, type Planning } from '../plans/planning';
import { settlement } from '../shares/share-changes';
import type { HouseholdContext } from './membership';
import { lastChangedBy } from './settings';

/** How the household's weeks are planned, for any head to change, and the settings' version. */
export interface PlanSettings {
  /** How many hours before a week it is drafted and published (ADR-0006 §2). */
  draft: number;
  publish: number;
  /** How fast balances even out (ADR-0002 §3). */
  rebalance: RebalancePreset;
  /** The day weeks start on, 1 for Monday, once a change that is still to come took effect (§1). */
  weekStart: HouseholdCalendar['weekStartDay'];
  /** What a change is made from: one version for all the household's settings (ADR-0019 §5). */
  version: number;
}

/** A field of the form. */
export type PlanSettingsField = Exclude<keyof PlanSettings, 'version'>;

const presets = Object.keys(rebalanceRates) as RebalancePreset[];

/**
 * What the form sends (CODE-12). What it leaves out stays as it is: alone, there is nobody to publish
 * a plan for or to even out with (ADR-0036 §2, §3).
 */
const changedSettings = v.object({
  weekStart: v.optional(v.picklist([1, 2, 3, 4, 5, 6, 7])),
  draft: v.picklist(draftChoices),
  publish: v.optional(v.picklist(publishChoices)),
  rebalance: v.optional(v.picklist(presets)),
  version: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

const isField = (key: unknown): key is PlanSettingsField =>
  key === 'weekStart' || key === 'draft' || key === 'publish' || key === 'rebalance';

const settingsOf = (tx: Transaction) =>
  tx
    .select({
      draft: households.draftHours,
      publish: households.publishHours,
      rebalance: households.rebalance,
      weekStart: households.weekStartDay,
      version: households.version,
    })
    .from(households);

/** The week of another length a change of start day leads to, while it isn't over (ADR-0006 §1). */
export interface OddWeek {
  start: Temporal.PlainDate;
  /** The day after its last, which weeks start on from then. */
  end: Temporal.PlainDate;
  /** Whether the day can't change: the week is published, or has begun, and isn't settled yet. */
  fixed: boolean;
}

type PlanSettingsResult =
  | { ok: true; settings: PlanSettings; oddWeek: OddWeek | null }
  /** Only heads change them, once signed in with two factors (ADR-0007 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' };

/** How the household's weeks are planned, for a head to change (ADR-0006 §2, ADR-0002 §3). */
export async function planSettings(context: HouseholdContext): Promise<PlanSettingsResult> {
  if (!can(context.member, { action: 'household.settings' })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    const planning = await planningOf(tx);
    const [settings] = await settingsOf(tx);
    if (!settings) throw new Error('The household of a member is gone.');
    const now = context.clock.now();
    return { ok: true as const, settings, oddWeek: await oddWeekOf(tx, planning, now) };
  });
}

/**
 * The first day of the week a change of start day made at `now` would lengthen or shorten: the first
 * without a published plan, never one that has begun (ADR-0006 §1, clarifications).
 */
async function changesFrom(tx: Transaction, planning: Planning, now: Temporal.Instant) {
  const [published] = await tx
    .select({ end: max(plans.weekEnd) })
    .from(plans)
    .where(eq(plans.status, 'published'));
  const days = [nextPlanWeek(now, planning.calendar).start];
  if (planning.firstWeek) days.push(planning.firstWeek);
  if (published?.end) days.push(Temporal.PlainDate.from(published.end));
  return days.reduce((a, b) => (Temporal.PlainDate.compare(a, b) >= 0 ? a : b));
}

/** The odd week at `now`, until it is over and, if it has a published plan, settled. */
async function oddWeekOf(
  tx: Transaction,
  planning: Planning,
  now: Temporal.Instant,
): Promise<OddWeek | null> {
  const { calendar } = planning;
  if (!calendar.change) return null;
  const week = planWeek(calendar.change.from, calendar);
  const [unsettled] = await tx
    .select({ id: plans.id })
    .from(plans)
    .where(
      and(
        eq(plans.weekStart, week.start.toString()),
        eq(plans.status, 'published'),
        notExists(settlement(tx)),
      ),
    );
  const today = householdDate(now, calendar.timeZone);
  const fixed = isStartDayFixed(calendar, await changesFrom(tx, planning, now), {
    today,
    settled: !unsettled,
  });
  return fixed || Temporal.PlainDate.compare(today, week.end) < 0 ? { ...week, fixed } : null;
}

type ChangePlanSettingsResult =
  | { ok: true }
  | { ok: false; error: 'not-allowed' }
  /** The fields that aren't valid, or, for the start day, can't change now (ADR-0006 §1). */
  | { ok: false; error: 'invalid'; fields: PlanSettingsField[] }
  /**
   * Someone changed the household's settings since the form was loaded, so nothing was saved: the
   * current ones, and who changed them last, if the log says (ADR-0019 §5).
   */
  | { ok: false; error: 'conflict'; current: PlanSettings; changedBy: string | null };

/**
 * Changes the day the household's weeks start on (ADR-0006 §1), when its plans are drafted and
 * published (§2) and how fast balances even out (ADR-0002 §3), by a head, from the version they saw
 * (ADR-0019 §5). Another start day makes the first week without a published plan 4 to 10 days long,
 * never one that has begun, and a draft of it is made again. Changing it again before that week is
 * published replaces the change; once it is, the day stays until that week is over and settled.
 *
 * Other plans stay as they are: the scheduler goes by the new times from its next minute, so it
 * publishes a waiting draft at the new time, or at once if that has passed, and whatever is given to
 * someone from now on, in a draft or this week, goes by the new rate. The activity log shows each
 * that changed, never to what (ADR-0018 §5, clarification).
 */
export async function changePlanSettings(
  context: HouseholdContext,
  input: unknown,
): Promise<ChangePlanSettingsResult> {
  const parsed = v.safeParse(changedSettings, input);
  if (!parsed.success) {
    const keys = parsed.issues.map(({ path }) => path?.[0]?.key).filter(isField);
    return { ok: false, error: 'invalid', fields: [...new Set(keys)] };
  }
  const { version } = parsed.output;
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx) => {
    // The lock drafting and publishing take, so neither runs meanwhile.
    const { planning, actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'household.settings' })) {
      return { ok: false as const, error: 'not-allowed' as const };
    }
    const [current] = await settingsOf(tx);
    if (!current) throw new Error('The household of a member is gone.');
    const conflict = async () => ({
      ok: false as const,
      error: 'conflict' as const,
      current,
      changedBy: await lastChangedBy(tx),
    });
    if (current.version !== version) return conflict();
    const {
      weekStart = current.weekStart,
      draft,
      publish = current.publish,
      rebalance = current.rebalance,
    } = parsed.output;
    const now = context.clock.now();
    const changed: ActivityAction[] = [];
    if (draft !== current.draft || publish !== current.publish) {
      changed.push('household.planTimes');
    }
    if (rebalance !== current.rebalance) changed.push('household.rebalance');
    let calendar = { ...planning.calendar, weekStartDay: weekStart };
    let from: Temporal.PlainDate | undefined;
    if (weekStart !== current.weekStart) {
      changed.push('household.weekStart');
      // In setup there is no week to change yet.
      if (planning.firstWeek) {
        if ((await oddWeekOf(tx, planning, now))?.fixed) {
          return { ok: false as const, error: 'invalid' as const, fields: ['weekStart' as const] };
        }
        from = await changesFrom(tx, planning, now);
        calendar = changeStartDay(planning.calendar, weekStart, from);
      }
    }
    if (changed.length === 0) return { ok: true as const };
    const [updated] = await tx
      .update(households)
      .set({
        draftHours: draft,
        publishHours: publish,
        rebalance,
        weekStartDay: weekStart,
        weekStartChangeFrom: calendar.change?.from.toString() ?? null,
        weekStartPreviousDay: calendar.change?.previous ?? null,
        version: nextVersion(households),
      })
      .where(atVersion(households, householdId, version))
      .returning({ id: households.id });
    if (!updated) return conflict();
    if (from) {
      const changedPlanning = { ...planning, calendar, rebalance };
      const drafts = { householdId, planning: changedPlanning, now, from };
      if (await redraftFrom(tx, drafts)) await announceChange(tx, 'draft', context.member.id);
    }
    const at = new Date(now.epochMilliseconds);
    await tx
      .insert(activityLog)
      .values(changed.map((action) => ({ householdId, at, actorId: context.member.id, action })));
    await announceChange(tx, 'household', context.member.id);
    return { ok: true as const };
  });
}
