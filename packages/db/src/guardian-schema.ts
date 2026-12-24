import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { accounts, auth } from './auth-schema';
import { members } from './schema';

// What a child's guardians decide together (ADR-0029, ADR-0033). Beside the accounts, without
// row-level security, as a guardian answers it without being in the child's household; apart from
// both schemas, as it refers to both.

/** What the guardians of a child's managed account, or of a profile without one, are asked. */
export type GuardianRequestKind =
  'account.delete' | 'account.birth-date' | 'profile.delete' | 'profile.correct';

/**
 * What a guardian, or for a profile a head, asks the others to agree to, one at a time for a child.
 * It goes as soon as it is over: carried out, refused, withdrawn or lapsed, or 7 days on (ADR-0012
 * §2).
 */
export const guardianRequests = auth.table(
  'guardian_requests',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** The child's managed account, when it is about that. */
    childId: uuid()
      .unique()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** The child's profile, when it is about that, and its household. */
    memberId: uuid().unique(),
    householdId: uuid(),
    askedBy: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    kind: text().$type<GuardianRequestKind>().notNull(),
    /** What a profile's name is to be, changed or not, when correcting one is asked. */
    name: text(),
    /** What the birth date is to be, when that or correcting a profile is asked. */
    birthDate: date(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    index('guardian_requests_asked_by').on(t.askedBy),
    foreignKey({
      name: 'guardian_requests_member',
      columns: [t.householdId, t.memberId],
      foreignColumns: [members.householdId, members.id],
    }).onDelete('cascade'),
    check(
      'guardian_requests_kind',
      sql`${t.kind} in ('account.delete', 'account.birth-date', 'profile.delete', 'profile.correct')`,
    ),
    check(
      'guardian_requests_about',
      sql`case when ${t.kind} in ('account.delete', 'account.birth-date')
        then ${t.childId} is not null and ${t.memberId} is null and ${t.householdId} is null
        else ${t.childId} is null and ${t.memberId} is not null and ${t.householdId} is not null end`,
    ),
    check('guardian_requests_name', sql`(${t.kind} = 'profile.correct') = (${t.name} is not null)`),
    check(
      'guardian_requests_birth_date',
      sql`(${t.kind} in ('account.birth-date', 'profile.correct')) = (${t.birthDate} is not null)`,
    ),
  ],
);

/**
 * The link with which someone else becomes a guardian of a child's managed account too, one at a time
 * for a child (ADR-0010 §9). It goes once it is used, revoked or replaced, or 7 days on (ADR-0012 §2),
 * and with the account that made it.
 */
export const guardianInvitations = auth.table(
  'guardian_invitations',
  {
    childId: uuid()
      .primaryKey()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    invitedBy: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** Only the hash of the link's token is kept (SEC-7). */
    tokenHash: text().notNull().unique(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index('guardian_invitations_invited_by').on(t.invitedBy)],
);

/** The guardians who agreed to a request so far. Who doesn't agree ends it, so that isn't kept. */
export const guardianAnswers = auth.table(
  'guardian_answers',
  {
    requestId: uuid()
      .notNull()
      .references(() => guardianRequests.id, { onDelete: 'cascade' }),
    guardianId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.requestId, t.guardianId] }),
    index('guardian_answers_guardian').on(t.guardianId),
  ],
);
