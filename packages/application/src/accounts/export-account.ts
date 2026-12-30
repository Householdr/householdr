import {
  accessKeys,
  accountDataHouseholds,
  accountGuardians,
  accountHouseholds,
  accounts,
  calendarAddresses,
  credentials,
  inHousehold,
  passkeys,
  pushSubscriptions,
  securityRecords,
  sentPushes,
  sessions,
  unsubscribeTokens,
  verifications,
  type Database,
} from '@householdr/db';
import { hasTwoFactors, type TemplateKey } from '@householdr/domain';
import { and, asc, eq, gt, isNotNull, like } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { savedOf } from '../notifications/preferences';
import type { Clock } from '../ports';
import { guardianInvitationsToExport } from './co-guardians';
import { requestsToExport } from './guardian-requests';
import { householdExport, type TemplateName } from './export-household';

/** What building an export needs. */
export interface ExportContext {
  db: Database;
  clock: Clock;
  /** A catalogue task's name, until a head renames it, for a reader of a culture (ADR-0016 §6). */
  templateName: TemplateName;
}

/**
 * Everything about account `account` across its households, as *Download my data* holds it
 * (ADR-0012 §6, clarification), or null if the account is gone. It covers every household it is in
 * or has left, and one closed for deletion until it is deleted, so it never depends on anyone else
 * (ADR-0018 §2). It holds nothing secret, no ids, which mean nothing outside the database, and of
 * other people only the name their household shows, while the account is in it. A table or column
 * added since is in it, or in the list its test keeps of what is left out and why (SEC-12).
 */
export const accountExport = (context: ExportContext, account: string) =>
  exportOf(context, account, null);

/**
 * `accountExport`, or what `guardianExport` takes its file from: only the households `guardian` is a
 * member of now, with the day in place of every exact time in them, and catalogue tasks by the name
 * that guardian reads.
 */
export async function exportOf(
  { db, clock, templateName }: ExportContext,
  account: string,
  guardian: string | null,
) {
  const now = clock.now();
  const about = await aboutAccount(db, account, new Date(now.epochMilliseconds));
  if (!about) return null;
  const { password, twoFactor: totp, passkeys: keys } = about.signIn;
  const twoFactor = hasTwoFactors({ passkey: keys.length > 0, password, totp });
  const daysOnly = guardian !== null;
  const theirs = guardian === null ? null : await accountHouseholds(db, guardian);
  const reader = guardian === null ? null : await cultureOf(db, guardian);
  const nameIn = (key: TemplateKey) => templateName(key, reader ?? about.account.culture);
  const households = [];
  for (const id of await accountDataHouseholds(db, account)) {
    if (theirs && !theirs.includes(id)) continue;
    const household = await inHousehold(db, id, (tx) =>
      householdExport(tx, { account, twoFactor, templateName: nameIn, daysOnly }, now),
    );
    // Deleted since it was found, with no consent kept.
    if (household) households.push(household);
  }
  return {
    madeAt: now.toString(),
    ...about,
    // By name, with what is left of deleted ones last.
    households: households.sort(
      (a, b) =>
        Number(a.name === null) - Number(b.name === null) ||
        (a.name ?? '').localeCompare(b.name ?? ''),
    ),
  };
}

/** The culture of account `id`, or undefined if it is gone. */
async function cultureOf(db: Database, id: string) {
  const [row] = await db
    .select({ culture: accounts.culture })
    .from(accounts)
    .where(eq(accounts.id, id));
  return row?.culture;
}

/** What belongs to the account itself, apart from any household. */
async function aboutAccount(db: Database, account: string, now: Date) {
  const [row] = await db.select().from(accounts).where(eq(accounts.id, account));
  if (!row) return null;
  const [password] = await db
    .select({ id: credentials.id })
    .from(credentials)
    .where(and(eq(credentials.userId, account), isNotNull(credentials.password)));
  const guardians = alias(accounts, 'guardians');
  const preferences = await savedOf(db, account);
  // Only the push service's name: the address is as good as a key to send to the device with.
  const subscriptions = await db
    .select({
      endpoint: pushSubscriptions.endpoint,
      browser: sessions.browser,
      system: sessions.system,
      addedAt: pushSubscriptions.createdAt,
    })
    .from(pushSubscriptions)
    .innerJoin(sessions, eq(sessions.id, pushSubscriptions.sessionId))
    .where(eq(pushSubscriptions.accountId, account))
    .orderBy(asc(pushSubscriptions.createdAt));
  const pushes = await db
    .select({ at: sentPushes.sentAt })
    .from(sentPushes)
    .where(eq(sentPushes.accountId, account))
    .orderBy(asc(sentPushes.sentAt));
  const unsubscribeLinks = await db
    .select({ until: unsubscribeTokens.expiresAt })
    .from(unsubscribeTokens)
    .where(eq(unsubscribeTokens.accountId, account))
    .orderBy(asc(unsubscribeTokens.expiresAt));
  const [calendarAddress] = await db
    .select({ madeOn: calendarAddresses.madeOn })
    .from(calendarAddresses)
    .where(eq(calendarAddresses.accountId, account));
  return {
    account: {
      name: row.name,
      // A managed account's generated one is never shown (ADR-0010 §7, clarification).
      email: row.managed ? null : row.email,
      emailConfirmed: row.managed ? null : row.emailVerified,
      managed: row.managed,
      birthDate: row.birthDate,
      culture: row.culture,
      terms:
        row.termsVersion === null
          ? null
          : { version: row.termsVersion, acceptedAt: row.termsAcceptedAt },
      // The number of the newest entry of What's new it has seen (ADR-0032).
      whatsNewSeen: row.whatsNewSeen,
      createdAt: row.createdAt,
      lastUsedOn: row.lastUsedOn,
    },
    // The children whose accounts it guards; those with only a profile are with their household.
    guardianOf: await db
      .select({ name: accounts.name })
      .from(accountGuardians)
      .innerJoin(accounts, eq(accounts.id, accountGuardians.childId))
      .where(eq(accountGuardians.guardianId, account))
      .orderBy(asc(accounts.name)),
    // What it asked the other guardians of a child, and what it agreed to (ADR-0033).
    ...(await requestsToExport(db, account)),
    // The links it made for a co-guardian (ADR-0010 §9), without the token.
    guardianInvitations: await guardianInvitationsToExport(db, account),
    newEmailToConfirm: await newAddress(db, account, now),
    signIn: {
      password: password !== undefined,
      twoFactor: row.twoFactorEnabled,
      // The last time someone got back in with a recovery code (ADR-0030 §2).
      recovery: row.recoveredAt && { at: row.recoveredAt, waitedUntil: row.waitsUntil },
      passkeys: await db
        .select({ browser: passkeys.browser, system: passkeys.system, addedAt: passkeys.createdAt })
        .from(passkeys)
        .where(eq(passkeys.userId, account))
        .orderBy(asc(passkeys.createdAt)),
    },
    sessions: await db
      .select({
        browser: sessions.browser,
        system: sessions.system,
        startedAt: sessions.createdAt,
        lastUsedAt: sessions.updatedAt,
        until: sessions.expiresAt,
        approvedOnOtherDevice: sessions.approved,
        openedByTap: sessions.tapped,
        keepsTasks: sessions.keepsTasks,
      })
      .from(sessions)
      .where(eq(sessions.userId, account))
      .orderBy(asc(sessions.createdAt)),
    signIns: await db
      .select({
        at: securityRecords.occurredAt,
        ipAddress: securityRecords.ipAddress,
        browser: securityRecords.browser,
        system: securityRecords.system,
      })
      .from(securityRecords)
      .where(and(eq(securityRecords.accountId, account), eq(securityRecords.kind, 'sign-in')))
      .orderBy(asc(securityRecords.occurredAt)),
    // From where each was given, and to which device (ADR-0010 §4).
    deviceApprovals: await db
      .select({
        at: securityRecords.occurredAt,
        ipAddress: securityRecords.ipAddress,
        browser: securityRecords.browser,
        system: securityRecords.system,
        // The guardian who gave it, by name; none for the account's own holder (ADR-0012 §2).
        approvedBy: guardians.name,
      })
      .from(securityRecords)
      .leftJoin(guardians, eq(guardians.id, securityRecords.approvedBy))
      .where(
        and(eq(securityRecords.accountId, account), eq(securityRecords.kind, 'device-approval')),
      )
      .orderBy(asc(securityRecords.occurredAt)),
    notificationPreferences: {
      channels: preferences.channels,
      quietHours: preferences.quietHours,
      overviewAt: preferences.overviewAt,
      emailFallback: preferences.emailFallback,
      weekSummarySince: preferences.weekSummarySince,
    },
    pushSubscriptions: subscriptions.map(({ endpoint, ...device }) => ({
      ...device,
      service: new URL(endpoint).hostname,
    })),
    pushesSentAt: pushes.map(({ at }) => at),
    // Since when its calendar has an address, which nothing can show again (ADR-0041 §2).
    calendarAddressSince: calendarAddress?.madeOn ?? null,
    // The keys for its own tools, without the secret (ADR-0025 §2), and its connections with assistants,
    // without what is behind them (ADR-0053, Consequences).
    accessKeys: await db
      .select({
        name: accessKeys.name,
        assistant: accessKeys.assistant,
        mayMark: accessKeys.mayMark,
        madeOn: accessKeys.madeOn,
      })
      .from(accessKeys)
      .where(eq(accessKeys.accountId, account))
      .orderBy(asc(accessKeys.madeOn), asc(accessKeys.name)),
    unsubscribeLinksUntil: unsubscribeLinks.map(({ until }) => until),
  };
}

/**
 * The new address a link that still works would confirm, without its token (ADR-0012 §5,
 * clarification): `auth` keeps the account's id in front of it, apart by a space.
 */
async function newAddress(db: Database, account: string, now: Date) {
  const [link] = await db
    .select({ value: verifications.value })
    .from(verifications)
    .where(
      and(
        eq(verifications.purpose, 'email-change'),
        like(verifications.value, `${account} %`),
        gt(verifications.expiresAt, now),
      ),
    );
  return link ? link.value.slice(account.length + 1) : null;
}
