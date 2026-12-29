import {
  activityLog,
  announceChange,
  atVersion,
  households,
  inHousehold,
  nextVersion,
  type ActivityAction,
  type Transaction,
} from '@householdr/db';
import {
  can,
  draftChoices,
  publishChoices,
  rebalanceRates,
  type RebalancePreset,
} from '@householdr/domain';
import * as v from 'valibot';
import type { HouseholdContext } from './membership';
import { lastChangedBy } from './settings';

/** How the household's weeks are planned, for any head to change, and the settings' version. */
export interface PlanSettings {
  /** How many hours before a week it is drafted and published (ADR-0006 §2). */
  draft: number;
  publish: number;
  /** How fast balances even out (ADR-0002 §3). */
  rebalance: RebalancePreset;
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
  draft: v.picklist(draftChoices),
  publish: v.optional(v.picklist(publishChoices)),
  rebalance: v.optional(v.picklist(presets)),
  version: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

const isField = (key: unknown): key is PlanSettingsField =>
  key === 'draft' || key === 'publish' || key === 'rebalance';

const settingsOf = (tx: Transaction) =>
  tx
    .select({
      draft: households.draftHours,
      publish: households.publishHours,
      rebalance: households.rebalance,
      version: households.version,
    })
    .from(households);

type PlanSettingsResult =
  | { ok: true; settings: PlanSettings }
  /** Only heads change them, once signed in with two factors (ADR-0007 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' };

/** How the household's weeks are planned, for a head to change (ADR-0006 §2, ADR-0002 §3). */
export async function planSettings(context: HouseholdContext): Promise<PlanSettingsResult> {
  if (!can(context.member, { action: 'household.settings' })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    const [settings] = await settingsOf(tx);
    if (!settings) throw new Error('The household of a member is gone.');
    return { ok: true as const, settings };
  });
}

type ChangePlanSettingsResult =
  | { ok: true }
  | { ok: false; error: 'not-allowed' }
  /** The fields that aren't valid. */
  | { ok: false; error: 'invalid'; fields: PlanSettingsField[] }
  /**
   * Someone changed the household's settings since the form was loaded, so nothing was saved: the
   * current ones, and who changed them last, if the log says (ADR-0019 §5).
   */
  | { ok: false; error: 'conflict'; current: PlanSettings; changedBy: string | null };

/**
 * Changes when the household's plans are drafted and published (ADR-0006 §2) and how fast balances
 * even out (ADR-0002 §3), by a head, from the version they saw (ADR-0019 §5). Plans that exist stay
 * as they are: the scheduler goes by the new times from its next minute, so it publishes a waiting
 * draft at the new time, or at once if that has passed, and whatever is given to someone from now
 * on, in a draft or this week, goes by the new rate. The activity log shows each that changed,
 * never to what (ADR-0018 §5, clarification).
 */
export async function changePlanSettings(
  context: HouseholdContext,
  input: unknown,
): Promise<ChangePlanSettingsResult> {
  if (!can(context.member, { action: 'household.settings' })) {
    return { ok: false, error: 'not-allowed' };
  }
  const parsed = v.safeParse(changedSettings, input);
  if (!parsed.success) {
    const keys = parsed.issues.map(({ path }) => path?.[0]?.key).filter(isField);
    return { ok: false, error: 'invalid', fields: [...new Set(keys)] };
  }
  const { version } = parsed.output;
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx) => {
    // The lock drafting and publishing take, so neither runs while the times change.
    const [current] = await settingsOf(tx).for('no key update');
    if (!current) throw new Error('The household of a member is gone.');
    const conflict = async () => ({
      ok: false as const,
      error: 'conflict' as const,
      current,
      changedBy: await lastChangedBy(tx),
    });
    if (current.version !== version) return conflict();
    const { draft, publish = current.publish, rebalance = current.rebalance } = parsed.output;
    const changed: ActivityAction[] = [];
    if (draft !== current.draft || publish !== current.publish) {
      changed.push('household.planTimes');
    }
    if (rebalance !== current.rebalance) changed.push('household.rebalance');
    if (changed.length === 0) return { ok: true as const };
    const [updated] = await tx
      .update(households)
      .set({
        draftHours: draft,
        publishHours: publish,
        rebalance,
        version: nextVersion(households),
      })
      .where(atVersion(households, householdId, version))
      .returning({ id: households.id });
    if (!updated) return conflict();
    const at = new Date(context.clock.now().epochMilliseconds);
    await tx
      .insert(activityLog)
      .values(changed.map((action) => ({ householdId, at, actorId: context.member.id, action })));
    await announceChange(tx, 'household', context.member.id);
    return { ok: true as const };
  });
}
