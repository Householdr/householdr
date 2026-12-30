import {
  activityLog,
  announceChange,
  atVersion,
  households,
  inHousehold,
  members,
  nextVersion,
  type ActivityAction,
  type Transaction,
} from '@householdr/db';
import { can, countries, timeZonesOf } from '@householdr/domain';
import { desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { offeredLanguages } from '../accounts/language';
import { holdHousehold } from './actor';
import { reportTooYoung } from '../accounts/take-over';
import type { Flags } from '../ports';
import { shownName } from './former-members';
import type { HouseholdContext } from './membership';
import { name } from './name';

/** The settings any head can change after setting up (ADR-0007 §2), and their version. */
export interface HouseholdSettings {
  name: string;
  country: string;
  timeZone: string;
  language: string;
  /** What a change is made from (ADR-0019 §5). */
  version: number;
}

/** What changing the settings sends (CODE-12): the time zone is one of the country's. */
const changedSettings = (flags?: Flags) =>
  v.pipe(
    v.object({
      name,
      country: v.picklist(countries),
      timeZone: v.string(),
      language: v.picklist(offeredLanguages(flags)),
      version: v.pipe(v.number(), v.integer(), v.minValue(1)),
    }),
    v.forward(
      v.check(({ country, timeZone }) => timeZonesOf(country).includes(timeZone)),
      ['timeZone'],
    ),
  );

/** A field of the settings' form. */
export type SettingsField = Exclude<keyof HouseholdSettings, 'version'>;

const isField = (key: unknown): key is SettingsField =>
  key === 'name' || key === 'country' || key === 'timeZone' || key === 'language';

/** Each setting, with the entry of the activity log that says it changed (ADR-0018 §5). */
const logged: Record<SettingsField, ActivityAction> = {
  name: 'household.name',
  country: 'household.country',
  timeZone: 'household.timeZone',
  language: 'household.language',
};

/** Every action that changes a setting of the household's, on this form or `plan-settings.ts`. */
const settingActions: ActivityAction[] = [
  ...Object.values(logged),
  'household.planTimes',
  'household.rebalance',
  'household.weekStart',
];

/**
 * Who changed a setting last, not anything else the log shows, such as the start; null if the log
 * doesn't say, or for a former member (ADR-0019 §5).
 */
export async function lastChangedBy(tx: Transaction): Promise<string | null> {
  const [last] = await tx
    .select({ name: shownName() })
    .from(activityLog)
    .leftJoin(members, eq(members.id, activityLog.actorId))
    .where(inArray(activityLog.action, settingActions))
    .orderBy(desc(activityLog.at))
    .limit(1);
  return last?.name ?? null;
}

type HouseholdSettingsResult =
  | { ok: true; settings: HouseholdSettings }
  /** Only heads change them, once signed in with two factors (ADR-0007 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' };

/** The household's settings, for a head to change (ADR-0007 §2). */
export async function householdSettings(
  context: HouseholdContext,
): Promise<HouseholdSettingsResult> {
  if (!can(context.member, { action: 'household.settings' })) {
    return { ok: false, error: 'not-allowed' };
  }
  const [settings] = await inHousehold(context.db, context.householdId, (tx) =>
    tx
      .select({
        name: households.name,
        country: households.country,
        timeZone: households.timeZone,
        language: households.language,
        version: households.version,
      })
      .from(households),
  );
  if (!settings) throw new Error('The household of a member is gone.');
  return { ok: true, settings };
}

type ChangeHouseholdSettingsResult =
  | { ok: true }
  | { ok: false; error: 'not-allowed' }
  /** The fields that aren't valid. */
  | { ok: false; error: 'invalid'; fields: SettingsField[] }
  /**
   * Someone changed them since the form was loaded, so nothing was saved: the current settings, and
   * who changed them last, if the log says (ADR-0019 §5).
   */
  | { ok: false; error: 'conflict'; current: HouseholdSettings; changedBy: string | null };

/**
 * Changes the household's name, country, time zone or language, by a head (ADR-0007 §2), from the
 * version they saw (ADR-0019 §5). The activity log shows each setting that changed, never its
 * value (ADR-0018 §5); a new country's consent age applies from then on (ADR-0010 §9).
 */
export async function changeHouseholdSettings(
  context: HouseholdContext & { flags?: Flags },
  input: unknown,
): Promise<ChangeHouseholdSettingsResult> {
  const parsed = v.safeParse(changedSettings(context.flags), input);
  if (!parsed.success) {
    const keys = parsed.issues.map(({ path }) => path?.[0]?.key).filter(isField);
    return { ok: false, error: 'invalid', fields: [...new Set(keys)] };
  }
  const wanted = parsed.output;
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx) => {
    const { actor } = await holdHousehold(tx, context);
    if (!can(actor, { action: 'household.settings' })) {
      return { ok: false as const, error: 'not-allowed' as const };
    }
    const [current] = await tx
      .select({
        name: households.name,
        country: households.country,
        timeZone: households.timeZone,
        language: households.language,
        version: households.version,
      })
      .from(households);
    if (!current) throw new Error('The household of a member is gone.');
    const conflict = async () => ({
      ok: false as const,
      error: 'conflict' as const,
      current,
      changedBy: await lastChangedBy(tx),
    });
    if (current.version !== wanted.version) return conflict();
    const changed = (['name', 'country', 'timeZone', 'language'] as const).filter(
      (field) => current[field] !== wanted[field],
    );
    if (changed.length === 0) return { ok: true as const };
    const { name, country, timeZone, language } = wanted;
    const [updated] = await tx
      .update(households)
      .set({ name, country, timeZone, language, version: nextVersion(households) })
      .where(atVersion(households, householdId, wanted.version))
      .returning({ id: households.id });
    if (!updated) return conflict();
    if (timeZone !== current.timeZone) {
      // The day from which the next morning e-mail lists the day's reminders stays that day, so
      // none comes twice (ADR-0014 §5, clarification).
      const day = sql`${members.remindersEmailAfter} at time zone ${current.timeZone}`;
      await tx
        .update(members)
        .set({ remindersEmailAfter: sql`(${day}) at time zone ${timeZone}` })
        .where(isNotNull(members.remindersEmailAfter));
    }
    // A child who takes their account over may not have the consent age there (ADR-0043 §5).
    if (country !== current.country) await reportTooYoung(tx, context.clock);
    const at = new Date(context.clock.now().epochMilliseconds);
    await tx.insert(activityLog).values(
      changed.map((field) => ({
        householdId,
        at,
        actorId: context.member.id,
        action: logged[field],
      })),
    );
    await announceChange(tx, 'household', context.member.id);
    return { ok: true as const };
  });
}
