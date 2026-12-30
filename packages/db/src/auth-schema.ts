import type { ChannelChoice, NotificationCategory } from '@householdr/domain';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

/**
 * What belongs to an account rather than a household, without row-level security: it is looked up
 * before anyone is known, by e-mail address or token (ADR-0008 §9, clarification). The tables follow
 * the authentication library's models, under our own names (ADR-0010).
 */
export const auth = pgSchema('auth');

// Set to UUIDs, the library leaves keys to the database: random ones, as everywhere (CODE-17).
const key = () => uuid().primaryKey().defaultRandom();
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

/** A person's account (ADR-0010 §1): the library's `user`. */
export const accounts = auth.table(
  'accounts',
  {
    id: key(),
    name: text().notNull(),
    email: text().notNull().unique(),
    emailVerified: boolean().notNull().default(false),
    /** The library's profile picture, which we never store (ADR-0012 §1). */
    image: text(),
    /**
     * The language the person reads the app in and the country whose conventions they see, as a
     * BCP 47 tag such as `nl-BE` (ADR-0008 §6).
     */
    culture: text().notNull(),
    /**
     * The version of the instance's terms the person accepted, and when; neither on an instance
     * without terms (ADR-0012 §2, clarification).
     */
    termsVersion: text(),
    termsAcceptedAt: timestamp({ withTimezone: true }),
    /**
     * Whether signing in with the password also asks for a code from an authenticator app
     * (ADR-0010 §2): the library's `twoFactorEnabled`, set once the first code was right.
     */
    twoFactorEnabled: boolean().notNull().default(false),
    /**
     * When someone got back in with a recovery code, the first time of those whose wait isn't over,
     * and until when the account's risky actions wait because of the last (ADR-0030 §2).
     */
    recoveredAt: timestamp({ withTimezone: true }),
    waitsUntil: timestamp({ withTimezone: true }),
    /** The number of the newest entry of What's new the account has seen, 0 for none (ADR-0032). */
    whatsNewSeen: integer().notNull().default(0),
    /**
     * A child's managed account, run by its guardians until the child takes it over, or is 18
     * (ADR-0010 §7): then nobody runs it, until they give it an address of their own.
     * Its e-mail address is a generated one that can't receive mail: read it with `ownAddress`,
     * which leaves it out.
     */
    managed: boolean().notNull().default(false),
    /**
     * Whether a child was to take the account over, and hasn't seen in the app yet that it ended
     * (ADR-0043 §4).
     */
    takeOverEnded: boolean().notNull().default(false),
    /**
     * A child's birth date, also once they took their account over; none for an adult, of whom none
     * is stored (ADR-0010 §1, ADR-0012 §2). Its guardians keep it, and every profile linked to the
     * account has the same (ADR-0010 §1, clarification).
     */
    birthDate: date(),
    /**
     * The day, in UTC, a session of the account was last started or used, or a suspension of it
     * ended: only to delete inactive accounts, and in its own export (ADR-0012 §2, §5,
     * clarifications). An account from before this was kept starts with the day it was first kept.
     */
    lastUsedOn: date()
      .notNull()
      .default(sql`(now() at time zone 'utc')::date`),
    /**
     * The day the e-mail that warns of its deletion was last queued, and, once that e-mail was sent,
     * the day it says the account is deleted (ADR-0012 §5, clarification). Both go when it is used.
     */
    warningQueuedOn: date(),
    deletionDay: date(),
    /**
     * For versioned updates of what the person corrects themselves, such as their name (CODE-14,
     * ADR-0019 §5). The library's own updates leave it as it is.
     */
    version: integer().notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('accounts_no_image', sql`${t.image} is null`),
    check('accounts_culture', sql`${t.culture} ~ '^[a-z]{2,3}-[A-Z]{2}$'`),
    // Both or neither. Both sides are true or false, never null, which a check would let through.
    check(
      'accounts_terms',
      sql`(${t.termsVersion} is null and ${t.termsAcceptedAt} is null)
        or (${t.termsVersion} is not null and ${t.termsAcceptedAt} is not null)`,
    ),
    check('accounts_recovery', sql`(${t.recoveredAt} is null) = (${t.waitsUntil} is null)`),
    // Never the child's own address, never confirmed, and no two factors, as its guardians are the
    // way back in (ADR-0010 §7, clarification).
    check(
      'accounts_managed',
      sql`not ${t.managed} or (${t.email} like '%.invalid'
        and not ${t.emailVerified} and not ${t.twoFactorEnabled})`,
    ),
  ],
);

/**
 * The guardians of a child's account: the accounts of the adults with parental responsibility
 * (ADR-0010 §9). It belongs to the account, not to a household, so it is the same in each of the
 * child's (ADR-0008 §9, clarification). It ends when the child takes the account over (§7). The
 * guardians of a child's profile are in `profile_guardians`.
 */
export const accountGuardians = auth.table(
  'account_guardians',
  {
    childId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    guardianId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.childId, t.guardianId] }),
    index('account_guardians_guardian').on(t.guardianId),
    check('account_guardians_other', sql`${t.childId} <> ${t.guardianId}`),
  ],
);

/** Why the operator suspended an account: a fixed list, without free text (ADR-0012 §2). */
export const suspensionReasons = ['taken-over', 'lost-access', 'misuse'] as const;
export type SuspensionReason = (typeof suspensionReasons)[number];

/**
 * A child who takes their managed account over, from when they confirmed their address until it is
 * made their own, 7 days later, or that ends: one at a time (ADR-0043 §1, §6). Then the row goes.
 */
export const takeOvers = auth.table(
  'take_overs',
  {
    accountId: uuid()
      .primaryKey()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** The address it gets: never on a page of the child's, nor shown to a guardian. */
    email: text().notNull(),
    /** Which of the instance's terms the child accepted, and when, if it has them. */
    termsVersion: text(),
    termsAcceptedAt: timestamp({ withTimezone: true }),
    startedAt: timestamp({ withTimezone: true }).notNull(),
    /** When it was reported, so the operator checks it with the child (§3); never by whom. */
    reportedAt: timestamp({ withTimezone: true }),
    /** When everyone involved was told that it is being checked. */
    toldAt: timestamp({ withTimezone: true }),
    /** When the operator was last e-mailed about it. */
    operatorToldAt: timestamp({ withTimezone: true }),
    /** When the operator found that it was the child, so that it goes ahead. */
    approvedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    check('take_overs_terms', sql`(${t.termsVersion} is null) = (${t.termsAcceptedAt} is null)`),
    check(
      'take_overs_reported',
      sql`${t.reportedAt} is not null or (${t.toldAt} is null and ${t.operatorToldAt} is null and ${t.approvedAt} is null)`,
    ),
  ],
);

/** What the operator finds of a child who takes their account over: it was the child, or not. */
export const takeOverDecisions = ['yes', 'no'] as const;

export type TakeOverDecision = (typeof takeOverDecisions)[number];

/**
 * The operator's log of those decisions (ADR-0043 §6): kept for a year. The account's id goes with the
 * account, the case number stays, as with `suspensions`.
 */
export const takeOverChecks = auth.table(
  'take_over_checks',
  {
    id: key(),
    accountId: uuid().references(() => accounts.id, { onDelete: 'set null' }),
    decision: text().$type<TakeOverDecision>().notNull(),
    caseNumber: text().notNull(),
    decidedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    index('take_over_checks_account').on(t.accountId),
    check('take_over_checks_decision', sql`${t.decision} in ('yes', 'no')`),
    check('take_over_checks_case_number', sql`${t.caseNumber} ~ '^[A-Za-z0-9-]{1,40}$'`),
  ],
);

/**
 * The operator's log of suspended accounts (ADR-0012 §2, §5, ADR-0018 §8, clarifications). An account
 * is suspended while its suspension hasn't ended (`account_suspended`). Kept until a year after it
 * ended; the account's id goes with the account, the case number stays.
 */
export const suspensions = auth.table(
  'suspensions',
  {
    id: key(),
    accountId: uuid().references(() => accounts.id, { onDelete: 'set null' }),
    reason: text().$type<SuspensionReason>().notNull(),
    caseNumber: text().notNull(),
    suspendedAt: timestamp({ withTimezone: true }).notNull(),
    endedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    // An account is suspended once at a time.
    uniqueIndex('suspensions_open')
      .on(t.accountId)
      .where(sql`${t.endedAt} is null`),
    index('suspensions_account').on(t.accountId),
    check('suspensions_reason', sql`${t.reason} in ('taken-over', 'lost-access', 'misuse')`),
    check('suspensions_case_number', sql`${t.caseNumber} ~ '^[A-Za-z0-9-]{1,40}$'`),
  ],
);

/** A way to sign in to an account, such as a password (ADR-0010 §2): the library's `account`. */
export const credentials = auth.table(
  'credentials',
  {
    id: key(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: timestamp({ withTimezone: true }),
    refreshTokenExpiresAt: timestamp({ withTimezone: true }),
    scope: text(),
    /** A slow hash, never the password itself (ADR-0010 §2). */
    password: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('credentials_user').on(t.userId),
    // One password per account (ADR-0010 §2). The library looks for one and adds it if there is
    // none, so two resets at once could otherwise add two, and sign-in would use either.
    uniqueIndex('credentials_one_password')
      .on(t.userId)
      .where(sql`${t.providerId} = 'credential'`),
  ],
);

/** A signed-in device (ADR-0010 §6). */
export const sessions = auth.table(
  'sessions',
  {
    id: key(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    token: text().notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** Always empty: a sign-in's address is kept in the security records only (ADR-0012 §2). */
    ipAddress: text(),
    /** Always empty: of the user agent, only the names below are kept (ADR-0012 §2, clarification). */
    userAgent: text(),
    /** The browser and operating system the session was started on, by name (ADR-0010 §6). */
    browser: text(),
    system: text(),
    /** Whether another device approved it: it is then no recent sign-in (ADR-0010 §4). */
    approved: boolean().notNull().default(false),
    /**
     * Whether it was opened by a tap, on a device several children use: a guardian's approval then
     * says nothing any more about who is using it (ADR-0010 §7, clarification).
     */
    tapped: boolean().notNull().default(false),
    /** Whether its browser keeps a copy of the person's own tasks, as they chose (ADR-0050 §1). */
    keepsTasks: boolean().notNull().default(false),
    userId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
  },
  (t) => [
    index('sessions_user').on(t.userId),
    check('sessions_no_ip_address', sql`${t.ipAddress} is null`),
    check('sessions_no_user_agent', sql`${t.userAgent} is null`),
  ],
);

/**
 * A new device that asks to be signed in from another one (ADR-0010 §4). It holds only keyed hashes
 * of the code it shows and of the cookie that ties it to its browser (ADR-0012 §2, clarification).
 * Its approval goes with the session that gave it. Deleted 7 days after it expired or was used
 * (ADR-0012 §5).
 */
export const deviceRequests = auth.table(
  'device_requests',
  {
    id: key(),
    deviceHash: text().notNull(),
    codeHash: text().notNull().unique(),
    /** Asked for a child, so it never signs in to the approver's own account (ADR-0010 §4). */
    forChild: boolean().notNull().default(false),
    /** The sessions of the children on the device that asks (ADR-0010 §7, clarification). */
    children: uuid().array().notNull().default([]),
    /** The browser and operating system that asks, by name, as a session has them. */
    browser: text(),
    system: text(),
    createdAt: createdAt(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    /** The account it was approved for, and the session that approved it. */
    accountId: uuid().references(() => accounts.id, { onDelete: 'cascade' }),
    approvedBySession: uuid().references(() => sessions.id, { onDelete: 'cascade' }),
    /** When the new device got its session. */
    usedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('device_requests_device').on(t.deviceHash),
    index('device_requests_account').on(t.accountId),
    index('device_requests_session').on(t.approvedBySession),
    index('device_requests_expires_at').on(t.expiresAt),
    check(
      'device_requests_approved',
      sql`(${t.accountId} is null) = (${t.approvedBySession} is null)`,
    ),
    check('device_requests_used', sql`${t.usedAt} is null or ${t.accountId} is not null`),
  ],
);

/**
 * A browser that signed in to an account (ADR-0010 §2, clarification), so its holder is e-mailed
 * about a sign-in from another one: only a keyed hash of the browser's cookie and the account.
 * Deleted a year after its last sign-in (ADR-0012 §5).
 */
export const knownBrowsers = auth.table(
  'known_browsers',
  {
    id: key(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    browserHash: text().notNull(),
    usedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex('known_browsers_account_browser').on(t.accountId, t.browserHash),
    index('known_browsers_used_at').on(t.usedAt),
  ],
);

/** What a security record is of (ADR-0012 §2). */
export type SecurityRecordKind = 'sign-in' | 'device-approval';

/**
 * A sign-in to an account, or the approval of a device to sign in to it (ADR-0012 §2, ADR-0010 §4),
 * to protect it: kept 90 days, also after the session ended (§5). Only the account itself sees it
 * (§3).
 */
export const securityRecords = auth.table(
  'security_records',
  {
    id: key(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    kind: text().$type<SecurityRecordKind>().notNull().default('sign-in'),
    occurredAt: timestamp({ withTimezone: true }).notNull(),
    /**
     * Kept here only: a session has none (ADR-0012 §2, clarification). None for a guardian's approval,
     * which doesn't need it.
     */
    ipAddress: text(),
    /** The browser and operating system that signed in or was approved, by name. */
    browser: text(),
    system: text(),
    /**
     * The guardian who approved a device for a child's managed account (ADR-0010 §4); none for an
     * approval by the account's own holder, or once that guardian's account is deleted.
     */
    approvedBy: uuid().references(() => accounts.id, { onDelete: 'set null' }),
  },
  (t) => [
    check('security_records_kind', sql`${t.kind} in ('sign-in', 'device-approval')`),
    check(
      'security_records_approved_by',
      sql`${t.approvedBy} is null or ${t.kind} = 'device-approval'`,
    ),
    check(
      'security_records_ip_address',
      sql`${t.ipAddress} is not null or ${t.kind} = 'device-approval'`,
    ),
    index('security_records_approved_by').on(t.approvedBy),
    index('security_records_account').on(t.accountId, t.occurredAt),
    index('security_records_occurred_at').on(t.occurredAt),
  ],
);

/**
 * A passkey of an account (ADR-0010 §2): the library's `passkey`. It holds the credential's public
 * key, never anything secret (ADR-0012 §2).
 */
export const passkeys = auth.table(
  'passkeys',
  {
    id: key(),
    /** The library's name for a passkey, which we leave empty: it is named after its device. */
    name: text(),
    /** The browser and operating system it was added on, by name (ADR-0010 §2). */
    browser: text(),
    system: text(),
    publicKey: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    credentialID: text().notNull().unique(),
    counter: integer().notNull(),
    deviceType: text().notNull(),
    backedUp: boolean().notNull(),
    transports: text(),
    createdAt: createdAt(),
    aaguid: text(),
  },
  (t) => [index('passkeys_user').on(t.userId), check('passkeys_no_name', sql`${t.name} is null`)],
);

/** What the library writes in front of what it encrypted, with the version of the key it used. */
const encrypted = (column: AnyPgColumn) => sql`${column} like '$ba$%'`;

/**
 * The authenticator app of an account with a password (ADR-0010 §2): the library's `twoFactor`. Its
 * secret is encrypted in the application with a versioned key before it reaches the database, never
 * stored as it is (ADR-0012 §4, ADR-0017 §7).
 */
export const twoFactors = auth.table(
  'two_factors',
  {
    id: key(),
    /** The shared secret of the authenticator app, encrypted. */
    secret: text().notNull(),
    /**
     * The library's own recovery codes: an empty list, encrypted, as every account has its codes in
     * `recovery_codes` (ADR-0030 §1).
     */
    backupCodes: text().notNull(),
    userId: uuid()
      .notNull()
      .unique()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** False while being set up: until the first code from the app was right. */
    verified: boolean().notNull().default(false),
    /**
     * The library's own lock-out, which is off: wrong codes make the next attempt wait instead
     * (ADR-0010 §2, clarification). So these stay 0 and empty.
     */
    failedVerificationCount: integer().notNull().default(0),
    lockedUntil: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('two_factors_secret_encrypted', encrypted(t.secret)),
    check('two_factors_backup_codes_encrypted', encrypted(t.backupCodes)),
  ],
);

/**
 * The recovery codes an account hasn't used yet, ten when they are new, by their hash (ADR-0030 §1):
 * each works once, and its row then goes.
 */
export const recoveryCodes = auth.table(
  'recovery_codes',
  {
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    hash: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.hash] }),
    check('recovery_codes_hashed', sql`${t.hash} ~ '^[A-Za-z0-9_-]{43}$'`),
  ],
);

/** A pending check of an e-mail address or a reset, by a hashed identifier (SEC-7). */
export const verifications = auth.table(
  'verifications',
  {
    id: key(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /**
     * What an e-mailed link is for, so a newer link replaces the older one; the hashed identifier
     * can't tell (ADR-0014 §7, clarification). Empty for the library's other checks.
     */
    purpose: text().$type<LinkPurpose>(),
  },
  (t) => [
    index('verifications_identifier').on(t.identifier),
    index('verifications_purpose').on(t.purpose, t.value),
    check(
      'verifications_purpose',
      sql`${t.purpose} in ('password-reset', 'sign-up', 'email-change', 'take-over-stop')`,
    ),
  ],
);

/** The account e-mails there are (ADR-0014 §2). */
export type AccountEmailKind =
  | 'sign-up'
  | 'password-reset'
  | 'password-changed'
  | 'password-set'
  | 'email-change'
  | 'email-changed'
  | 'passkey-added'
  | 'passkey-recovered'
  | 'recovered-with-code'
  | 'passkey-removed'
  | 'two-factor-on'
  | 'two-factor-off'
  | 'recovery-codes-changed'
  | 'account-unlinked'
  | 'data-export-ready'
  | 'device-approved'
  | 'new-browser'
  | 'calendar-address-made'
  | 'access-key-made'
  | 'assistant-connected'
  | 'account-inactive'
  | 'household-inactive'
  /** To a guardian, that a child's managed account isn't used and is deleted (ADR-0033). */
  | 'child-inactive'
  /**
   * To a guardian, that a child now runs an account of their own: they took over the managed one, or
   * joined with one (ADR-0010 §5, §7).
   */
  | 'child-took-over'
  /**
   * To a guardian, that a child asked to take their managed account over, and the day that happens
   * (ADR-0043 §4).
   */
  | 'child-takes-over'
  /**
   * To the new address, that the account becomes the child's own on that day, with a link that stops
   * it; that this ended; and, once it is their own, with a link to make a way to sign in (ADR-0043).
   */
  | 'take-over-started'
  | 'take-over-ended'
  /** To that address, that it is being checked with the child, or goes ahead after that (§3). */
  | 'take-over-checking'
  | 'take-over-goes-ahead'
  | 'took-over'
  /** To a guardian, that a head removed the child from a household (ADR-0010 §10). */
  | 'child-removed'
  /** To a guardian, about what happened to a child's managed account (ADR-0014 §2). */
  | GuardianEmailKind;

/** What a guardian is e-mailed about a child's managed account (ADR-0014 §2, clarification). */
export type GuardianEmailKind =
  /** That another guardian asks for something they decide together (ADR-0033). */
  | 'guardians-asked'
  /** That someone accepted an invitation, or stepped down, as a guardian (ADR-0010 §9). */
  | 'guardian-joined'
  | 'guardian-left'
  | 'child-device-approved'
  | 'child-passkey-added'
  | 'child-passkey-removed'
  | 'child-new-browser'
  | 'child-unlinked'
  /**
   * That the child doesn't take their account over any more, without why, that it is being checked, or
   * goes ahead after that (ADR-0043 §4).
   */
  | 'child-take-over-ended'
  | 'child-take-over-checking'
  | 'child-take-over-goes-ahead';

/** The account e-mails with a token link, which `auth.verifications` marks by purpose. */
export type LinkKind = Extract<AccountEmailKind, 'sign-up' | 'password-reset' | 'email-change'>;

/** What a link in `auth.verifications` is for: also to stop taking an account over (ADR-0043 §2). */
export type LinkPurpose = LinkKind | 'take-over-stop';

/**
 * An account e-mail waiting to be sent: deleted once it is, and holding nothing the e-mail can't
 * be made from again (ADR-0014 §7, clarification). It goes to an account, or for a sign-up, to
 * the address typed, which has none yet (ADR-0010 §1, clarification).
 */
export const accountEmails = auth.table(
  'account_emails',
  {
    id: key(),
    kind: text().$type<AccountEmailKind>().notNull(),
    accountId: uuid().references(() => accounts.id, { onDelete: 'cascade' }),
    email: text(),
    /**
     * The household it is about: none but the warning to its heads that it is deleted is about one
     * (ADR-0012 §5). It may be gone by the time the e-mail is made, and then none is sent.
     */
    householdId: uuid(),
    /**
     * The child whose managed account it is about: only what tells its guardians a day keeps which one,
     * the warning that it is deleted (ADR-0033) and that the child takes it over (ADR-0043).
     */
    childId: uuid().references(() => accounts.id, { onDelete: 'cascade' }),
    /**
     * The language to write a sign-up's in, as its page was, such as `nl` (ADR-0014 §6): whoever
     * gets it has no account to say so. Null when the page didn't say; any other follows its account.
     */
    language: text(),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'account_emails_child',
      sql`(${t.kind} in ('child-inactive', 'child-takes-over')) = (${t.childId} is not null)`,
    ),
    check(
      'account_emails_language',
      sql`${t.language} is null or (${t.kind} = 'sign-up' and ${t.language} ~ '^[a-z]{2,3}$')`,
    ),
    check(
      'account_emails_household',
      sql`(${t.kind} = 'household-inactive') = (${t.householdId} is not null)`,
    ),
    check(
      'account_emails_kind',
      sql`${t.kind} in ('sign-up', 'password-reset', 'password-changed', 'password-set', 'email-change', 'email-changed', 'passkey-added', 'passkey-recovered', 'recovered-with-code', 'passkey-removed', 'two-factor-on', 'two-factor-off', 'recovery-codes-changed', 'account-unlinked', 'data-export-ready', 'device-approved', 'new-browser', 'calendar-address-made', 'access-key-made', 'assistant-connected', 'account-inactive', 'household-inactive', 'child-device-approved', 'child-passkey-added', 'child-passkey-removed', 'child-new-browser', 'child-unlinked', 'child-removed', 'child-took-over', 'child-takes-over', 'child-take-over-ended', 'child-take-over-checking', 'child-take-over-goes-ahead', 'take-over-started', 'take-over-ended', 'take-over-checking', 'take-over-goes-ahead', 'took-over', 'child-inactive', 'guardians-asked', 'guardian-joined', 'guardian-left')`,
    ),
    // A sign-up's goes to an address, every other one to an account. A change of address is the
    // account's and holds the address it goes to: the new one to confirm, or the previous one to
    // tell. So does what the new address of a managed account is told, before it is the account's. Both sides are true or false, never null, which a check would let through.
    check(
      'account_emails_recipient',
      sql`(${t.kind} = 'sign-up' and ${t.accountId} is null and ${t.email} is not null)
        or (${t.kind} in ('email-change', 'email-changed', 'take-over-started', 'take-over-ended', 'take-over-checking', 'take-over-goes-ahead') and ${t.accountId} is not null and ${t.email} is not null)
        or (${t.kind} not in ('sign-up', 'email-change', 'email-changed', 'take-over-started', 'take-over-ended', 'take-over-checking', 'take-over-goes-ahead') and ${t.accountId} is not null and ${t.email} is null)`,
    ),
  ],
);

/**
 * Counts for the rate limits of ADR-0017 §5, under a keyed hash of what they count, never an e-mail
 * or IP address (ADR-0012 §2, clarification). Unlogged: a crash empties it, which only starts the
 * counts again.
 */
export const rateLimits = auth.table(
  'rate_limits',
  {
    key: text().primaryKey(),
    /** Failures, and attempts not yet known to be failures; 0 when all were taken back. */
    count: integer().notNull(),
    changedAt: timestamp({ withTimezone: true }).notNull(),
    /** When the count is forgotten (ADR-0012 §5, clarification). */
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    index('rate_limits_expires_at').on(t.expiresAt),
    check('rate_limits_count', sql`${t.count} >= 0`),
  ],
);

/**
 * An account's notification preferences, once it has saved any (ADR-0014 §3, clarifications): kept
 * with the account, apart from any household, and gone with it (ADR-0012 §2, clarification). An
 * account without a row has the defaults.
 */
export const notificationPreferences = auth.table(
  'notification_preferences',
  {
    accountId: uuid()
      .primaryKey()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** The channel chosen for each category; a category added since takes its default. */
    channels: jsonb().$type<Partial<Record<NotificationCategory, ChannelChoice>>>().notNull(),
    /** Quiet hours, from the start up to the end, as times of day (ADR-0014 §4). */
    quietStart: time().notNull(),
    quietEnd: time().notNull(),
    /** When the daily overview comes, as a time of day (ADR-0014 §2, §4). */
    overviewAt: time().notNull().default('07:30'),
    emailFallback: boolean().notNull(),
    /** Since when the weekly summary is e-mailed; null while it isn't (ADR-0014 §2). */
    weekSummarySince: timestamp({ withTimezone: true }),
    /** What a change is made from (ADR-0019 §5). */
    version: integer().notNull(),
  },
  (t) => [
    // An object of the categories there are, each with one of the choices.
    check(
      'notification_preferences_channels',
      sql`jsonb_typeof(${t.channels}) = 'object'
        and ${t.channels} - array['plan.published', 'reminders', 'daily-overview', 'plan.changed', 'swaps', 'plan.drafted', 'approvals', 'head', 'came-of-age'] = '{}'::jsonb
        and not jsonb_path_exists(${t.channels}, '$.* ? (!(@ == "push-and-email" || @ == "push" || @ == "email" || @ == "app"))')`,
    ),
    // Equal times could mean none or all day (ADR-0014 §3, clarification).
    check('notification_preferences_quiet_hours', sql`${t.quietStart} <> ${t.quietEnd}`),
    check('notification_preferences_version', sql`${t.version} >= 1`),
  ],
);

/**
 * A browser's push subscription (ADR-0014 §7, clarification): its endpoint on a known push service
 * (ADR-0017 §6) and the keys its pushes are encrypted with (RFC 8291). It belongs to the account
 * and to the session of the device it was made on, and goes when that session ends, so signing a
 * device out stops its pushes (ADR-0018 §2, ADR-0012 §2). One that takes the session's place for the
 * same account takes it over.
 */
export const pushSubscriptions = auth.table(
  'push_subscriptions',
  {
    id: key(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** A browser has one per site, which the account that turned push on there last holds. */
    endpoint: text().notNull().unique(),
    /** The browser's P-256 public key and its authentication secret, as base64url. */
    p256dh: text().notNull(),
    auth: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('push_subscriptions_account').on(t.accountId),
    index('push_subscriptions_session').on(t.sessionId),
    check('push_subscriptions_endpoint', sql`${t.endpoint} like 'https://%'`),
  ],
);

/** What a guardian is pushed, besides its e-mail (ADR-0014 §2). */
export type AccountPushKind = Extract<
  AccountEmailKind,
  | 'child-removed'
  | 'child-took-over'
  | 'child-takes-over'
  | 'child-take-over-ended'
  | 'child-take-over-checking'
  | 'child-take-over-goes-ahead'
  | 'take-over-started'
  | 'take-over-ended'
  | 'take-over-checking'
  | 'take-over-goes-ahead'
>;

/**
 * The push of an account message that comes from no household (ADR-0014 §2, clarification): to a
 * guardian, besides its e-mail. Like the e-mail's row, it says neither which child nor which household,
 * and is deleted once it is sent, or a day on.
 */
export const accountPushes = auth.table(
  'account_pushes',
  {
    id: key(),
    kind: text().$type<AccountPushKind>().notNull(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** When it was written, with the change that caused it. */
    at: timestamp({ withTimezone: true }).notNull(),
    /** When it is due: at once, after quiet hours, or tried again; empty while it is being sent. */
    pushAfter: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('account_pushes_account').on(t.accountId),
    check(
      'account_pushes_kind',
      sql`${t.kind} in ('child-removed', 'child-took-over', 'child-takes-over', 'child-take-over-ended', 'child-take-over-checking', 'child-take-over-goes-ahead', 'take-over-started', 'take-over-ended', 'take-over-checking', 'take-over-goes-ahead')`,
    ),
  ],
);

/**
 * When a push or a same-day e-mail to an account took its place in the daily ceiling, just before
 * it was sent, counted across its households (ADR-0014 §4–§5, clarifications): nothing about what
 * was sent, how or from where, and forgotten after two days (ADR-0012 §2, clarifications).
 */
export const sentPushes = auth.table(
  'sent_pushes',
  {
    id: key(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    sentAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index('sent_pushes_account').on(t.accountId, t.sentAt)],
);

/**
 * The token of an e-mail's unsubscribe link (ADR-0014 §6, ADR-0017 §4, clarifications): random,
 * stored only as its hash, and used once. It lasts at least 30 days from when the e-mail was sent,
 * until the end of that day in UTC, so its expiry doesn't show when that was (ADR-0012 §5,
 * clarification). All it can do is turn the account's e-mails off. One for each e-mail; the worker
 * deletes expired ones every hour, and each new one those before it.
 */
export const unsubscribeTokens = auth.table(
  'unsubscribe_tokens',
  {
    tokenHash: text().primaryKey(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index('unsubscribe_tokens_expires').on(t.expiresAt)],
);

/**
 * The address of an account's own calendar, which its calendar app fetches (ADR-0041 §2): its token's
 * hash, as only the page that made it ever shows it. It works until it is ended, also whenever the
 * account's other devices are all signed out.
 */
export const calendarAddresses = auth.table('calendar_addresses', {
  accountId: uuid()
    .primaryKey()
    .references(() => accounts.id, { onDelete: 'cascade' }),
  tokenHash: text().notNull().unique('calendar_addresses_token_hash'),
  /** The day it was made, in UTC. */
  madeOn: date().notNull(),
});

/**
 * A key someone made for one of their own tools, which reaches their own tasks (ADR-0025 §2): its
 * secret's hash, as only the page that made it ever shows it. It works for a year at most, and ends
 * whenever the account's other devices are all signed out, or its password changes.
 */
export const accessKeys = auth.table(
  'access_keys',
  {
    id: key(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** None for a connection, whose secrets are its own (`connections`). */
    secretHash: text().unique('access_keys_secret_hash'),
    /** What its holder calls it, or the assistant's name. */
    name: text().notNull(),
    /** The assistant that a connection made with "Allow" is for (ADR-0053 §1); null for a key. */
    assistant: text(),
    /** Until when a connection waits for its code to be used, or it ends (§4); null once it was. */
    codeUntil: timestamp({ withTimezone: true }),
    /** Whether it may mark tasks done and undo that, besides reading them. */
    mayMark: boolean().notNull(),
    /** The day it was made, in UTC. */
    madeOn: date().notNull(),
  },
  (t) => [
    index('access_keys_account').on(t.accountId),
    // Each assistant has at most one connection to an account (ADR-0053 §1).
    unique('access_keys_assistant').on(t.accountId, t.assistant),
    check('access_keys_secret', sql`(${t.assistant} is null) = (${t.secretHash} is not null)`),
    check('access_keys_code', sql`${t.assistant} is not null or ${t.codeUntil} is null`),
  ],
);

/**
 * The secrets of a connection with an assistant (ADR-0053 §4), which is an access key: only their
 * hashes, but for the last answer, which is kept for 30 seconds.
 */
export const connections = auth.table(
  'connections',
  {
    keyId: uuid()
      .primaryKey()
      .references(() => accessKeys.id, { onDelete: 'cascade' }),
    /** The code that "Allow" gave. It stays, so using it again ends the connection. */
    codeHash: text().notNull().unique('connections_code_hash'),
    /** What the assistant proves it asked for that code with (PKCE); null once it did. */
    codeChallenge: text(),
    /** The token it works with now, and until when. */
    tokenHash: text().unique('connections_token_hash'),
    tokenUntil: timestamp({ withTimezone: true }),
    /** What all renewal tokens of the connection start with, which finds an old one too. */
    familyHash: text().unique('connections_family_hash'),
    /** The renewal token that works, and the one before it. */
    renewalHash: text(),
    previousHash: text(),
    renewedAt: timestamp({ withTimezone: true }),
    /** The answer to the last renewal, encrypted with the token it was asked with. */
    answer: text(),
  },
  (t) => [
    check(
      'connections_answer',
      sql`${t.answer} is null or (${t.previousHash} is not null and ${t.renewedAt} is not null)`,
    ),
  ],
);

/** On which devices the notice that a key was made has been seen (ADR-0025 §2). */
export const accessKeysSeen = auth.table(
  'access_keys_seen',
  {
    keyId: uuid()
      .notNull()
      .references(() => accessKeys.id, { onDelete: 'cascade' }),
    sessionId: uuid()
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.keyId, t.sessionId] }),
    index('access_keys_seen_session').on(t.sessionId),
  ],
);

/**
 * An account's export, *Download my data* (ADR-0012 §6, clarification): one at a time, kept 24 hours
 * (§5). Only the account itself, signed in, can download it.
 */
export const dataExports = auth.table(
  'data_exports',
  {
    /** New each time one is asked for, so a job still building an older one can't fill it. */
    id: key(),
    accountId: uuid()
      .notNull()
      .unique()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** The JSON file, once the worker has built it. */
    file: text(),
    /** Whether it has been downloaded, so a new one can be asked for. */
    downloaded: boolean().notNull().default(false),
    /** 24 hours after it was built; until then, when no try to build it can be left. */
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    index('data_exports_expires').on(t.expiresAt),
    check('data_exports_downloaded', sql`not ${t.downloaded} or ${t.file} is not null`),
  ],
);
