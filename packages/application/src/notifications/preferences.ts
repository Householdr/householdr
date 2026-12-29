import {
  accounts,
  atVersion,
  nextVersion,
  notificationPreferences,
  type Database,
  type Transaction,
} from '@householdr/db';
import {
  areQuietHours,
  channelChoices,
  channelsWith,
  defaultPreferences,
  managedCategories,
  managedChannelChoices,
  managedPreferences,
  type ChannelChoice,
  type NotificationPreferences,
  type QuietHours,
} from '@householdr/domain';
import { eq, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { canForGuarded, canForOwnAccount } from '../accounts/account';
import type { Clock } from '../ports';

/** What an account's own settings need: the database, and the account signed in. */
export interface AccountContext {
  db: Database;
  account: string;
}

/** The same, or what a guardian needs to choose for a child's managed account, `account`. */
type PreferencesContext = AccountContext | (AccountContext & { guardian: string; clock: Clock });

/** An account's notification preferences, and the version a change is made from (ADR-0019 §5). */
export interface SavedPreferences extends NotificationPreferences {
  /** 0 until the account first saves any. */
  version: number;
}

/** A time of day to the minute, as a form's time field sends it. */
const timeOfDay = v.pipe(
  v.string(),
  v.regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  v.transform((time) => Temporal.PlainTime.from(time)),
);

/** A time of day as it is stored. */
const toTheMinute = (time: Temporal.PlainTime) => time.toString({ smallestUnit: 'minute' });

/** What saving the preferences sends (CODE-12), with these choices: quiet hours that can be kept. */
const changedWith = (choices: readonly ChannelChoice[], byEmail: v.GenericSchema<boolean>) => {
  const channel = v.picklist(choices);
  return v.pipe(
    v.object({
      'plan.published': channel,
      reminders: channel,
      'daily-overview': channel,
      'plan.changed': channel,
      swaps: channel,
      'plan.drafted': channel,
      approvals: channel,
      head: channel,
      'came-of-age': channel,
      quietStart: timeOfDay,
      quietEnd: timeOfDay,
      overviewAt: timeOfDay,
      emailFallback: byEmail,
      weekSummary: byEmail,
      version: v.pipe(v.number(), v.integer(), v.minValue(0)),
    }),
    v.forward(
      v.check(({ quietStart, quietEnd }) => areQuietHours({ start: quietStart, end: quietEnd })),
      ['quietEnd'],
    ),
  );
};
const changedPreferences = changedWith(channelChoices, v.boolean());
/** The same, by a guardian for a child, who gets no e-mail (ADR-0014 §3). */
const changedForChild = changedWith(managedChannelChoices, v.literal(false));

/** A field of the preferences' form. */
export type PreferencesField = Exclude<keyof v.InferOutput<typeof changedPreferences>, 'version'>;

const isField = (key: unknown): key is PreferencesField =>
  typeof key === 'string' &&
  key !== 'version' &&
  Object.hasOwn(changedPreferences.pipe[0].entries, key);

/**
 * Whether these preferences may be set: by the account itself, unless it is managed, whose guardians
 * do (ADR-0014 §3, ADR-0010 §7).
 */
const mayChoose = (context: PreferencesContext, db: Database | Transaction = context.db) =>
  'guardian' in context
    ? canForGuarded(
        { db, clock: context.clock },
        context.guardian,
        'account.notifications',
        context.account,
      )
    : canForOwnAccount(db, context.account, 'account.notifications');

/** The quiet hours of preferences as stored, or the defaults for an account that never saved. */
export function quietHoursOf(row: {
  quietStart: string | null;
  quietEnd: string | null;
}): QuietHours {
  if (!row.quietStart || !row.quietEnd) return defaultPreferences.quietHours;
  return {
    start: Temporal.PlainTime.from(row.quietStart),
    end: Temporal.PlainTime.from(row.quietEnd),
  };
}

/** When the daily overview comes, of preferences as stored, or by default. */
export const overviewTimeOf = ({ overviewAt }: { overviewAt: string | null }) =>
  overviewAt ? Temporal.PlainTime.from(overviewAt) : defaultPreferences.overviewAt;

/**
 * The preferences as stored, or the defaults with version 0 for an account that never saved: a
 * managed account has its own (ADR-0014 §3).
 */
export async function savedOf(
  db: Database | Transaction,
  account: string,
): Promise<SavedPreferences> {
  const [found] = await db
    .select({ managed: accounts.managed, row: notificationPreferences })
    .from(accounts)
    .leftJoin(notificationPreferences, eq(notificationPreferences.accountId, accounts.id))
    .where(eq(accounts.id, account));
  const defaults = found?.managed ? managedPreferences : defaultPreferences;
  const row = found?.row;
  if (!row) return { ...defaults, version: 0 };
  return {
    channels: channelsWith(row.channels, defaults),
    quietHours: quietHoursOf(row),
    overviewAt: overviewTimeOf(row),
    emailFallback: row.emailFallback,
    weekSummarySince:
      row.weekSummarySince &&
      Temporal.Instant.fromEpochMilliseconds(row.weekSummarySince.getTime()),
    version: row.version,
  };
}

/**
 * Writes what a managed account gets notifications of, as it stands, inside `tx`: once its child
 * takes it over, other defaults apply to what it doesn't have (ADR-0014 §3). They do to what only
 * heads get, which a child never chose or got. Its caller holds the account.
 */
export async function keepPreferences(tx: Transaction, account: string) {
  const { channels: all, quietHours, overviewAt, emailFallback } = await savedOf(tx, account);
  const channels = Object.fromEntries(
    managedCategories.map((category) => [category, all[category]]),
  );
  await tx
    .insert(notificationPreferences)
    .values({
      accountId: account,
      channels,
      quietStart: toTheMinute(quietHours.start),
      quietEnd: toTheMinute(quietHours.end),
      overviewAt: toTheMinute(overviewAt),
      emailFallback,
      version: 1,
    })
    .onConflictDoUpdate({ target: notificationPreferences.accountId, set: { channels } });
}

type NotificationPreferencesResult =
  { ok: true; preferences: SavedPreferences } | { ok: false; error: 'not-allowed' };

/**
 * The account's notification preferences, for its settings page (ADR-0014 §3, clarifications): a
 * channel for each category, quiet hours, the daily overview's time, the e-mail fallback and the weekly summary, the defaults
 * until it chooses. A child's managed account has them on its guardians' page.
 */
export async function notificationPreferencesOf(
  context: PreferencesContext,
): Promise<NotificationPreferencesResult> {
  if (!(await mayChoose(context))) return { ok: false, error: 'not-allowed' };
  return { ok: true, preferences: await savedOf(context.db, context.account) };
}

type ChangeNotificationPreferencesResult =
  | { ok: true }
  | { ok: false; error: 'not-allowed' }
  /** The fields that aren't valid. */
  | { ok: false; error: 'invalid'; fields: PreferencesField[] }
  /**
   * Saved from another device, or by another guardian, since the form was loaded, so nothing was
   * (ADR-0019 §5).
   */
  | { ok: false; error: 'conflict'; current: SavedPreferences };

/**
 * Saves the account's notification preferences from the version its form was loaded with
 * (ADR-0014 §3, ADR-0019 §5). They are the account's, apart from any household, so a member of two
 * households sets them once. Of the weekly summary, it keeps since when it is on. A guardian saves
 * those of a child's managed account. The account is held from the check until they are saved, so
 * nobody saves them who may no longer choose.
 */
export async function changeNotificationPreferences(
  context: PreferencesContext & { clock: Clock },
  input: unknown,
): Promise<ChangeNotificationPreferencesResult> {
  return context.db.transaction(async (tx): Promise<ChangeNotificationPreferencesResult> => {
    await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.id, context.account))
      .for('update');
    if (!(await mayChoose(context, tx))) return { ok: false, error: 'not-allowed' };
    const parsed = v.safeParse('guardian' in context ? changedForChild : changedPreferences, input);
    if (!parsed.success) {
      const keys = parsed.issues.map(({ path }) => path?.[0]?.key).filter(isField);
      return { ok: false, error: 'invalid', fields: [...new Set(keys)] };
    }
    const { version, quietStart, quietEnd, overviewAt, emailFallback, weekSummary, ...channels } =
      parsed.output;
    const now = new Date(context.clock.now().epochMilliseconds);
    const values = {
      channels,
      quietStart: toTheMinute(quietStart),
      quietEnd: toTheMinute(quietEnd),
      overviewAt: toTheMinute(overviewAt),
      emailFallback,
    };
    const table = {
      id: notificationPreferences.accountId,
      version: notificationPreferences.version,
    };
    const saved =
      version === 0
        ? // The first save: unless another device saved first.
          await tx
            .insert(notificationPreferences)
            .values({
              accountId: context.account,
              ...values,
              weekSummarySince: weekSummary ? now : null,
              version: 1,
            })
            .onConflictDoNothing()
            .returning({ version: notificationPreferences.version })
        : await tx
            .update(notificationPreferences)
            .set({
              ...values,
              weekSummarySince: weekSummary
                ? sql`coalesce(${notificationPreferences.weekSummarySince}, ${now})`
                : null,
              version: nextVersion(table),
            })
            .where(atVersion(table, context.account, version))
            .returning({ version: notificationPreferences.version });
    if (saved.length > 0) return { ok: true };
    return { ok: false, error: 'conflict', current: await savedOf(tx, context.account) };
  });
}
