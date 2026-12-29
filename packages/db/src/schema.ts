import {
  defaultPlanTimings,
  type CatalogueArea,
  type Constraint,
  type CorrectionReason,
  defaultRebalance,
  type HomePattern,
  type HouseholdCalendar,
  type Interval,
  type NotificationKind,
  type PlanStatus,
  type PlanTask,
  type Reason,
  type RebalancePreset,
  type ReminderKind,
  type Role,
  type SetupStep,
  type TemplateKey,
  type Timing,
  type UnassignedCause,
} from '@householdr/domain';
import { sql, type AnyColumn } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { accounts } from './auth-schema';

/**
 * The household a transaction works in: set by `inHousehold`, empty otherwise, so that without it
 * row-level security shows and accepts nothing (ADR-0008 §9, CODE-17).
 */
const currentHousehold = sql`nullif(current_setting('householdr.household_id', true), '')::uuid`;

/** Rows of `column`'s household only, for reading and for writing (ADR-0008 §9, CODE-17). */
function householdOnly(column: AnyColumn) {
  const own = sql`${column} = ${currentHousehold}`;
  return pgPolicy('household_only', { for: 'all', using: own, withCheck: own });
}

type Weekday = HouseholdCalendar['weekStartDay'];

/** A household and its settings (ADR-0006 §1, ADR-0018 §5). */
export const households = pgTable(
  'households',
  {
    /**
     * A random UUID chosen by the use case that creates the household (CODE-17): row-level security
     * only accepts the new row once the transaction is set to that id.
     */
    id: uuid().primaryKey(),
    name: text().notNull(),
    /** ISO 3166-1 alpha-2, such as `BE`: sets the consent age (ADR-0010 §9). */
    country: text().notNull(),
    /** An offered language, such as `nl`: the culture an invited person starts with (ADR-0016 §2). */
    language: text().notNull(),
    /** An IANA time zone, such as `Europe/Brussels`. */
    timeZone: text().notNull(),
    /** 1 is Monday, 7 is Sunday. */
    weekStartDay: smallint().$type<Weekday>().notNull(),
    /** The latest change of start day: weeks before this date start on `weekStartPreviousDay`. */
    weekStartChangeFrom: date(),
    weekStartPreviousDay: smallint().$type<Weekday>(),
    /**
     * The first day of its first plan week, which Start records; none while it is in setup, when no
     * plan is drafted or published for it (ADR-0007 §2).
     */
    firstPlanWeek: date(),
    /**
     * Whether it started now, with its first plan week drafted at once for the days left: that
     * draft waits for a head to publish it (ADR-0006 §2, ADR-0007 §3, clarifications).
     */
    startedNow: boolean().notNull().default(false),
    /**
     * While it is in setup, the first step that no head finished or skipped, where setting up
     * resumes (ADR-0007 §2, clarification). Step 1 created it, and the last step ends setup.
     */
    setupStep: smallint().$type<SetupStep>().notNull().default(2),
    /**
     * When it closed, as the last adult with an account left or all its heads agreed to delete it:
     * nobody can open it any more, and nothing is planned or sent for it (ADR-0018 §2, ADR-0012 §6,
     * clarifications). None while it is open.
     */
    closedAt: timestamp({ withTimezone: true }),
    /**
     * Since when the 14 days until it is deleted stand still, as every head who can restore it was
     * suspended, and for how many seconds they stood still before (ADR-0012 §6, clarifications).
     */
    deletionStoppedAt: timestamp({ withTimezone: true }),
    deletionStoodStill: integer().notNull().default(0),
    /**
     * The day, in UTC, a member with an account last opened it, or it went on after a pause: only to
     * delete inactive households, and shown to nobody (ADR-0012 §2, §5, clarifications). A household
     * from before this was kept starts with the day it was first kept.
     */
    lastOpenedOn: date()
      .notNull()
      .default(sql`(now() at time zone 'utc')::date`),
    /**
     * The day the e-mail that warns its heads of its deletion was last queued (ADR-0012 §5,
     * clarification). It goes when the household is opened.
     */
    warningQueuedOn: date(),
    /** When plans are drafted and published: hours before the week starts (ADR-0006 §2). */
    draftHours: smallint().notNull().default(defaultPlanTimings.draft),
    publishHours: smallint().notNull().default(defaultPlanTimings.publish),
    /** How fast balances are caught up on (ADR-0002 §3). */
    rebalance: text().$type<RebalancePreset>().notNull().default(defaultRebalance),
    /** Whether it counts in the operator's figures, until a head switches that off (ADR-0052 §5). */
    helpsImprove: boolean().notNull().default(true),
    /**
     * Whether the operator left it out of them, as someone in it objected (ADR-0052 §5, ADR-0012 §6).
     * Nothing in the app shows it, nor the export: that would tell who objected.
     */
    leftOutOfFigures: boolean().notNull().default(false),
    /** From which month it counts in them again, if it ever didn't; never why (ADR-0052 §3, §5). */
    figuresFrom: date(),
    /** For versioned updates (CODE-14, ADR-0023 §1). */
    version: integer().notNull().default(1),
  },
  (t) => [
    householdOnly(t.id),
    check('households_name', sql`${t.name} <> ''`),
    check('households_country', sql`${t.country} ~ '^[A-Z]{2}$'`),
    check('households_language', sql`${t.language} ~ '^[a-z]{2,3}$'`),
    check('households_time_zone', sql`${t.timeZone} <> ''`),
    check('households_week_start_day', sql`${t.weekStartDay} between 1 and 7`),
    check('households_setup_step', sql`${t.setupStep} between 2 and 7`),
    // A change of start day has both its date and its previous day, which differs from the current
    // one and is the weekday of the date (ADR-0006 §1, clarification). Both sides are true or false,
    // never null, which a check would let through.
    check(
      'households_week_start_change',
      sql`(${t.weekStartChangeFrom} is null and ${t.weekStartPreviousDay} is null)
        or (${t.weekStartChangeFrom} is not null and ${t.weekStartPreviousDay} is not null
          and ${t.weekStartPreviousDay} <> ${t.weekStartDay}
          and extract(isodow from ${t.weekStartChangeFrom}) = ${t.weekStartPreviousDay})`,
    ),
    // A draft comes before publishing, which comes at the latest when the week starts.
    check(
      'households_plan_timings',
      sql`${t.publishHours} >= 0 and ${t.draftHours} > ${t.publishHours}`,
    ),
    check('households_rebalance', sql`${t.rebalance} in ('fast', 'normal', 'slow')`),
    // Only a household that has started started now.
    check('households_started_now', sql`not ${t.startedNow} or ${t.firstPlanWeek} is not null`),
  ],
);

/**
 * A member of a household: a profile, which can be linked to an account later (ADR-0005 §1,
 * ADR-0010 §1, §5). Only children have a birth date (ADR-0012 §2), so the switch to adult at 18
 * clears it (ADR-0010 §7).
 */
export const members = pgTable(
  'members',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    /**
     * As the household knows them; empty once a head deleted the profile, or once a former member
     * who shows as "Former member" has no account left that could change that. The record then stays
     * for the household's history alone (ADR-0012 §5, §6).
     */
    name: text().notNull(),
    role: text().$type<Role>().notNull(),
    birthDate: date(),
    /**
     * The account the profile is linked to, if any (ADR-0010 §5). Deleting the account keeps the
     * profile, without it (§10).
     */
    accountId: uuid().references(() => accounts.id, { onDelete: 'set null' }),
    /**
     * The share a head set instead of the default by role and age, in whole percent of a full
     * share; none for the default (ADR-0001 §4). Never a reason for it (ADR-0012 §2).
     */
    sharePercent: smallint(),
    /**
     * When the profile was added to the household, which is when the member joined: a plan drafted
     * before it doesn't include them, so they owe nothing for its week (ADR-0005 §4, ADR-0002 §1,
     * clarifications). The members added before this was kept have the epoch, before any plan.
     */
    joinedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /**
     * When the member left or was removed, which made them a former member: the record stays for
     * the household's history, without an account, share or place in any plan (ADR-0005 §4,
     * clarifications).
     */
    leftAt: timestamp({ withTimezone: true }),
    /**
     * Whether a former member chose to appear under their name in the household's history, rather
     * than as "Former member", which is chosen until they do (ADR-0018 §2, clarification).
     */
    showsName: boolean().notNull().default(false),
    /**
     * The account a former member had, for that account's own pages and export only: it gives it no
     * access and no membership, and the household sees nothing of it (ADR-0018 §2, clarification).
     * It goes with the account.
     */
    formerAccountId: uuid().references(() => accounts.id, { onDelete: 'set null' }),
    /**
     * Whether an account was ever linked to the profile, not which: a head deletes a former
     * member's profile only if none was, and that stays known once the account is gone (ADR-0012
     * §2, §6, clarifications). Former members from before this was kept count as having had one.
     */
    hadAccount: boolean().notNull().default(false),
    /**
     * When an account was last unlinked from the profile, by a head or by a new invitation: exact
     * completion times, and the points of each task, from before it aren't shown to the account linked
     * now (ADR-0030 §3).
     */
    unlinkedAt: timestamp({ withTimezone: true }),
    /**
     * Whether the household's last head named them head as they left, and they haven't yet said
     * whether they take it on: they hold the role meanwhile, and declining passes it on (ADR-0018
     * §2, clarification).
     */
    namedHead: boolean().notNull().default(false),
    /**
     * Whether this head agreed to delete the household: it closes once every head it has now did
     * (ADR-0012 §6, clarification). It stays while the household is closed, for those who can restore
     * it, and goes once the deletion is cancelled or they are no longer head.
     */
    agreedToDelete: boolean().notNull().default(false),
    /**
     * From when their next morning e-mail may list the day's reminders and have the daily overview
     * (ADR-0014 §5, clarification): the start of the day after the last was decided, or a few minutes
     * on if it failed; none until the first is planned, nor while morning e-mails are switched off.
     * Never when one was sent (ADR-0012 §2).
     */
    remindersEmailAfter: timestamp({ withTimezone: true }),
    /**
     * When the plan was published of which they last had a summary by e-mail, so that none comes twice
     * (ADR-0014 §2, clarification). Never when one was sent (ADR-0012 §2); forgotten once it is too
     * late for another.
     */
    weekSummaryOf: timestamp({ withTimezone: true }),
    /** From when a summary that failed may be tried again; none unless one did. */
    weekSummaryRetryAfter: timestamp({ withTimezone: true }),
    /**
     * Whether a head corrected someone else's profile, this one, before the household started: the
     * start entry lists it, and starting clears this (ADR-0018 §5, clarification).
     */
    correctedBeforeStart: boolean().notNull().default(false),
    /**
     * Whether their first round of the comparison game is over, so it isn't offered again: they
     * finished it or skipped it (ADR-0007 §4, clarification). It says nothing of what they answered.
     */
    firstRoundOver: boolean().notNull().default(false),
    /** Whether a child's completions wait for a head to approve them (ADR-0006 §4). */
    needsApproval: boolean().notNull().default(false),
    /**
     * The day a head was told, by an e-mail that was sent, that the household is deleted as nobody
     * opens it (ADR-0012 §5, clarification). It goes when the household is opened.
     */
    deletionDay: date(),
    /** For versioned updates (CODE-14, ADR-0023 §1). */
    version: integer().notNull().default(1),
  },
  (t) => [
    householdOnly(t.householdId),
    index('members_household').on(t.householdId),
    // One profile per household for an account (ADR-0010 §5).
    uniqueIndex('members_account').on(t.householdId, t.accountId),
    index('members_former_account').on(t.formerAccountId),
    // What a row about a member refers to, so that it can only be about one of its own household.
    unique('members_household_member').on(t.householdId, t.id),
    // Only a former member who can never show under a name has none.
    check('members_name', sql`${t.name} <> '' or (${t.leftAt} is not null and not ${t.showsName})`),
    check('members_role', sql`${t.role} in ('head', 'adult', 'child')`),
    check('members_birth_date', sql`(${t.role} = 'child') = (${t.birthDate} is not null)`),
    check('members_share_percent', sql`${t.sharePercent} between 0 and 100`),
    // A former member has no account and no share of their own.
    check(
      'members_former',
      sql`${t.leftAt} is null or (${t.accountId} is null and ${t.sharePercent} is null)`,
    ),
    // Only a child's completions are approved, while they are a member.
    check(
      'members_needs_approval',
      sql`not ${t.needsApproval} or (${t.role} = 'child' and ${t.leftAt} is null)`,
    ),
    // Only a former member has an account they had: a current one's is `account_id`.
    check('members_former_account', sql`${t.formerAccountId} is null or ${t.leftAt} is not null`),
    // Only a current head can be one the last head named and who hasn't answered yet.
    check(
      'members_named_head',
      sql`not ${t.namedHead} or (${t.role} = 'head' and ${t.leftAt} is null)`,
    ),
    // Only a current head agrees to delete the household.
    check(
      'members_agreed_to_delete',
      sql`not ${t.agreedToDelete} or (${t.role} = 'head' and ${t.leftAt} is null)`,
    ),
  ],
);

/**
 * The invitation link of a profile without an account, or of one whose person is invited again
 * (ADR-0010 §5, §8): one per profile, since making a new one replaces the old, and only the hash of
 * its token, which is in the link alone (SEC-7).
 */
export const invitations = pgTable(
  'invitations',
  {
    memberId: uuid()
      .primaryKey()
      .references(() => members.id, { onDelete: 'cascade' }),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    /** The SHA-256 of the link's token, in base64url. */
    tokenHash: text().notNull().unique('invitations_token_hash'),
    /** A link works for 7 days (ADR-0010 §5). */
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    /**
     * The head who invited the person again while the profile has an account: accepting ends that
     * account's link, as done by them (ADR-0030 §3). Null for a profile without an account, and when
     * the operator invited them.
     */
    invitedAgainBy: uuid(),
    /**
     * Whether the operator made it, for a suspended head of a paused household (ADR-0030 §4): it
     * works while the household is paused, and whoever accepts it takes over the head role too.
     */
    byOperator: boolean().notNull().default(false),
  },
  (t) => [
    householdOnly(t.householdId),
    index('invitations_household').on(t.householdId),
    foreignKey({
      name: 'invitations_invited_again_by',
      columns: [t.householdId, t.invitedAgainBy],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
  ],
);

/**
 * The guardians of a child's profile: at first the head who added it (ADR-0010 §9, clarification).
 * They stay while the child has an account, whose own guardians act for it, and have their say in
 * changes to the profile when it has none (§10, clarification; ADR-0029). A guardianship ends with
 * the profile, or with the guardian's account.
 */
export const profileGuardians = pgTable(
  'profile_guardians',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid().notNull(),
    /** The child's profile. */
    memberId: uuid().notNull(),
    /** The guardian: an adult's account with parental responsibility for the child. */
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
  },
  (t) => [
    householdOnly(t.householdId),
    // A profile of the same household (ADR-0008 §9).
    foreignKey({
      name: 'profile_guardians_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    // An account guards a profile once.
    uniqueIndex('profile_guardians_account').on(t.householdId, t.memberId, t.accountId),
  ],
);

/**
 * A parent's consent to their child's use of the service, given when they added the child's
 * profile: who gave it, when, and the text they were shown, in its language (ADR-0010 §9, ADR-0012
 * §2). It is proof that is kept as long as the profile or the child's account exists, plus one year
 * (ADR-0012 §5, clarification), so it is never deleted along with the profile, its household or the
 * account that gave it: the database refuses that while the record refers to them. Deleting the
 * profile detaches the record first, with the child's name and birth date in it, and deleting the
 * account does so with the giver's name and e-mail address (§2, clarification).
 */
export const parentalConsents = pgTable(
  'parental_consents',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid().notNull(),
    /** The child's profile; none once it is deleted. */
    memberId: uuid(),
    /**
     * The child's account it is for, once they have one (ADR-0010 §9, clarification); none for a
     * profile without an account, or once that account is deleted. The record stays in the household
     * it was given in.
     */
    childAccountId: uuid().references(() => accounts.id, { onDelete: 'set null' }),
    /**
     * The child's name and birth date once their profile is deleted, so the record still proves who
     * consented for which child (ADR-0012 §2, clarification). Shown to nobody. No birth date if
     * they had none any more, as an adult.
     */
    childName: text(),
    childBirthDate: date(),
    /**
     * When the profile was deleted, or the child's account if that went later. The record's year
     * counts from it, once there is no such account any more (ADR-0012 §5, clarification).
     */
    profileDeletedAt: timestamp({ withTimezone: true }),
    /**
     * Who gave it: the account of an adult with parental responsibility for the child; none once
     * that account is deleted.
     */
    givenBy: uuid().references(() => accounts.id, { onDelete: 'restrict' }),
    /**
     * That person's name and e-mail address once their account is deleted, so the record still
     * proves who consented (ADR-0012 §2, clarification). Shown to nobody. It doesn't start the
     * record's year (§5, clarification).
     */
    giverName: text(),
    giverEmail: text(),
    givenAt: timestamp({ withTimezone: true }).notNull(),
    /** The sentence they confirmed, exactly as they were shown it. */
    text: text().notNull(),
    /** The language it was in, as a BCP 47 tag such as `nl` (ADR-0016 §2). */
    language: text().notNull(),
  },
  (t) => [
    householdOnly(t.householdId),
    // A profile of the same household (ADR-0008 §9).
    foreignKey({
      name: 'parental_consents_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('restrict'),
    index('parental_consents_household_member').on(t.householdId, t.memberId),
    index('parental_consents_child_account').on(t.childAccountId),
    // Of a profile, or of a deleted one, by the child's name. Each side is true or false, never
    // null, which a check would let through.
    check(
      'parental_consents_child',
      sql`(${t.memberId} is not null and ${t.childName} is null and ${t.childBirthDate} is null
          and ${t.profileDeletedAt} is null)
        or (${t.memberId} is null and ${t.childName} is not null and ${t.childName} <> ''
          and ${t.profileDeletedAt} is not null)`,
    ),
    // Given by an account, or by a deleted one's holder, by name and e-mail address. Each side is
    // true or false, never null, as above. The name is as the account had it, whatever that was, so
    // it never stops the deletion.
    check(
      'parental_consents_giver',
      sql`(${t.givenBy} is not null and ${t.giverName} is null and ${t.giverEmail} is null)
        or (${t.givenBy} is null and ${t.giverName} is not null
          and ${t.giverEmail} is not null and ${t.giverEmail} <> '')`,
    ),
    check('parental_consents_text', sql`${t.text} <> ''`),
    check('parental_consents_language', sql`${t.language} ~ '^[a-z]{2,3}(-[A-Z]{2})?$'`),
  ],
);

/**
 * A share for a period, both days included, which replaces a member's share on the days it covers
 * (ADR-0001 §4, clarifications). A member's never overlap, which adding one checks with the member
 * locked. Never a reason for it (ADR-0012 §2).
 */
export const temporaryShares = pgTable(
  'temporary_shares',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    memberId: uuid()
      .notNull()
      .references(() => members.id, { onDelete: 'cascade' }),
    firstDay: date().notNull(),
    lastDay: date().notNull(),
    /** In whole percent of a full share, as `members.share_percent`. */
    percent: smallint().notNull(),
  },
  (t) => [
    householdOnly(t.householdId),
    index('temporary_shares_member').on(t.householdId, t.memberId, t.firstDay),
    check('temporary_shares_days', sql`${t.firstDay} <= ${t.lastDay}`),
    check('temporary_shares_percent', sql`${t.percent} between 0 and 100`),
  ],
);

/**
 * The share a member had from a plan week on (ADR-0001 §4): a change applies from the next
 * unpublished plan, and settling a week uses the share of that week (ADR-0002 §1, clarification).
 * Kept once the household has started: the first change also keeps the share before it, from the
 * household's first plan week. The share a head had set is kept too when a membership ends, which
 * clears it on the member (ADR-0005 §4). `members.share_percent` stays the share set now.
 */
export const shareChanges = pgTable(
  'share_changes',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    memberId: uuid().notNull(),
    /** The first day of the plan week it applies from. */
    fromWeek: date().notNull(),
    /** As `members.share_percent`: none for the default by role and age. */
    percent: smallint(),
  },
  (t) => [
    householdOnly(t.householdId),
    // A member of its own household: foreign keys are checked past row-level security (CODE-17).
    foreignKey({
      name: 'share_changes_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    // One share from each week on: a second change before that week replaces the first.
    uniqueIndex('share_changes_week').on(t.householdId, t.memberId, t.fromWeek),
    check('share_changes_percent', sql`${t.percent} between 0 and 100`),
  ],
);

/** What an entry of the activity log says was done (ADR-0018 §5). */
export type ActivityAction =
  /** A head changed the household's name, time zone, language or country (ADR-0007 §2). */
  | 'household.name'
  | 'household.timeZone'
  | 'household.language'
  | 'household.country'
  /**
   * A head changed when plans are drafted and published (ADR-0006 §2), how fast balances even out
   * (ADR-0002 §3) or the day weeks start on (ADR-0006 §1), never to what (ADR-0018 §5,
   * clarification).
   */
  | 'household.planTimes'
  | 'household.rebalance'
  /** Whether it counts in the operator's figures (ADR-0052 §5); never when the operator changed it. */
  | 'household.helpImprove'
  | 'household.weekStart'
  /** A head started the household, which ends setting it up (ADR-0007 §2 step 7, §3). */
  | 'household.started'
  /**
   * A member logged a completion that credits another, its subject: on their behalf, or done
   * together (ADR-0006 §4, ADR-0018 §5). One entry per member credited besides the actor.
   */
  | 'completion.logged'
  /** A member undid a completion that credited another, its subject (ADR-0006 §4, clarification). */
  | 'completion.undone'
  /**
   * A member did an occurrence assigned to another, its subject, so it became their own work: a
   * pick-up (ADR-0006 §3, ADR-0018 §5, clarification). One entry per member credited.
   */
  | 'completion.picked-up'
  /**
   * Once the household has started, a head set the share of a member, its subject, or put it back
   * to the default by role and age; their own included (ADR-0001 §4, ADR-0018 §4–§5).
   */
  | 'share.changed'
  /** Once it has started, a head planned a temporary share for its subject (ADR-0001 §4). */
  | 'temporary-share.added'
  /** Once it has started, a head removed a temporary share of its subject's (ADR-0001 §4). */
  | 'temporary-share.removed'
  /**
   * Once it has started, a head planned days away for its subject, a profile without an account,
   * acting for them (ADR-0005 §2, ADR-0018 §4–§5).
   */
  | 'absence.added'
  /** Once it has started, a head removed days away of its subject's, a profile without an account. */
  | 'absence.removed'
  /**
   * Once it has started, a head said its subject, a profile without an account, can't today, acting
   * for them (ADR-0005 §3, ADR-0018 §5, clarification); never until when.
   */
  | 'unavailable.reported'
  /** Once it has started, a head said its subject, a profile without an account, can after all. */
  | 'unavailable.ended'
  /**
   * Once it has started, a head changed when its subject, a profile without an account, is normally
   * here, acting for them (ADR-0005 §2, ADR-0018 §5, clarification); never to what.
   */
  | 'pattern.changed'
  /**
   * A head marked the whole household away for a time, never which days (ADR-0005 §5, ADR-0018 §5,
   * clarification).
   */
  | 'away.added'
  /** A head removed a time the whole household is away, never which days. */
  | 'away.removed'
  /**
   * Once it has started, a head removed its subject, who isn't a head, from the household (ADR-0005
   * §4, ADR-0018 §4–§5, clarifications).
   */
  | 'member.removed'
  /** Once it has started, a head deleted a former member's profile, never whose (ADR-0012 §6). */
  | 'profile.deleted'
  /**
   * A head unlinked its subject's account from their profile, or invited them again and another
   * account accepted, once the household has started (ADR-0010 §5, ADR-0030 §3).
   */
  | 'account.unlinked'
  /**
   * Its subject became head: they accepted a head's proposal (ADR-0010 §3, ADR-0018 §5). It is by
   * the head who proposed them.
   */
  | 'member.promoted'
  /** They became head by the rule, not by anyone's doing (ADR-0018 §2, §8, clarification). */
  | 'member.succeeded'
  /**
   * Once it has started, a head corrected the profile of its subject: a name, role or birth date,
   * never which or to what (ADR-0012 §6, ADR-0018 §5).
   */
  | 'profile.corrected'
  /** A head corrected the balance of its subject, never by how much or why (ADR-0002 §7, ADR-0018 §5). */
  | 'balance.corrected'
  /**
   * Once it has started, a head turned approval of the completions of its subject, a child, on or
   * off (ADR-0006 §4, ADR-0018 §5).
   */
  | 'approval.changed'
  /**
   * Once it has started, a head changed whether a task is always, never or allowed anyway for its
   * subject, their own included; never which task or what was set (ADR-0001 §3, ADR-0018 §5,
   * clarification).
   */
  | 'limits.changed'
  /**
   * A member added a one-off task, named by its name, which every member sees in the task list
   * anyway (ADR-0006 §3, ADR-0018 §5, clarifications).
   */
  | 'one-off.added'
  /** A member removed a one-off task, named by its name. */
  | 'one-off.removed'
  /**
   * A head moved an occurrence of a published plan to its subject, naming its task, which every
   * member sees in the plan anyway (ADR-0006 §3, ADR-0018 §5).
   */
  | 'assignment.given'
  /** A head moved an occurrence of a published plan off its subject, naming its task. */
  | 'assignment.taken'
  /**
   * A head proposed a swap for its subject, a profile without an account, acting for them
   * (ADR-0002 §5, clarification).
   */
  | 'swap.proposed'
  /** A head accepted or declined a swap for its subject, a profile without an account. */
  | 'swap.answered'
  /** A head withdrew a swap they had proposed for its subject, a profile without an account. */
  | 'swap.withdrawn'
  /** A head started deleting the household, confirmed or cancelled it, or restored it (ADR-0012 §6). */
  | 'deletion.started'
  | 'deletion.confirmed'
  | 'deletion.cancelled'
  | 'deletion.restored';

/** The actions whose entries name the task they were about, by its name (ADR-0018 §5). */
const aboutTask = sql.raw(`'one-off.added', 'one-off.removed', 'assignment.given',
  'assignment.taken'`);

/** The actions whose entries name whom they were done to (ADR-0018 §5). */
const toWhom = sql.raw(`'completion.logged', 'completion.undone', 'completion.picked-up',
  'share.changed', 'temporary-share.added', 'temporary-share.removed', 'absence.added',
  'absence.removed', 'unavailable.reported', 'unavailable.ended', 'member.removed',
  'member.promoted', 'member.succeeded', 'assignment.given', 'assignment.taken', 'swap.proposed', 'swap.answered', 'swap.withdrawn', 'profile.corrected',
  'account.unlinked', 'balance.corrected', 'approval.changed',
  'pattern.changed', 'limits.changed'`);

/**
 * What was set before the household started, which its start entry lists
 * (ADR-0007 §2, ADR-0018 §5, clarifications): whose share a head set, as a share of their own or a
 * temporary one, for which profiles without an account days away were planned, by a head acting for
 * them, whose profile a head corrected, and for whom a task has a constraint. Member ids only, never
 * a value: no share, no day, not what was corrected, no task. After the start, each such change is an entry of its own, naming its subject.
 */
export interface SetBeforeStart {
  shares: string[];
  daysAway: string[];
  /** Missing in the entries made before corrections were kept. */
  profiles?: string[];
  /** Missing in the entries made before constraints were logged. */
  limits?: string[];
}

// An entry of the start entry's object that isn't one of its lists of member ids (UUIDs).
const notMemberIds = `$.keyvalue() ? ((@.key != "shares" && @.key != "daysAway" && @.key != "profiles" && @.key != "limits")
  || @.value.type() != "array"
  || exists(@.value[*] ? (@.type() != "string"
    || !(@ like_regex "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"))))`;

/**
 * A head's proposal that another adult with an account becomes head, while it waits for that
 * adult's answer (ADR-0010 §3, clarification). It goes once it is answered or withdrawn, and when
 * either of the two leaves, or stops being who it needs: a head who proposes, an adult who isn't
 * one yet.
 */
export const headProposals = pgTable(
  'head_proposals',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    /** The adult asked to become head. */
    memberId: uuid().notNull(),
    /** The head who proposed them. */
    proposedBy: uuid().notNull(),
    /** Whether that head steps down the moment it is accepted, as they asked to. */
    stepsDown: boolean().notNull(),
  },
  (t) => [
    householdOnly(t.householdId),
    foreignKey({
      name: 'head_proposals_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'head_proposals_proposed_by',
      columns: [t.householdId, t.proposedBy],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    // A member is asked once at a time, whoever proposed them.
    unique('head_proposals_one_each').on(t.householdId, t.memberId),
    check('head_proposals_members', sql`${t.memberId} <> ${t.proposedBy}`),
  ],
);

/**
 * The household's activity log (ADR-0018 §5): who did what to whom, for every member to see. An
 * entry never changes and is never deleted while the household exists: the app's role may only add
 * and read them (`migrate.ts`).
 */
export const activityLog = pgTable(
  'activity_log',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    at: timestamp({ withTimezone: true }).notNull(),
    /** Who did it; none once their profile is deleted, when they show as a former member. */
    actorId: uuid().references(() => members.id, { onDelete: 'set null' }),
    action: text().$type<ActivityAction>().notNull(),
    /**
     * For `household.started`, and only for it: what was set before the start. A member
     * whose profile goes stays in it by id, which then names nobody (ADR-0012 §6).
     */
    setBeforeStart: jsonb().$type<SetBeforeStart>(),
    /**
     * To whom it was done, for the actions that name one; none once their profile is deleted, when
     * they show as a former member (ADR-0012 §6). Never a value, such as a task's points, a share
     * or the days someone is away.
     */
    subjectId: uuid().references(() => members.id, { onDelete: 'set null' }),
    /**
     * For the actions about a task, the task's name as it was then, kept when the task changes or
     * goes; none for any other, and none for a task that followed its template then.
     */
    taskName: text(),
    /**
     * For the actions about a task that followed its template's name then, that template, whose
     * name the entry shows in the reader's language (ADR-0016 §6).
     */
    taskTemplate: text().$type<TemplateKey>(),
  },
  (t) => [
    householdOnly(t.householdId),
    index('activity_log_household_at').on(t.householdId, t.at),
    check(
      'activity_log_action',
      sql`${t.action} in ('household.name', 'household.timeZone', 'household.language',
        'household.country', 'household.planTimes', 'household.rebalance',
        'household.weekStart', 'household.helpImprove', 'household.started', 'completion.logged', 'completion.undone',
        'completion.picked-up', 'share.changed', 'temporary-share.added',
        'temporary-share.removed', 'absence.added', 'absence.removed', 'unavailable.reported',
        'unavailable.ended', 'away.added', 'away.removed', 'member.removed', 'one-off.added',
        'one-off.removed', 'assignment.given', 'assignment.taken', 'swap.proposed',
        'swap.answered', 'swap.withdrawn', 'profile.corrected', 'member.promoted',
        'profile.deleted', 'account.unlinked', 'member.succeeded', 'balance.corrected',
        'deletion.started', 'deletion.confirmed', 'deletion.cancelled',
        'deletion.restored', 'approval.changed', 'pattern.changed', 'limits.changed')`,
    ),
    // The actions about a task name it, and only they.
    check(
      'activity_log_task_name',
      sql`(${t.action} in (${aboutTask})) = (${t.taskName} is not null or ${t.taskTemplate} is not null)
        and (${t.taskName} is null or ${t.taskTemplate} is null)`,
    ),
    // Only the actions done to someone name them. One way only: a subject whose profile goes
    // leaves the entry without them.
    check('activity_log_subject', sql`${t.subjectId} is null or ${t.action} in (${toWhom})`),
    // The start entry, and only it, lists what was set before the start: lists of member ids,
    // and nothing else, so never a value (ADR-0018 §5).
    check(
      'activity_log_set_before_start',
      sql`(${t.action} = 'household.started') = (${t.setBeforeStart} is not null)
        and case
          when ${t.setBeforeStart} is null then true
          when jsonb_typeof(${t.setBeforeStart}) <> 'object' then false
          else ${t.setBeforeStart} ?& array['shares', 'daysAway']
            and not jsonb_path_exists(${t.setBeforeStart}, ${sql.raw(`'${notMemberIds}'`)})
        end`,
    ),
  ],
);

/**
 * A rule of a schedule as stored: the domain's `Rule`, with its dates as ISO strings (ADR-0004 §2).
 */
export interface StoredRule {
  /** An RFC 5545 `RRULE` without `DTSTART`, such as `FREQ=WEEKLY;INTERVAL=2`. */
  rrule: string;
  /** `YYYY-MM-DD`. */
  start: string;
  /** A yearly range from `MM-DD` to `MM-DD`, both included, which may wrap around new year. */
  season?: { from: string; to: string };
}

// Every rule is an object with an RRULE and a start date, and a season has both its ends.
const wellFormedRules = `$[*] ? (
  @.type() != "object"
  || !exists(@.rrule ? (@.type() == "string" && @ != ""))
  || !exists(@.start ? (@ like_regex "^[0-9]{4}-[0-9]{2}-[0-9]{2}$"))
  || (exists(@.season) && !(exists(@.season.from ? (@ like_regex "^[0-9]{2}-[0-9]{2}$"))
    && exists(@.season.to ? (@ like_regex "^[0-9]{2}-[0-9]{2}$"))))
)`;

/**
 * What produces the dates of tasks, and can be shared by several (ADR-0004 §1, §2): its rules, each
 * within its season, plus extra dates, minus exception dates. A task on a simple frequency has one
 * of its own, with a single rule (§3).
 */
export const schedules = pgTable(
  'schedules',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    rules: jsonb().$type<StoredRule[]>().notNull(),
    extraDates: date()
      .array()
      .notNull()
      .default(sql`'{}'`),
    exceptionDates: date()
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** For versioned updates (CODE-14, ADR-0019 §5). */
    version: integer().notNull().default(1),
  },
  (t) => [
    householdOnly(t.householdId),
    // Tasks refer to a schedule together with their household, so never to another's.
    unique('schedules_household_id').on(t.householdId, t.id),
    check(
      'schedules_rules',
      sql`jsonb_typeof(${t.rules}) = 'array'
        and not jsonb_path_exists(${t.rules}, ${sql.raw(`'${wellFormedRules}'`)})`,
    ),
    // A schedule produces dates: from a rule, or from extra dates only, as an imported calendar
    // would (ADR-0004, Future).
    check('schedules_dates', sql`${t.rules} <> '[]'::jsonb or cardinality(${t.extraDates}) > 0`),
  ],
);

/**
 * A room or part of the home that groups the household's tasks (ADR-0001 §1, clarification): a
 * name heads give it, unlike the household's other areas whatever the case, or a catalogue area
 * that adding a template brought, whose name follows the reader until a head renames it (ADR-0007
 * §6). It has no effect on allocation; removing it leaves its tasks without one.
 */
export const areas = pgTable(
  'areas',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    /**
     * As typed: household content is never translated (ADR-0016 §6). None while a catalogue area
     * follows the reader's language.
     */
    name: text(),
    /** The catalogue area it came from, if any: once in each household (ADR-0007 §6). */
    template: text().$type<CatalogueArea>(),
  },
  (t) => [
    householdOnly(t.householdId),
    // What a task refers to, so that it can only be in an area of its own household.
    unique('areas_household_area').on(t.householdId, t.id),
    uniqueIndex('areas_household_name').on(t.householdId, sql`lower(${t.name})`),
    uniqueIndex('areas_household_template').on(t.householdId, t.template),
    check(
      'areas_name',
      sql`(${t.name} is not null and ${t.name} <> '' and char_length(${t.name}) <= 50)
        or (${t.name} is null and ${t.template} is not null)`,
    ),
  ],
);

/**
 * A chore of the household (ADR-0001 §1): its name, how long one occurrence takes, where its dates
 * come from, how a date becomes an occurrence window, and what happens to an occurrence that isn't
 * done. Its dates come from a schedule (ADR-0004 §2); for a "since last done" task, from its last
 * completion, `every` so long after it, and from `start` while it was never done (§8); or, for a
 * one-off task, from its one date (§4). Children below its minimum age don't take it unless a head
 * allows it (ADR-0001 §3); its next occurrence of a linked task goes to the same member (§7). It
 * may be in one of the household's areas (§1).
 */
export const tasks = pgTable(
  'tasks',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    /**
     * As typed: household content is never translated (ADR-0016 §6). None while a template's copy
     * follows its template's name in the reader's language, until a head renames it.
     */
    name: text(),
    /** The template it is a copy of, if any (ADR-0007 §6, ADR-0016 §6). */
    template: text().$type<TemplateKey>(),
    /** Whole minutes for one occurrence, within the domain's `taskDuration` (ADR-0001 §5). */
    duration: integer().notNull(),
    /** None for a "since last done" task. */
    scheduleId: uuid(),
    /** For a "since last done" task: how long after its last completion it is due (ADR-0004 §8). */
    everyCount: integer(),
    everyUnit: text().$type<Interval['unit']>(),
    /** For a "since last done" task: when it is due while it was never done (ADR-0004 §8). */
    start: date(),
    /** For a one-off task: its date, and the last day it can be done on, if any (ADR-0004 §4). */
    once: date(),
    deadline: date(),
    /**
     * For a one-off task: the member who added it, who may change or remove it until it is done
     * (ADR-0006 §3, clarification).
     */
    addedBy: uuid(),
    /**
     * Removed by a head after it was planned (ADR-0001 §1, clarification): it is out of the task
     * list and never planned again, while its done work and past plans keep it by its name.
     */
    removed: boolean().notNull().default(false),
    /** ADR-0004 §4; a "since last done" task is flexible within the week it is due in (§8). */
    timing: text().$type<Timing['kind']>().notNull(),
    /**
     * For a fixed task: its window, from a day before or after the schedule date at a local time to
     * another (ADR-0004 §4, clarification).
     */
    windowFromDay: smallint(),
    windowFromTime: time(),
    windowToDay: smallint(),
    windowToTime: time(),
    /** ADR-0002 §2. */
    onMiss: text().$type<PlanTask['onMiss']>().notNull(),
    /** In whole years, if it has one (ADR-0001 §3, clarification). */
    minimumAge: smallint(),
    /**
     * The burden every member's estimate of it starts from (ADR-0003 §2): a template's copy its
     * seed burden as it was when the copy was added, which later catalogue changes leave alone
     * (ADR-0007 §4, §6); any other task the neutral 1.0; or else what a head made of it (§3c).
     */
    prior: doublePrecision().notNull().default(1),
    /**
     * The task whose next occurrence goes to whoever does this one, if any (ADR-0001 §7,
     * clarification). Removing that task clears it.
     */
    linkedTo: uuid(),
    /** The area it is in, if any (ADR-0001 §1, clarification). */
    areaId: uuid(),
    /** For versioned updates (CODE-14, ADR-0019 §5). */
    version: integer().notNull().default(1),
  },
  (t) => [
    householdOnly(t.householdId),
    // A schedule of the task's own household, kept while a task uses it.
    foreignKey({
      name: 'tasks_schedule',
      columns: [t.householdId, t.scheduleId],
      foreignColumns: [schedules.householdId, schedules.id],
    }),
    index('tasks_household_schedule').on(t.householdId, t.scheduleId),
    // What a row about a task refers to, so that it can only be about one of its own household.
    unique('tasks_household_task').on(t.householdId, t.id),
    check(
      'tasks_name',
      sql`(${t.name} is not null and ${t.name} <> '') or (${t.name} is null and ${t.template} is not null)`,
    ),
    check('tasks_duration', sql`${t.duration} between 1 and 1440`),
    check('tasks_timing', sql`${t.timing} in ('flexible', 'floating', 'fixed')`),
    // A fixed task has a window within 3 days of its date, and only a fixed task has one (ADR-0004
    // §4, clarification); the use cases check that it ends after it starts.
    check(
      'tasks_window',
      sql`(${t.timing} = 'fixed') = (${t.windowFromDay} is not null and ${t.windowFromTime} is not null
          and ${t.windowToDay} is not null and ${t.windowToTime} is not null)
        and (${t.windowFromDay} is null or ${t.windowFromDay} between -3 and 3)
        and (${t.windowToDay} is null or ${t.windowToDay} between -3 and 3)`,
    ),
    check('tasks_on_miss', sql`${t.onMiss} in ('roll over', 'lapse')`),
    check('tasks_minimum_age', sql`${t.minimumAge} is null or ${t.minimumAge} between 1 and 17`),
    check('tasks_prior', sql`${t.prior} > 0`),
    // Another task of its own household, never itself.
    foreignKey({
      name: 'tasks_linked_to',
      columns: [t.householdId, t.linkedTo],
      foreignColumns: [t.householdId, t.id],
    }),
    check('tasks_linked_to_other', sql`${t.linkedTo} <> ${t.id}`),
    // An area of its own household.
    foreignKey({
      name: 'tasks_area',
      columns: [t.householdId, t.areaId],
      foreignColumns: [areas.householdId, areas.id],
    }),
    // On a schedule; "since last done": flexible, always rolling over, within a year (§8); or a
    // one-off, flexible within its week or up to its deadline (§4), added by a member.
    check(
      'tasks_recurrence',
      sql`(${t.scheduleId} is not null and ${t.everyCount} is null and ${t.everyUnit} is null
          and ${t.start} is null and ${t.once} is null)
        or (${t.scheduleId} is null and ${t.timing} = 'flexible' and ${t.onMiss} = 'roll over'
          and ${t.once} is null
          and ${t.start} is not null and (${t.everyUnit} = 'days' and ${t.everyCount} between 1 and 365
            or ${t.everyUnit} = 'weeks' and ${t.everyCount} between 1 and 52
            or ${t.everyUnit} = 'months' and ${t.everyCount} between 1 and 12))
        or (${t.scheduleId} is null and ${t.everyCount} is null and ${t.everyUnit} is null
          and ${t.start} is null and ${t.timing} = 'flexible' and ${t.once} is not null
          and ${t.addedBy} is not null)`,
    ),
    check('tasks_deadline', sql`${t.deadline} is null or ${t.once} <= ${t.deadline}`),
    // Only a one-off task has a deadline or a member who added it.
    check(
      'tasks_one_off',
      sql`${t.once} is not null or (${t.deadline} is null and ${t.addedBy} is null)`,
    ),
    foreignKey({
      name: 'tasks_added_by',
      columns: [t.householdId, t.addedBy],
      foreignColumns: [members.householdId, members.id],
    }),
  ],
);

/**
 * One answer of a member in the comparison game: which of two tasks is harder for them (ADR-0003
 * §3a), and when they gave it. It is burden evidence, which only the member sees (ADR-0012 §2–§3):
 * row-level security keeps households apart, and the use cases keep each member to their own rows.
 * It goes with the member's profile, with either task and with the household (ADR-0012 §5).
 */
export const comparisons = pgTable(
  'comparisons',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid().notNull(),
    /** Whose evidence it is. */
    memberId: uuid().notNull(),
    harderTaskId: uuid().notNull(),
    easierTaskId: uuid().notNull(),
    answeredAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    householdOnly(t.householdId),
    // A member and tasks of the same household (ADR-0008 §9).
    foreignKey({
      name: 'comparisons_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'comparisons_harder_task',
      columns: [t.householdId, t.harderTaskId],
      foreignColumns: [tasks.householdId, tasks.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'comparisons_easier_task',
      columns: [t.householdId, t.easierTaskId],
      foreignColumns: [tasks.householdId, tasks.id],
    }).onDelete('cascade'),
    index('comparisons_household_member').on(t.householdId, t.memberId),
    index('comparisons_household_harder_task').on(t.householdId, t.harderTaskId),
    index('comparisons_household_easier_task').on(t.householdId, t.easierTaskId),
    check('comparisons_two_tasks', sql`${t.harderTaskId} <> ${t.easierTaskId}`),
  ],
);

/**
 * A member's planned absence (ADR-0005 §2): the domain's `Absence`, from `firstDay` to `lastDay`,
 * whole days in the household's time zone, both included. No reason, place or detail is asked or
 * stored (ADR-0012 §2, ADR-0018 §3). It goes with the member's profile.
 */
export const absences = pgTable(
  'absences',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    memberId: uuid().notNull(),
    firstDay: date().notNull(),
    lastDay: date().notNull(),
  },
  (t) => [
    householdOnly(t.householdId),
    // A member of its own household: foreign keys are checked past row-level security (CODE-17).
    foreignKey({
      name: 'absences_member_household',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    // Who is away in a range of days: those whose last day is in or after it (ADR-0001 §6).
    index('absences_household_days').on(t.householdId, t.lastDay, t.firstDay),
    // For a member's absences to go with their profile without reading the whole table.
    index('absences_member').on(t.memberId),
    check('absences_days', sql`${t.lastDay} >= ${t.firstDay}`),
  ],
);

/**
 * A member's sudden unavailability, "I can't today" (ADR-0005 §2–§3): from when it was reported up
 * to the end of the day they picked, or to when they said "I can after all" (ADR-0005 §3,
 * clarification). No reason is asked or stored (ADR-0012 §2), and others see only its days
 * (ADR-0018 §3). It goes with the member's profile.
 */
export const unavailabilities = pgTable(
  'unavailabilities',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    memberId: uuid().notNull(),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    householdOnly(t.householdId),
    // A member of its own household: foreign keys are checked past row-level security (CODE-17).
    foreignKey({
      name: 'unavailabilities_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    // Who can't in a span of time: those that end in or after it (ADR-0001 §6).
    index('unavailabilities_household_ends').on(t.householdId, t.endsAt),
    check('unavailabilities_times', sql`${t.startsAt} < ${t.endsAt}`),
  ],
);

/**
 * When a member is normally here (ADR-0005 §2, clarification): the domain's `HomePattern`, and the
 * days it counts on, from `firstDay` up to and including `lastDay`, or for good. A change ends one
 * and starts the next, so a week not settled yet keeps the days as they were. Only the member, and
 * heads for a child or a profile without an account, see its days and times (ADR-0018 §3); no reason
 * is asked or stored (ADR-0012 §2). It goes with the member's profile.
 */
export const availabilityPatterns = pgTable(
  'availability_patterns',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    memberId: uuid().notNull(),
    kind: text().$type<HomePattern['kind']>().notNull(),
    /** For `days`, the days they are here; for `week`, the one it starts on. */
    days: smallint().array().$type<Weekday[]>().notNull(),
    /** For `fortnight`: a day it starts on. */
    start: date(),
    /** For `week` and `fortnight`: the day it ends on. */
    toDay: smallint().$type<Weekday>(),
    fromTime: time().notNull(),
    toTime: time().notNull(),
    firstDay: date().notNull(),
    lastDay: date(),
  },
  (t) => [
    householdOnly(t.householdId),
    // A member of its own household: foreign keys are checked past row-level security (CODE-17).
    foreignKey({
      name: 'availability_patterns_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    index('availability_patterns_household_member').on(t.householdId, t.memberId),
    // One at a time.
    uniqueIndex('availability_patterns_current')
      .on(t.memberId)
      .where(sql`${t.lastDay} is null`),
    check('availability_patterns_dates', sql`${t.lastDay} >= ${t.firstDay}`),
    check(
      'availability_patterns_shape',
      sql`${t.days} <@ '{1,2,3,4,5,6,7}'::smallint[] and (${t.toDay} is null or ${t.toDay} between 1 and 7)
        and case ${t.kind}
          when 'days' then cardinality(${t.days}) > 0 and ${t.start} is null and ${t.toDay} is null
          when 'week' then cardinality(${t.days}) = 1 and ${t.start} is null and ${t.toDay} is not null
          when 'fortnight' then cardinality(${t.days}) = 0 and ${t.start} is not null
            and ${t.toDay} is not null
          else false
        end`,
    ),
  ],
);

/**
 * A head's setting for one task and one member (ADR-0001 §1, §3 with its clarification): always
 * theirs, never theirs, or allowed below the task's minimum age, the domain's `Constraint`. A member
 * without one takes the task if they fit. Only the heads, the member themselves and a child's
 * guardians see them (ADR-0039 §1). It goes with the task or the member.
 */
export const taskConstraints = pgTable(
  'task_constraints',
  {
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    taskId: uuid().notNull(),
    memberId: uuid().notNull(),
    constraint: text().$type<Constraint>().notNull(),
  },
  (t) => [
    householdOnly(t.householdId),
    primaryKey({ columns: [t.taskId, t.memberId] }),
    // A task and a member of its own household: foreign keys are checked past row-level security
    // (CODE-17).
    foreignKey({
      name: 'task_constraints_task_household',
      columns: [t.householdId, t.taskId],
      foreignColumns: [tasks.householdId, tasks.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'task_constraints_member_household',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    // For a member's constraints to go with their profile without reading the whole table.
    index('task_constraints_member').on(t.memberId),
    check('task_constraints_constraint', sql`${t.constraint} in ('bound', 'excluded', 'allowed')`),
  ],
);

/**
 * A period when the whole household is away together, such as a family holiday (ADR-0005 §5): whole
 * days in the household's time zone, both included. Weeks entirely inside it get no plan, and
 * occurrences whose whole window falls inside it are skipped.
 */
export const awayPeriods = pgTable(
  'away_periods',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    firstDay: date().notNull(),
    lastDay: date().notNull(),
  },
  (t) => [
    householdOnly(t.householdId),
    // The periods that touch a range of days: those whose last day is in or after it.
    index('away_periods_household_days').on(t.householdId, t.lastDay, t.firstDay),
    check('away_periods_days', sql`${t.lastDay} >= ${t.firstDay}`),
  ],
);

/**
 * A household's plan for one plan week (ADR-0001 §1, ADR-0006 §1–§2): from 00:00 on `weekStart` up
 * to 00:00 on `weekEnd` in the household's time zone, seven days, or 4 to 10 for the transition week
 * after a change of start day. A draft only heads see, then published and frozen (ADR-0006 §3).
 * A week the household is away for entirely has none (ADR-0005 §5).
 */
export const plans = pgTable(
  'plans',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    weekStart: date().notNull(),
    weekEnd: date().notNull(),
    status: text().$type<PlanStatus>().notNull(),
    /** When the allocator last drafted it. */
    draftedAt: timestamp({ withTimezone: true }).notNull(),
    /** When it was published: by the scheduler at its time, or earlier by a head. */
    publishedAt: timestamp({ withTimezone: true }),
    /**
     * Whether days away in its week changed since it was drafted, never whose or when: heads can draft
     * it again (ADR-0005 §2, ADR-0006 §2).
     */
    awayChanged: boolean().notNull().default(false),
    /** A head publishes the draft they saw (ADR-0019 §5); drafting it again moves it on. */
    version: integer().notNull().default(1),
  },
  (t) => [
    householdOnly(t.householdId),
    unique('plans_household_id').on(t.householdId, t.id),
    // One plan a week, found by its first day.
    unique('plans_week').on(t.householdId, t.weekStart),
    check('plans_week_length', sql`${t.weekEnd} - ${t.weekStart} between 4 and 10`),
    check('plans_status', sql`${t.status} in ('draft', 'published')`),
    check('plans_published', sql`(${t.status} = 'published') = (${t.publishedAt} is not null)`),
  ],
);

/** Where an occurrence is: still to do, done, closed as missed, or skipped as away. */
export type OccurrenceStatus = 'open' | 'done' | 'missed' | 'away';

/**
 * One concrete instance of a task, with its own window (ADR-0001 §1, ADR-0004 §4), as `occurrences`
 * gives it: for a floating one, the weeks it may float over, not the week it was planned in. Its
 * task and schedule date are who it is, across drafts and weeks: the domain names it
 * `task@date`. It outlives the plans it is in: an open one goes back into the next week's pool, and
 * closes as missed by its task's on-miss policy (ADR-0002 §2), or as away when its whole window
 * falls while the household is away (ADR-0005 §5). It is done once completed (ADR-0006 §4).
 */
export const occurrences = pgTable(
  'occurrences',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    taskId: uuid().notNull(),
    /**
     * Its schedule date, in the household's time zone. None for extra work, which no schedule or plan
     * has and is stored as it is done (ADR-0002 §4): so it never counts among a task's dates.
     */
    date: date(),
    windowStart: timestamp({ withTimezone: true }).notNull(),
    windowEnd: timestamp({ withTimezone: true }).notNull(),
    status: text().$type<OccurrenceStatus>().notNull().default('open'),
    /**
     * The plan that closes it as missed: the one whose draft doesn't carry it on, being a lapsing
     * one whose window has ended by then, or a rolling one a new occurrence of its task replaces
     * (ADR-0002 §2). Drafting sets it and drafting again clears it; the occurrence stays open, its
     * own week's work, until that plan's week begins, when it closes if nobody did it.
     */
    closedByPlan: uuid(),
    /**
     * For a fixed task's, which of its reminders were decided, whether one came or not, so none
     * is decided twice (ADR-0014 §7). Never when, nor whom it went to.
     */
    settledReminders: text().array().$type<ReminderKind[]>().notNull().default([]),
    /**
     * For one of several people's reminders (ADR-0014 §2, clarification), for whom each kind was
     * decided so far, as each has their own quiet hours: until it was for all, and is in
     * `settledReminders`.
     */
    settledFor: jsonb().$type<Partial<Record<ReminderKind, string[]>>>().notNull().default({}),
    /**
     * For a fixed task's, the members whose morning e-mails listed it, so that each lists it once
     * (ADR-0014 §5, clarification): whoever has it, or who gets their reminders (§2, clarification),
     * each until they no longer do, their membership ends or its window has closed.
     */
    listedTo: uuid().array().notNull().default([]),
    /** Whose it was as they listed it: `listedTo` counts only while it still is. */
    listedFor: uuid().references(() => members.id, { onDelete: 'set null' }),
  },
  (t) => [
    householdOnly(t.householdId),
    unique('occurrences_household_id').on(t.householdId, t.id),
    unique('occurrences_task_date').on(t.householdId, t.taskId, t.date),
    // A task of the occurrence's own household, kept while it has occurrences.
    foreignKey({
      name: 'occurrences_task',
      columns: [t.householdId, t.taskId],
      foreignColumns: [tasks.householdId, tasks.id],
    }),
    foreignKey({
      name: 'occurrences_closed_by_plan',
      columns: [t.householdId, t.closedByPlan],
      foreignColumns: [plans.householdId, plans.id],
    }),
    // The open ones, which every draft reads as the pool from earlier weeks.
    index('occurrences_household_status').on(t.householdId, t.status),
    // Those whose window is still open, which the reminders' tick reads every minute.
    index('occurrences_window_end').on(t.householdId, t.windowEnd),
    // The few that a morning e-mail listed.
    index('occurrences_listed_to')
      .on(t.householdId)
      .where(sql`${t.listedTo} <> '{}'`),
    index('occurrences_listed_for')
      .on(t.listedFor)
      .where(sql`${t.listedFor} is not null`),
    check('occurrences_window', sql`${t.windowStart} < ${t.windowEnd}`),
    check('occurrences_settled_reminders', sql`${t.settledReminders} <@ array['start', 'nudge']`),
    check('occurrences_status', sql`${t.status} in ('open', 'done', 'missed', 'away')`),
    check('occurrences_extra', sql`${t.date} is not null or ${t.status} = 'done'`),
    // A closed one names the plan that closed it; an open or done one may name the plan that will.
    check(
      'occurrences_closed',
      sql`${t.status} not in ('missed', 'away') or ${t.closedByPlan} is not null`,
    ),
  ],
);

/** The schedule date of an occurrence that can't be extra work, such as an open one or a plan's. */
export const scheduleDate = sql<string>`${occurrences.date}`.mapWith(occurrences.date);

/**
 * An occurrence in a plan (ADR-0001 §1, §7): given to a member, with the points it costs them and
 * the reason it went to them, or left unassigned with the cause, which heads see (ADR-0001 §7,
 * clarification). Its window is the one in this plan, which for an occurrence from an earlier week
 * or a floating one is part of its own. Heads' changes to a draft go by its version (ADR-0019 §5).
 */
export const assignments = pgTable(
  'assignments',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    planId: uuid().notNull(),
    occurrenceId: uuid().notNull(),
    windowStart: timestamp({ withTimezone: true }).notNull(),
    windowEnd: timestamp({ withTimezone: true }).notNull(),
    memberId: uuid(),
    /** Points: the task's minutes times the member's burden (ADR-0001 §5). */
    cost: doublePrecision(),
    reason: text().$type<Reason>(),
    unassignedCause: text().$type<UnassignedCause>(),
    /**
     * The day it went to its member without notice, in the household's time zone, whose morning
     * e-mail leaves it out (ADR-0014 §2, clarification), also as nobody's that is the only member's
     * from then on (ADR-0036 §2); forgotten once that day is over.
     */
    unlistedOn: date(),
    /** For versioned updates (CODE-14, ADR-0019 §5). */
    version: integer().notNull().default(1),
  },
  (t) => [
    householdOnly(t.householdId),
    // An occurrence is in a plan once.
    unique('assignments_plan_occurrence').on(t.planId, t.occurrenceId),
    // Swaps refer to it together with its household, so never to another's.
    unique('assignments_household_id').on(t.householdId, t.id),
    // The plans an occurrence is in, which tell whether it was planned before.
    index('assignments_occurrence_plans').on(t.occurrenceId),
    // The few that a day's morning e-mails leave out.
    index('assignments_unlisted')
      .on(t.householdId)
      .where(sql`${t.unlistedOn} is not null`),
    // A plan of the household's own, whose assignments go with it.
    foreignKey({
      name: 'assignments_plan',
      columns: [t.householdId, t.planId],
      foreignColumns: [plans.householdId, plans.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'assignments_occurrence',
      columns: [t.householdId, t.occurrenceId],
      foreignColumns: [occurrences.householdId, occurrences.id],
    }),
    foreignKey({
      name: 'assignments_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }),
    check('assignments_window', sql`${t.windowStart} < ${t.windowEnd}`),
    // Given to a member with its cost and reason, or unassigned with its cause.
    check(
      'assignments_assigned',
      sql`(${t.memberId} is not null and ${t.cost} is not null and ${t.reason} is not null
          and ${t.unassignedCause} is null)
        or (${t.memberId} is null and ${t.cost} is null and ${t.reason} is null
          and ${t.unassignedCause} is not null)`,
    ),
    check('assignments_cost', sql`${t.cost} >= 0`),
    check(
      'assignments_reason',
      sql`${t.reason} in ('bound', 'assigned by head', 'linked', 'only eligible member',
        'lowest relative load', 'catching up', 're-allocated: member unavailable', 'swapped',
        'someone else had it twice')`,
    ),
    check(
      'assignments_unassigned_cause',
      sql`${t.unassignedCause} in ('nobody eligible', 'bound member not eligible',
        'linked member not eligible', 'unassigned by head')`,
    ),
  ],
);

/** Where a swap stands (ADR-0002 §5). */
export type SwapStatus = 'pending' | 'accepted' | 'declined' | 'void';

/**
 * A swap (ADR-0002 §5): a proposal from one member to another of an occurrence of theirs in a
 * published plan, for one of the other's (a trade) or for nothing (a hand-off), which the other
 * accepts or declines. One that can no longer go through, as an occurrence was done or moved, or that
 * was withdrawn, is void. The proposal is from `fromMember`, whether they made it or a head did for them; the answer is
 * `toMember`'s.
 */
export const swaps = pgTable(
  'swaps',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    fromMember: uuid().notNull(),
    toMember: uuid().notNull(),
    /** The proposer's assignment they give. */
    give: uuid().notNull(),
    /** The other's assignment they take in return; none for a hand-off. */
    take: uuid(),
    status: text().$type<SwapStatus>().notNull().default('pending'),
    proposedAt: timestamp({ withTimezone: true }).notNull(),
    answeredAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    householdOnly(t.householdId),
    // Members and assignments of its own household: foreign keys are checked past row-level
    // security (CODE-17). A swap goes with either member's profile, or either assignment.
    foreignKey({
      name: 'swaps_from_member',
      columns: [t.householdId, t.fromMember],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'swaps_to_member',
      columns: [t.householdId, t.toMember],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'swaps_give',
      columns: [t.householdId, t.give],
      foreignColumns: [assignments.householdId, assignments.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'swaps_take',
      columns: [t.householdId, t.take],
      foreignColumns: [assignments.householdId, assignments.id],
    }).onDelete('cascade'),
    // An occurrence is offered in one pending swap at a time.
    uniqueIndex('swaps_pending_give')
      .on(t.householdId, t.give)
      .where(sql`${t.status} = 'pending'`),
    index('swaps_to_member').on(t.householdId, t.toMember, t.status),
    // For the notifications about it to name its household too (CODE-17).
    unique('swaps_household_id').on(t.householdId, t.id),
    check('swaps_status', sql`${t.status} in ('pending', 'accepted', 'declined', 'void')`),
    check('swaps_members', sql`${t.fromMember} <> ${t.toMember}`),
    check('swaps_answered', sql`(${t.status} = 'pending') = (${t.answeredAt} is null)`),
  ],
);

/**
 * A completion of an occurrence (ADR-0006 §4): logged with one tap by a member with an account, for
 * whoever did it, themselves or someone else, in the published plan of the plan week it was done
 * in, within which it can be undone. An occurrence is done once: a second tap finds it done
 * (ADR-0019 §6). Undoing it deletes it, with its credits, and opens the occurrence again.
 */
export const completions = pgTable(
  'completions',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    occurrenceId: uuid().notNull(),
    /** The published plan of the plan week it was done in. */
    planId: uuid().notNull(),
    /** Who logged it: one of those who did it, or someone on their behalf (ADR-0006 §4). */
    loggedBy: uuid().notNull(),
    /**
     * When it was logged, from the clock. Others than those it credits see the day only
     * (ADR-0018 §3, ADR-0012 §3).
     */
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    householdOnly(t.householdId),
    // Its credits refer to it together with its household, so never to another's.
    unique('completions_household_id').on(t.householdId, t.id),
    // An occurrence is done once (ADR-0019 §6).
    unique('completions_once').on(t.householdId, t.occurrenceId),
    foreignKey({
      name: 'completions_occurrence',
      columns: [t.householdId, t.occurrenceId],
      foreignColumns: [occurrences.householdId, occurrences.id],
    }),
    foreignKey({
      name: 'completions_plan',
      columns: [t.householdId, t.planId],
      foreignColumns: [plans.householdId, plans.id],
    }),
    foreignKey({
      name: 'completions_logged_by',
      columns: [t.householdId, t.loggedBy],
      foreignColumns: [members.householdId, members.id],
    }),
  ],
);

/**
 * A member a completion credits, with the points it credits them: the task's minutes times their
 * own burden, also when several did it together (ADR-0002 §1, §4). The weekly settlement adds them
 * up into what each member did.
 */
export const completionCredits = pgTable(
  'completion_credits',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    completionId: uuid().notNull(),
    memberId: uuid().notNull(),
    /** Points, at the member's own cost (ADR-0001 §5). */
    points: doublePrecision().notNull(),
    /**
     * For what a child did, `pending` while it waits for a head's approval, which no settlement
     * counts, and `late` once approved after its week was settled, until the next settlement counts
     * it (ADR-0002 §1, ADR-0006 §4). None otherwise.
     */
    approval: text().$type<'pending' | 'late'>(),
  },
  (t) => [
    householdOnly(t.householdId),
    // A member is credited once for a completion.
    unique('completion_credits_once').on(t.completionId, t.memberId),
    foreignKey({
      name: 'completion_credits_completion',
      columns: [t.householdId, t.completionId],
      foreignColumns: [completions.householdId, completions.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'completion_credits_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }),
    check('completion_credits_points', sql`${t.points} >= 0`),
    check('completion_credits_approval', sql`${t.approval} in ('pending', 'late')`),
  ],
);

/**
 * What a ledger entry records (ADR-0002 §7): a plan week's settlement, or a head's correction. A
 * child's completion approved after its week was settled (ADR-0002 §1, ADR-0006 §4) comes with the
 * slice that builds it.
 */
export type LedgerKind = 'settlement' | 'correction';

/**
 * How a task was for a member who did it, compared with what it usually is for them (ADR-0003 §3b),
 * and when they said so. It is burden evidence like `comparisons`, which only the member sees. It
 * goes with the completion, when that is undone, and with the member's profile (ADR-0012 §5). That
 * a question was asked or skipped is stored nowhere.
 */
export const feedback = pgTable(
  'feedback',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid().notNull(),
    /** Whose evidence it is. */
    memberId: uuid().notNull(),
    completionId: uuid().notNull(),
    answer: text().$type<'easier' | 'about right' | 'harder'>().notNull(),
    /** Their estimate of the task when they answered, which it is relative to (ADR-0003 §4). */
    estimate: doublePrecision().notNull(),
    answeredAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    householdOnly(t.householdId),
    // A member says it once for each completion.
    unique('feedback_once').on(t.completionId, t.memberId),
    foreignKey({
      name: 'feedback_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'feedback_completion',
      columns: [t.householdId, t.completionId],
      foreignColumns: [completions.householdId, completions.id],
    }).onDelete('cascade'),
    index('feedback_household_member').on(t.householdId, t.memberId),
    check('feedback_answer', sql`${t.answer} in ('easier', 'about right', 'harder')`),
  ],
);

/**
 * A change to a member's balance, in points (ADR-0002 §7): the balance is the sum of the member's
 * entries, and their history is the list of them. A settlement is one plan week's done − owed for a
 * member (§1), posted once the week is over: one per member and week. Neither what they owed nor
 * what they did is kept, as both would tell their share and how hard they find their tasks
 * (ADR-0018 §4, ADR-0003 §5). A correction is by a head, for one of a fixed list of reasons, and its
 * id comes with the form, so that sending it twice posts it once (§7, clarification). An entry never
 * changes and is never deleted while the household exists: the app's role may only add and read them
 * (`migrate.ts`).
 */
export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    memberId: uuid().notNull(),
    kind: text().$type<LedgerKind>().notNull(),
    /** The first day of the plan week it settles; none for a correction, which is of no week. */
    week: date(),
    /** What the balance changes by, in points: positive is ahead of the fair portion (§1). */
    change: doublePrecision().notNull(),
    /** When it was posted. */
    at: timestamp({ withTimezone: true }).notNull(),
    /** For a correction: the head who made it, and why. */
    correctedBy: uuid(),
    reason: text().$type<CorrectionReason>(),
  },
  (t) => [
    householdOnly(t.householdId),
    // Members of the entry's own household, and a plan week of it: foreign keys are checked past
    // row-level security, so each includes the household.
    foreignKey({
      name: 'ledger_entries_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }),
    foreignKey({
      name: 'ledger_entries_corrected_by',
      columns: [t.householdId, t.correctedBy],
      foreignColumns: [members.householdId, members.id],
    }),
    foreignKey({
      name: 'ledger_entries_week',
      columns: [t.householdId, t.week],
      foreignColumns: [plans.householdId, plans.weekStart],
    }),
    // A plan week is settled once for each member, so settling it again changes nothing (CODE-19).
    uniqueIndex('ledger_entries_settled_once')
      .on(t.householdId, t.week, t.memberId)
      .where(sql`${t.kind} = 'settlement'`),
    // The household's balances and their history, whatever the kind of entry.
    index('ledger_entries_member_week').on(t.householdId, t.memberId, t.week),
    check('ledger_entries_kind', sql`${t.kind} in ('settlement', 'correction')`),
    // A settlement is of a week; a correction is by a head, with a reason, and of no week.
    check(
      'ledger_entries_correction',
      sql`(${t.kind} = 'settlement') = (${t.week} is not null)
        and (${t.kind} = 'correction') = (${t.correctedBy} is not null)
        and (${t.kind} = 'correction') = (${t.reason} is not null)`,
    ),
    check(
      'ledger_entries_reason',
      sql`${t.reason} in ('not-logged', 'logged-by-mistake', 'wrong-points', 'agreed',
        'earlier-correction')`,
    ),
  ],
);

/**
 * A notification for a member with an account, in the household it comes from (ADR-0014 §1, §7,
 * clarifications): what happened and what it is about, never text, which is written in the reader's
 * language when it is shown (§6). Only that member sees it; it is kept 90 days (ADR-0012 §5).
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid().primaryKey().defaultRandom(),
    householdId: uuid()
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    /** Whom it is for; it goes with their profile. */
    memberId: uuid().notNull(),
    kind: text().$type<NotificationKind>().notNull(),
    /** When it was created, with the change that caused it. */
    at: timestamp({ withTimezone: true }).notNull(),
    /**
     * For a notification about a plan, a swap's included, the first day of its week: it goes with
     * the plan.
     */
    week: date(),
    /** For a swap's notification, the swap: it goes with the swap. */
    swapId: uuid(),
    /**
     * For a notification that a member's plan changed, the assignments that changed for them while
     * it gathered changes, each once (ADR-0014 §4, clarification). Only how many is ever shown.
     */
    changed: uuid().array(),
    /**
     * For a reminder, the occurrences of fixed tasks it names, each once (ADR-0014 §4,
     * clarification). One that is gone since, as its task was removed, isn't named any more. For a
     * daily overview, the occurrences it counts for that day (§2, clarification): only how many is
     * ever shown.
     */
    reminded: uuid().array(),
    /**
     * For a daily overview, what else the member had to do as it came, if anything (ADR-0046): how
     * much, the last day to do the first of it, whether that goes for all of it, and how it says that
     * day: “today” is the day it came.
     */
    later: jsonb().$type<{
      count: number;
      by: string;
      all: boolean;
      said: 'today' | 'weekday' | 'date';
    }>(),
    /**
     * For a notice that a member is no longer in the household, that member, whom it names as the
     * household's history does when it is read; none once their profile is deleted, when it says
     * "a former member" (ADR-0014 §2, ADR-0012 §6, clarifications). For a notice that a guardianship
     * ended, the member whose profile became an adult's (ADR-0029), and for one that a child turned
     * 18, that child (ADR-0010 §7). For a reminder that isn't of the reader's own tasks, the member
     * without an account whose they are (ADR-0014 §2, clarification).
     */
    subjectId: uuid().references(() => members.id, { onDelete: 'set null' }),
    /**
     * When its push is due, while one may still go out: from when it is made, or until quiet
     * hours end; empty once it went out or won't (ADR-0014 §4, §7, clarifications).
     */
    pushAfter: timestamp({ withTimezone: true }),
    /**
     * When it may go in a morning e-mail, while it may still: from when it is made, or until a
     * failed send is tried again; empty once it went or won't (ADR-0014 §5, clarification).
     */
    emailAfter: timestamp({ withTimezone: true }),
    /**
     * When to decide whether it needs the same day, so an e-mail of its own instead of its place
     * in the morning's: from when it is ready, or until a failed send is tried again; empty once
     * decided, and for a kind that never does (ADR-0014 §5, clarification).
     */
    sameDayAfter: timestamp({ withTimezone: true }),
    /**
     * For a plan published or changed, or a swap accepted, the assignments that change gave its
     * member, each with the version it had then: only those still at it may need the same day, so
     * never one that moved since, whatever moved it (ADR-0014 §2, §5, ADR-0018 §8). Written with
     * the notification's own changes alone; nothing here tells of any other. Never shown.
     */
    given: jsonb().$type<Record<string, number>>(),
    /**
     * Whether it has a place in its account's daily ceiling, to be pushed and to be e-mailed the
     * same day: one, if both (ADR-0014 §5, clarification). Never when, which is kept apart from
     * what was sent, for two days (ADR-0012 §2, clarifications).
     */
    pushCounted: boolean().notNull().default(false),
    emailCounted: boolean().notNull().default(false),
  },
  (t) => [
    householdOnly(t.householdId),
    foreignKey({
      name: 'notifications_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    // A draft removed for a week the household turns out to be away for takes its notifications
    // along (ADR-0014 §7, clarification).
    foreignKey({
      name: 'notifications_plan',
      columns: [t.householdId, t.week],
      foreignColumns: [plans.householdId, plans.weekStart],
    }).onDelete('cascade'),
    foreignKey({
      name: 'notifications_swap',
      columns: [t.householdId, t.swapId],
      foreignColumns: [swaps.householdId, swaps.id],
    }).onDelete('cascade'),
    // A member's list, newest first.
    index('notifications_member_at').on(t.householdId, t.memberId, t.at),
    // The pushes due, which the worker looks for every minute.
    index('notifications_push_after')
      .on(t.householdId, t.pushAfter)
      .where(sql`${t.pushAfter} is not null`),
    // The notifications a morning e-mail may still take, which the worker looks at every minute.
    index('notifications_email_after')
      .on(t.householdId, t.emailAfter)
      .where(sql`${t.emailAfter} is not null`),
    // The notifications that may need the same day, which the worker looks for every minute.
    index('notifications_same_day_after')
      .on(t.householdId, t.sameDayAfter)
      .where(sql`${t.sameDayAfter} is not null`),
    check(
      'notifications_kind',
      sql`${t.kind} in ('plan.drafted', 'plan.published', 'plan.changed', 'swap.proposed', 'swap.accepted', 'swap.declined', 'swap.closed', 'membership.ended', 'head.named', 'head.proposed', 'guardianship.ended', 'member.came-of-age', 'deletion.started', 'deletion.restored', 'completion.waiting', 'reminder.due', 'daily.overview')`,
    ),
    // The notifications about a plan, and only they, name its week; a swap's, and only they, name
    // the swap; a changed plan's, and only they, the assignments. Both sides are true or false,
    // never null, which a check would let through.
    check(
      'notifications_week',
      sql`(${t.kind} in ('plan.drafted', 'plan.published', 'plan.changed', 'swap.proposed', 'swap.accepted', 'swap.declined', 'swap.closed')) = (${t.week} is not null)`,
    ),
    check(
      'notifications_swap_id',
      sql`(${t.kind} in ('swap.proposed', 'swap.accepted', 'swap.declined', 'swap.closed')) = (${t.swapId} is not null)`,
    ),
    check('notifications_changed', sql`(${t.kind} = 'plan.changed') = (${t.changed} is not null)`),
    check('notifications_later', sql`${t.kind} = 'daily.overview' or ${t.later} is null`),
    check(
      'notifications_reminded',
      sql`(${t.kind} in ('reminder.due', 'daily.overview')) = (${t.reminded} is not null)`,
    ),
    // Only a notification of a change that may give a task names what it gave.
    check(
      'notifications_given',
      sql`${t.given} is null or (jsonb_typeof(${t.given}) = 'object' and ${t.kind} in ('plan.published', 'plan.changed', 'swap.accepted'))`,
    ),
    // Only a notice that a member is no longer in the household, that a guardianship ended, or that a
    // child turned 18, and a reminder of someone else's tasks, name one. The first two are in the
    // list alone: never pushed or e-mailed, so that leaving stays quiet (ADR-0018 §8, ADR-0029).
    check(
      'notifications_subject_id',
      sql`${t.kind} in ('membership.ended', 'guardianship.ended', 'member.came-of-age', 'reminder.due') or ${t.subjectId} is null`,
    ),
    check(
      'notifications_in_app_only',
      sql`${t.kind} not in ('membership.ended', 'guardianship.ended') or (${t.pushAfter} is null and ${t.emailAfter} is null and ${t.sameDayAfter} is null)`,
    ),
  ],
);
