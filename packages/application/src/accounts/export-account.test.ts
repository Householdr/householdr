import {
  absences,
  accessKeys,
  accountEmails,
  accounts,
  activityLog,
  assignments,
  comparisons,
  completionCredits,
  completions,
  calendarAddresses,
  credentials,
  type Database,
  feedback,
  guardianAnswers,
  guardianRequests,
  headProposals,
  households,
  inHousehold,
  ledgerEntries,
  members,
  parentalConsents,
  passkeys,
  profileGuardians,
  pushSubscriptions,
  securityRecords,
  sentPushes,
  sessions,
  shareChanges,
  swaps,
  taskConstraints,
  tasks,
  temporaryShares,
  unavailabilities,
  unsubscribeTokens,
  verifications,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { deleteClosedHouseholds } from '../households/closed-households';
import { deleteProfile } from '../households/delete-profile';
import { deleteExpiredConsents } from '../households/expired-consents';
import { leaveHousehold } from '../households/leave';
import { removeMember } from '../households/remove-member';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { followTemplate, recordingLogger } from '../testing';
import { managedTestAccount } from '../testing';
import { accountExport } from './export-account';

// What Download my data holds (ADR-0012 §6, clarification), on a real database (TEST-11) with a
// clock the tests set (TEST-2).

let db: Database;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
});
afterAll(() => close());

/**
 * Every table, and what the export does with each of its columns: `in` it, or `out` of it and
 * `why`.
 */
const inventory: Record<string, { in?: string; out: string; why: string }> = {
  'auth.accounts': {
    in: 'name email email_verified managed birth_date culture terms_version terms_accepted_at two_factor_enabled recovered_at waits_until whats_new_seen created_at last_used_on',
    out: 'id image version updated_at warning_queued_on deletion_day take_over_ended',
    why: 'an id, always empty, how updates are made, a warning that using the account forgets, and whether a notice was seen, of a managed account only',
  },
  'auth.account_guardians': {
    in: 'child_id',
    out: 'guardian_id',
    why: 'an id: the account itself, or for a child another person’s',
  },
  'auth.guardian_requests': {
    in: 'child_id member_id asked_by kind name birth_date created_at expires_at',
    out: 'id household_id',
    why: 'an id, and the household of the child’s profile, which they needn’t be in',
  },
  'auth.guardian_answers': {
    in: 'request_id guardian_id',
    out: '',
    why: 'all of it is in, as what the account agreed to',
  },
  'auth.guardian_invitations': {
    in: 'child_id invited_by created_at expires_at',
    out: 'token_hash',
    why: 'the link’s token, of which only a hash is kept',
  },
  'auth.credentials': {
    in: 'password',
    out: 'id account_id provider_id user_id access_token refresh_token id_token access_token_expires_at refresh_token_expires_at scope created_at updated_at',
    why: 'only whether there is a password, never its hash; the tokens are always empty',
  },
  'auth.sessions': {
    in: 'browser system created_at updated_at expires_at approved tapped keeps_tasks',
    out: 'id token user_id ip_address user_agent',
    why: 'ids, a secret, and two that are always empty',
  },
  'auth.passkeys': {
    in: 'browser system created_at',
    out: 'id name public_key user_id credential_id counter device_type backed_up transports aaguid',
    why: 'how the server checks its answers; the name is always empty',
  },
  'auth.push_subscriptions': {
    in: 'endpoint session_id created_at',
    out: 'id account_id p256dh auth',
    why: 'ids and keys; of the endpoint, only the service',
  },
  'auth.notification_preferences': {
    in: 'channels quiet_start quiet_end overview_at email_fallback week_summary_since',
    out: 'account_id version',
    why: 'an id, and how updates are made',
  },
  'auth.security_records': {
    in: 'occurred_at ip_address browser system kind approved_by',
    out: 'id account_id',
    why: 'ids; of a guardian who approved a device, only the name',
  },
  'auth.known_browsers': {
    out: 'id account_id browser_hash used_at',
    why: 'a hash that says nothing without the browser’s own cookie',
  },
  'auth.device_requests': {
    out: 'id device_hash code_hash for_child children browser system created_at expires_at account_id approved_by_session used_at',
    why: 'hashes of what no longer works, and ids; the device is in its security records',
  },
  'auth.sent_pushes': { in: 'sent_at', out: 'id account_id', why: 'ids' },
  'auth.suspensions': {
    out: 'id account_id reason case_number suspended_at ended_at',
    why: 'the operator’s log, given on request (ADR-0012 §2, clarification)',
  },
  'auth.take_over_checks': {
    out: 'id account_id decision case_number decided_at',
    why: 'the operator’s log, as for a suspension (ADR-0043 §6)',
  },
  'auth.take_overs': {
    out: 'account_id email terms_version terms_accepted_at started_at reported_at told_at operator_told_at approved_at',
    why: 'only while the account is managed, when its file goes to a guardian (ADR-0043 §1), and a report is in no file; what is kept of it is the account’s once it is the child’s own',
  },
  'auth.calendar_addresses': {
    in: 'made_on',
    out: 'account_id token_hash',
    why: 'an id and a secret',
  },
  'auth.access_keys': {
    in: 'name may_mark made_on',
    out: 'id account_id secret_hash assistant code_until',
    why: 'ids and a secret; an assistant’s name is the name of its connection, which waits a minute for its code',
  },
  'auth.connections': {
    out: 'key_id code_hash code_challenge token_hash token_until family_hash renewal_hash previous_hash renewed_at answer',
    why: 'secrets of a connection, whose name and day are in the file as those of a key',
  },
  'auth.access_keys_seen': {
    out: 'key_id session_id',
    why: 'ids: which of its devices showed the notice of a key',
  },
  'auth.unsubscribe_tokens': {
    in: 'expires_at',
    out: 'token_hash account_id',
    why: 'a secret and an id',
  },
  'auth.verifications': {
    in: 'value purpose',
    out: 'id identifier expires_at created_at updated_at',
    why: 'a new address to confirm, without its token; the rest are secrets that last minutes',
  },
  'auth.data_exports': {
    out: 'id account_id file downloaded expires_at',
    why: 'the export itself, deleted after 24 hours',
  },
  'auth.two_factors': {
    out: 'id secret backup_codes user_id verified failed_verification_count locked_until created_at updated_at',
    why: 'secrets; whether two factors are on is the account’s',
  },
  'auth.recovery_codes': {
    out: 'account_id hash',
    why: 'an id and secrets',
  },
  'auth.account_emails': {
    out: 'id kind account_id email household_id child_id language created_at',
    why: 'e-mails on their way, deleted once they are sent',
  },
  'auth.account_pushes': {
    out: 'id kind account_id at push_after',
    why: 'pushes on their way, deleted once they are sent',
  },
  'auth.rate_limits': {
    out: 'key count changed_at expires_at',
    why: 'counts under keyed hashes, which name nobody',
  },
  'public.households': {
    in: 'name',
    out: 'id country language time_zone week_start_day week_start_change_from week_start_previous_day first_plan_week started_now setup_step closed_at deletion_stopped_at deletion_stood_still last_opened_on warning_queued_on draft_hours publish_hours rebalance helps_improve left_out_of_figures figures_from version',
    why: 'the household’s settings, not the person’s, and what decides whether it is inactive, and whether the operator counts it in the figures, which are shown to nobody: the last could tell who objected',
  },
  'public.members': {
    in: 'name role birth_date share_percent joined_at left_at shows_name named_head agreed_to_delete corrected_before_start first_round_over needs_approval',
    out: 'id household_id account_id former_account_id had_account unlinked_at reminders_email_after week_summary_of week_summary_retry_after deletion_day version',
    why: 'ids, that they had this account, when an earlier one was unlinked, what the worker has still to do, a warning that opening the household forgets, and how updates are made',
  },
  'public.profile_guardians': {
    in: 'member_id',
    out: 'id household_id account_id',
    why: 'ids',
  },
  'public.parental_consents': {
    in: 'member_id given_by given_at text language',
    out: 'id household_id child_account_id child_name child_birth_date profile_deleted_at giver_name giver_email',
    why: 'ids, and what is kept of a deleted profile or account, only as proof and shown to nobody',
  },
  'public.temporary_shares': {
    in: 'first_day last_day percent',
    out: 'id household_id member_id',
    why: 'ids',
  },
  'public.share_changes': {
    in: 'from_week percent',
    out: 'id household_id member_id',
    why: 'ids',
  },
  'public.availability_patterns': {
    in: 'kind days start to_day from_time to_time first_day last_day',
    out: 'id household_id member_id',
    why: 'ids',
  },
  'public.absences': { in: 'first_day last_day', out: 'id household_id member_id', why: 'ids' },
  'public.unavailabilities': {
    in: 'starts_at ends_at',
    out: 'id household_id member_id',
    why: 'ids',
  },
  'public.task_constraints': {
    in: 'task_id constraint',
    out: 'household_id member_id',
    why: 'ids',
  },
  'public.assignments': {
    in: 'plan_id occurrence_id window_start window_end cost reason',
    out: 'id household_id member_id unassigned_cause unlisted_on version',
    why: 'ids, nobody’s work, what the worker has still to do, and how updates are made',
  },
  'public.completions': {
    in: 'occurrence_id logged_by at',
    out: 'id household_id plan_id',
    why: 'ids',
  },
  'public.completion_credits': {
    in: 'member_id points approval',
    out: 'id household_id completion_id',
    why: 'ids',
  },
  'public.swaps': {
    in: 'from_member to_member give take status proposed_at answered_at',
    out: 'id household_id',
    why: 'ids',
  },
  'public.head_proposals': {
    in: 'member_id proposed_by steps_down',
    out: 'id household_id',
    why: 'ids',
  },
  'public.ledger_entries': {
    in: 'kind week change at corrected_by reason',
    out: 'id household_id member_id',
    why: 'ids',
  },
  'public.comparisons': {
    in: 'harder_task_id easier_task_id answered_at',
    out: 'id household_id member_id',
    why: 'ids',
  },
  'public.feedback': {
    in: 'completion_id answer answered_at',
    out: 'id household_id member_id estimate',
    why: 'ids, and where the estimate stood then, which only the fit needs',
  },
  'public.notifications': {
    in: 'kind at week',
    out: 'id household_id member_id push_after email_after same_day_after given push_counted email_counted swap_id changed reminded later subject_id',
    why: 'ids, what the worker still has to send, and what each is about beyond its kind and week',
  },
  'public.activity_log': {
    in: 'at actor_id action set_before_start subject_id task_name task_template',
    out: 'id household_id',
    why: 'ids',
  },
  'public.tasks': {
    in: 'name template once deadline added_by',
    out: 'id household_id prior duration schedule_id every_count every_unit start removed timing window_from_day window_from_time window_to_day window_to_time on_miss minimum_age linked_to area_id version',
    why: 'the household’s task, not the person’s',
  },
  'public.plans': {
    in: 'week_start status',
    out: 'id household_id week_end drafted_at published_at away_changed version',
    why: 'the household’s plan, not the person’s',
  },
  'public.occurrences': {
    in: 'task_id date',
    out: 'id household_id window_start window_end status closed_by_plan settled_reminders settled_for listed_to listed_for',
    why: 'the household’s: who did it is in the completions; and what the worker has still to do',
  },
  'public.invitations': {
    out: 'member_id household_id token_hash expires_at invited_again_by by_operator',
    why: 'what a head made to invite someone, seen by heads only, and gone once it is accepted',
  },
  'public.schedules': {
    out: 'id household_id rules extra_dates exception_dates version',
    why: 'the household’s, about no one',
  },
  'public.areas': {
    out: 'id household_id name template',
    why: 'the household’s, about no one',
  },
  'public.away_periods': {
    out: 'id household_id first_day last_day',
    why: 'the household’s days away, about no one in particular',
  },
};

describe('the data inventory (SEC-12, ADR-0012 §2, §6)', () => {
  it('says of every table and column whether it is in the export, or why not', async () => {
    const { rows } = await db.execute<{ table: string; columns: string[] }>(sql`
      select table_schema || '.' || table_name as table,
        array_agg(column_name::text order by column_name) as columns
      from information_schema.columns
      where table_schema in ('public', 'auth')
      group by 1`);
    const words = (text: string) => text.split(' ').filter(Boolean);
    const listed = Object.entries(inventory).map(([table, { in: kept = '', out }]) => [
      table,
      [...words(kept), ...words(out)].sort(),
    ]);
    const stored = rows.map(({ table, columns }) => [table, columns.toSorted()]);
    expect(Object.fromEntries(listed)).toEqual(Object.fromEntries(stored));
  });
});

// The household's clock reads Thursday 8 October 2026, 10:00 in Brussels; weeks start on Mondays,
// and this one is the household's first.
const thisWeek = '2026-10-05';

/** The account of `context`'s member. */
const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ id: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.id) throw new Error('No account');
  return row.id;
};

/** A membership in the file, whose parts the tests look into. */
interface Membership {
  assignments: unknown[];
  completions: unknown[];
  activity: unknown[];
  swaps: unknown[];
  burdens: {
    answers: unknown[];
    feedback: unknown[];
    estimates: { task: string; burden: number }[];
  };
}

/** A catalogue task's name in words, as the worker says it. */
// As a reader of the account's culture reads it (ADR-0016 §6).
const templateName = (key: string, culture: string) => `The ${key} (${culture})`;

/** The export as the file holds it, once written as JSON and read again. */
const exported = async (h: Pick<PlannedHousehold, 'clock'>, account: string) => {
  const made = await accountExport({ db, clock: h.clock, templateName }, account);
  if (!made) throw new Error('No export');
  return JSON.parse(JSON.stringify(made)) as {
    [key: string]: unknown;
    households: {
      name: string | null;
      memberships: Membership[];
      guardianOf: unknown[];
      consentsGiven: unknown[];
    }[];
  };
};

/** Robin and Alex, with this week's plan published: the dishes every day from today, Alex's. */
async function published() {
  const h = await plannedHousehold(db, { started: thisWeek, startedNow: true });
  const dishes = await h.task('Dishes', 20, 'daily', '2026-10-08');
  await h.share(h.robin, 0);
  await draftPlan(h.head, { week: thisWeek });
  const plan = await h.plan(thisWeek);
  const shared = await publishPlan(h.head, { week: thisWeek, version: plan?.version });
  if (!shared.ok) throw new Error('Not published');
  const [first, second] = plan?.rows ?? [];
  if (!first || !second) throw new Error('No dishes');
  return { ...h, dishes, first: first.occurrence, second: second.occurrence };
}

describe('the account in its export (ADR-0012 §6, clarification)', () => {
  it('holds its details, how it signs in and its devices, without anything secret', async () => {
    const h = await plannedHousehold(db);
    const id = await accountOf(h, h.alex);
    const at = new Date('2026-10-01T10:00:00Z');
    const until = new Date('2026-10-08T08:20:00Z');
    await db
      .update(accounts)
      .set({
        createdAt: at,
        lastUsedOn: '2026-10-07',
        termsVersion: '2026-10-01',
        termsAcceptedAt: at,
        recoveredAt: at,
        waitsUntil: until,
      })
      .where(eq(accounts.id, id));
    await db
      .insert(credentials)
      .values({ userId: id, accountId: id, providerId: 'credential', password: 'secret-hash' });
    await db.insert(passkeys).values({
      userId: id,
      browser: 'Firefox',
      system: 'Android',
      createdAt: at,
      publicKey: 'secret-key',
      credentialID: 'secret-credential',
      counter: 0,
      deviceType: 'singleDevice',
      backedUp: false,
    });
    const [session] = await db
      .insert(sessions)
      .values({
        userId: id,
        token: 'secret-token',
        browser: 'Firefox',
        system: 'Android',
        createdAt: at,
        updatedAt: at,
        expiresAt: until,
      })
      .returning();
    if (!session) throw new Error('No session');
    await db.insert(pushSubscriptions).values({
      accountId: id,
      sessionId: session.id,
      endpoint: 'https://updates.push.services.mozilla.com/secret-endpoint',
      p256dh: 'secret-p256dh',
      auth: 'secret-auth',
      createdAt: at,
    });
    await db.insert(securityRecords).values({
      accountId: id,
      occurredAt: at,
      ipAddress: '192.0.2.1',
      browser: 'Firefox',
      system: 'Android',
    });
    await db.insert(securityRecords).values({
      accountId: id,
      kind: 'device-approval',
      occurredAt: at,
      ipAddress: '2001:db8::7',
      browser: 'Safari',
      system: 'iPadOS',
    });
    await db.insert(sentPushes).values({ accountId: id, sentAt: at });
    await db
      .insert(calendarAddresses)
      .values({ accountId: id, tokenHash: 'secret-calendar', madeOn: '2026-10-07' });
    await db.insert(accessKeys).values({
      ...{ accountId: id, secretHash: 'secret-key', madeOn: '2026-10-07' },
      ...{ name: 'Kitchen screen', mayMark: true },
    });
    await db.insert(accessKeys).values({
      ...{ accountId: id, name: 'ChatGPT', assistant: 'chatgpt', mayMark: false },
      ...{ madeOn: '2026-10-07' },
    });
    await db
      .insert(unsubscribeTokens)
      .values({ accountId: id, tokenHash: 'secret-unsubscribe', expiresAt: until });
    await db.insert(verifications).values([
      {
        identifier: 'secret-link',
        purpose: 'email-change',
        value: `${id} new@example.org`,
        expiresAt: until,
      },
      { identifier: 'secret-reset', purpose: 'password-reset', value: id, expiresAt: until },
    ]);
    await db.insert(accountEmails).values({ kind: 'password-reset', accountId: id });

    const { households: inHouseholds, ...file } = await exported(h, id);
    expect(inHouseholds).toHaveLength(1);
    const then = '2026-10-01T10:00:00.000Z';
    const device = { browser: 'Firefox', system: 'Android' };
    expect(file).toEqual({
      madeAt: '2026-10-08T08:00:00Z',
      account: {
        name: 'alex',
        email: expect.stringMatching(/^alex-\d+@example\.org$/) as string,
        emailConfirmed: false,
        managed: false,
        birthDate: null,
        culture: 'en-BE',
        terms: { version: '2026-10-01', acceptedAt: then },
        whatsNewSeen: 0,
        createdAt: then,
        lastUsedOn: '2026-10-07',
      },
      guardianOf: [],
      guardianRequests: [],
      agreedTo: [],
      guardianInvitations: [],
      newEmailToConfirm: 'new@example.org',
      signIn: {
        password: true,
        twoFactor: false,
        recovery: { at: then, waitedUntil: until.toISOString() },
        passkeys: [{ ...device, addedAt: then }],
      },
      sessions: [
        {
          ...device,
          startedAt: then,
          lastUsedAt: then,
          until: until.toISOString(),
          approvedOnOtherDevice: false,
          openedByTap: false,
          keepsTasks: false,
        },
      ],
      signIns: [{ at: then, ipAddress: '192.0.2.1', ...device }],
      deviceApprovals: [
        {
          at: then,
          ipAddress: '2001:db8::7',
          browser: 'Safari',
          system: 'iPadOS',
          approvedBy: null,
        },
      ],
      notificationPreferences: {
        channels: expect.any(Object) as object,
        quietHours: { start: expect.any(String) as string, end: expect.any(String) as string },
        emailFallback: true,
        overviewAt: '07:30:00',
        weekSummarySince: null,
      },
      pushSubscriptions: [
        { ...device, addedAt: then, service: 'updates.push.services.mozilla.com' },
      ],
      pushesSentAt: [then],
      calendarAddressSince: '2026-10-07',
      accessKeys: [
        { name: 'ChatGPT', assistant: 'chatgpt', mayMark: false, madeOn: '2026-10-07' },
        { name: 'Kitchen screen', assistant: null, mayMark: true, madeOn: '2026-10-07' },
      ],
      unsubscribeLinksUntil: [until.toISOString()],
    });
    expect(JSON.stringify(file)).not.toContain('secret');
    // Once the link has expired, the address it would have confirmed is no longer in it.
    h.clock.advance({ minutes: 20 });
    expect((await exported(h, id)).newEmailToConfirm).toBeNull();
  });

  it('names the children whose accounts it guards, and leaves out a managed account’s address (ADR-0010 §7, §9)', async () => {
    const h = await plannedHousehold(db);
    const alex = await accountOf(h, h.alex);
    const mia = await managedTestAccount(db, { birthDate: '2014-03-02', guardians: [alex] });
    expect(await exported(h, alex)).toMatchObject({
      account: { managed: false, birthDate: null },
      guardianOf: [{ name: 'Mia' }],
    });
    const own = await exported(h, mia);
    expect(own).toMatchObject({
      account: { email: null, emailConfirmed: null, managed: true, birthDate: '2014-03-02' },
      guardianOf: [],
    });
    expect(JSON.stringify(own)).not.toContain('.invalid');
  });

  it('has what the account asked the other guardians, and what it agreed to (ADR-0033)', async () => {
    const h = await plannedHousehold(db);
    const [robin, alex] = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
    const mia = await managedTestAccount(db, { guardians: [robin, alex] });
    const [request] = await db
      .insert(guardianRequests)
      .values({
        ...{ childId: mia, askedBy: robin, kind: 'account.birth-date', birthDate: '2013-03-02' },
        createdAt: new Date('2026-10-08T07:00:00Z'),
        expiresAt: new Date('2026-10-15T07:00:00Z'),
      })
      .returning({ id: guardianRequests.id });
    await db.insert(guardianAnswers).values({ requestId: request?.id ?? '', guardianId: alex });
    const birthDate = '2013-03-02';
    const wish = { child: 'Mia', kind: 'account.birth-date', name: null, birthDate };
    expect(await exported(h, robin)).toMatchObject({
      guardianRequests: [
        { ...wish, askedAt: '2026-10-08T07:00:00.000Z', until: '2026-10-15T07:00:00.000Z' },
      ],
      agreedTo: [],
    });
    // Neither says who else has a say, nor who asked.
    expect(await exported(h, alex)).toMatchObject({ guardianRequests: [], agreedTo: [wish] });
    // About a profile too, by the child's name there (ADR-0029).
    await db.delete(guardianRequests);
    await db.insert(guardianRequests).values({
      ...{ householdId: h.householdId, memberId: h.alex, askedBy: robin },
      ...{ kind: 'profile.correct', name: 'Lex', birthDate },
      expiresAt: new Date('2026-10-15T07:00:00Z'),
    });
    expect(await exported(h, robin)).toMatchObject({
      guardianRequests: [{ child: 'Alex', kind: 'profile.correct', name: 'Lex', birthDate }],
    });
  });

  it('says of a child who agreed for them and which guardian approved each device, by name (ADR-0012 §2, §6)', async () => {
    const h = await plannedHousehold(db);
    const [robin, alex] = [await accountOf(h, h.robin), await accountOf(h, h.alex)];
    const mia = await managedTestAccount(db, { guardians: [robin, alex] });
    const at = '2026-10-08T08:00:00.000Z';
    const kim = await managedTestAccount(db);
    const { householdId } = h;
    const [miaHere, kimHere] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values([
          { householdId, name: 'Mia', role: 'child', birthDate: '2014-03-02', accountId: mia },
          { householdId, name: 'Kim', role: 'child', birthDate: '2014-03-02', accountId: kim },
        ])
        .returning({ id: members.id }),
    );
    const consent = { householdId, givenAt: new Date(at), language: 'en' };
    await h.inIt((tx) =>
      tx.insert(parentalConsents).values([
        { ...consent, memberId: miaHere?.id, childAccountId: mia, givenBy: robin, text: 'Yes.' },
        { ...consent, memberId: kimHere?.id, childAccountId: kim, givenBy: alex, text: 'Kim’s.' },
      ]),
    );
    await db.insert(securityRecords).values({
      ...{ accountId: mia, kind: 'device-approval', approvedBy: alex, occurredAt: new Date(at) },
      ...{ browser: 'Safari', system: 'iPadOS' },
    });
    const deviceApprovals = [
      { at, ipAddress: null, browser: 'Safari', system: 'iPadOS', approvedBy: 'alex' },
    ];
    // Given by someone else, so on the household's day (ADR-0018 §3).
    const given = { givenOn: '2026-10-08', text: 'Yes.', language: 'en' };
    const said = (givenBy: object) => ({
      deviceApprovals,
      households: [{ consentsForMe: [{ ...given, givenBy }] }],
    });
    expect(await exported(h, mia)).toMatchObject(said({ name: 'Robin' }));
    // It is about the child: neither guardian's own file has it so.
    expect(await exported(h, robin)).toMatchObject({
      ...{ deviceApprovals: [], households: [{ consentsForMe: [] }] },
    });
    // The same once the account is the child's own, with no address but theirs.
    await db
      .update(accounts)
      .set({ managed: false, email: `mia-${mia}@example.net` })
      .where(eq(accounts.id, mia));
    const own = await exported(h, mia);
    expect(own).toMatchObject(said({ name: 'Robin' }));
    expect(JSON.stringify(own)).not.toContain('example.org');

    // Whose account is deleted isn't named any more: that is kept as proof only (§2). Nothing tells
    // whether they were ever in the household, as a co-guardian needn't be (ADR-0010 §9).
    const deleted = { givenBy: null, giverName: 'robin', giverEmail: 'robin@example.org' };
    await h.inIt((tx) =>
      tx.update(parentalConsents).set(deleted).where(eq(parentalConsents.givenBy, robin)),
    );
    expect(await exported(h, mia)).toMatchObject(said({ otherGuardian: true }));
    await h.inIt((tx) =>
      tx
        .update(parentalConsents)
        .set({ givenBy: robin, giverName: null, giverEmail: null })
        .where(eq(parentalConsents.childAccountId, mia)),
    );

    // Without names once the child is out of the household, as everyone there (§6).
    const mias = eq(members.id, miaHere?.id ?? '');
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ accountId: null, formerAccountId: mia, hadAccount: true, leftAt: new Date(at) })
        .where(mias),
    );
    expect(await exported(h, mia)).toMatchObject(said({ member: true }));

    // Nothing of it once the account is unlinked from the profile (ADR-0010 §5).
    await h.inIt((tx) =>
      tx.update(members).set({ formerAccountId: null, leftAt: null }).where(mias),
    );
    expect(await exported(h, mia)).toMatchObject({ deviceApprovals, households: [] });
  });

  it('is nothing for an account that is gone', async () => {
    const h = await plannedHousehold(db);
    const context = { db, clock: h.clock, templateName };
    expect(await accountExport(context, crypto.randomUUID())).toBeNull();
  });
});

describe('a household in the export (ADR-0012 §6, clarification)', () => {
  it('holds everything of the member’s own', async () => {
    const h = await published();
    const { householdId } = h;
    const own = { householdId, memberId: h.alex };
    const at = new Date('2026-10-08T07:00:00Z');
    await completeOccurrence(h.adult, { occurrence: h.first, doers: [h.robin, h.alex] });
    await h.share(h.alex, 60);
    await h.temporaryShare(h.alex, '2026-11-02', '2026-11-08', 30);
    await h.absent(h.alex, '2026-12-24', '2026-12-26');
    const evening = Temporal.PlainTime.from('18:00');
    await h.usually(
      h.alex,
      { kind: 'week', fromDay: 5, from: evening, toDay: 7, to: evening },
      '2026-10-08',
    );
    const windows = await h.sinceLastDone('Windows', 45, { count: 3, unit: 'weeks' }, '2026-10-12');
    await h.oneOff('Fix the shelf', 30, '2026-10-20', { deadline: '2026-10-22' });
    await h.inIt(async (tx) => {
      await tx.insert(shareChanges).values({ ...own, fromWeek: '2026-10-12', percent: 60 });
      await tx.insert(unavailabilities).values({
        ...own,
        startsAt: at,
        endsAt: new Date('2026-10-08T22:00:00Z'),
      });
      await tx.insert(taskConstraints).values({ ...own, taskId: windows, constraint: 'excluded' });
      await tx.insert(headProposals).values({ ...own, proposedBy: h.robin, stepsDown: true });
      await tx
        .insert(comparisons)
        .values({ ...own, harderTaskId: windows, easierTaskId: h.dishes, answeredAt: at });
      const [done] = await tx.select({ id: completions.id }).from(completions);
      await tx.insert(feedback).values({
        ...own,
        completionId: done?.id ?? '',
        answer: 'harder',
        estimate: 0,
        answeredAt: at,
      });
      await tx.insert(ledgerEntries).values([
        { ...own, kind: 'settlement', week: thisWeek, change: 12.5, at },
        {
          ...own,
          kind: 'correction',
          change: -30,
          at: new Date('2026-10-09T08:00:00Z'),
          correctedBy: h.robin,
          reason: 'agreed',
        },
      ]);
      const { rows } = await tx.execute<{ id: string }>(
        sql`select id from assignments where occurrence_id = ${h.second}`,
      );
      await tx.insert(swaps).values({
        householdId,
        fromMember: h.robin,
        toMember: h.alex,
        give: rows[0]?.id ?? '',
        status: 'declined',
        proposedAt: at,
        answeredAt: at,
      });
      // Points are kept with decimals, and are whole in the file, as in the app.
      await tx.update(completionCredits).set({ points: 20.4 });
      await tx.update(assignments).set({ cost: 19.6 });
    });

    const file = await exported(h, await accountOf(h, h.alex));
    expect(file.households).toHaveLength(1);
    const [household] = file.households;
    expect(household).toMatchObject({ name: 'Ash Lane', guardianOf: [], consentsGiven: [] });
    expect(household?.memberships).toHaveLength(1);
    const [membership] = household?.memberships ?? [];
    const then = at.toISOString();
    // All there is, and nothing else (SEC-12).
    expect(membership).toEqual({
      name: 'Alex',
      role: 'adult',
      birthDate: null,
      joinedOn: '2026-10-01',
      leftOn: null,
      shownAs: 'name',
      namedHeadByLastHead: false,
      agreedToDeleteHousehold: false,
      correctedBeforeStart: false,
      firstRoundOver: false,
      completionsNeedApproval: false,
      share: {
        percent: 60,
        changes: [{ fromWeek: '2026-10-12', percent: 60 }],
        temporary: [{ firstDay: '2026-11-02', lastDay: '2026-11-08', percent: 30 }],
      },
      patterns: [
        {
          kind: 'week',
          days: [5],
          start: null,
          toDay: 7,
          fromTime: '18:00:00',
          toTime: '18:00:00',
          firstDay: '2026-10-08',
          lastDay: null,
        },
      ],
      absences: [{ firstDay: '2026-12-24', lastDay: '2026-12-26' }],
      unavailable: [{ firstDay: '2026-10-08', lastDay: '2026-10-08' }],
      headProposals: [{ from: { name: 'Robin' }, to: { me: true }, stepsDown: true }],
      constraints: [{ task: 'Windows', constraint: 'excluded' }],
      oneOffTasksAdded: [{ task: 'Fix the shelf', date: '2026-10-20', deadline: '2026-10-22' }],
      completions: [
        {
          task: 'Dishes',
          date: '2026-10-08',
          at: '2026-10-08T08:00:00.000Z',
          loggedBy: { me: true },
          doneBy: [{ me: true }, { name: 'Robin' }],
          points: 20,
          waitsForApproval: false,
        },
      ],
      swaps: [
        {
          from: { name: 'Robin' },
          to: { me: true },
          give: { task: 'Dishes', date: '2026-10-09' },
          take: null,
          status: 'declined',
          // Days only: a head may have acted for either of them (ADR-0018 §3).
          proposedAt: '2026-10-08',
          answeredAt: '2026-10-08',
        },
      ],
      ledger: [
        { kind: 'settlement', week: thisWeek, points: 13, postedAt: '2026-10-08' },
        {
          kind: 'correction',
          points: -30,
          postedAt: '2026-10-09',
          by: { name: 'Robin' },
          reason: 'agreed',
        },
      ],
      burdens: {
        answers: [{ harder: 'Windows', easier: 'Dishes', answeredAt: then }],
        feedback: [{ task: 'Dishes', answer: 'harder', answeredAt: then }],
        estimates: ['Dishes', 'Windows'].map((task) => ({
          task,
          burden: expect.any(Number) as number,
        })),
      },
      notifications: [{ kind: 'plan.published', week: thisWeek, at: '2026-10-08' }],
      assignments: expect.any(Array) as unknown[],
      activity: [
        {
          action: 'completion.logged',
          at: '2026-10-08',
          by: { me: true },
          member: { name: 'Robin' },
        },
      ],
    });
    // The dishes from Thursday to Sunday, in this week's plan.
    expect(membership?.assignments).toHaveLength(4);
    expect(membership?.assignments[0]).toEqual({
      week: thisWeek,
      plan: 'published',
      task: 'Dishes',
      date: '2026-10-08',
      points: 20,
      from: '2026-10-04T22:00:00.000Z',
      until: '2026-10-11T22:00:00.000Z',
      reason: 'only eligible member',
    });
    const burden = (task: string) =>
      membership?.burdens.estimates.find((estimate) => estimate.task === task)?.burden;
    expect(burden('Windows')).toBeGreaterThan(burden('Dishes') ?? Infinity);
  });

  it('says whether they were named head, agreed to delete it, were corrected and had their first round', async () => {
    const h = await plannedHousehold(db);
    const account = await accountOf(h, h.robin);
    // Each in turn, so that none can stand for another.
    for (const yes of ['namedHead', 'agreedToDelete', 'correctedBeforeStart', 'firstRoundOver']) {
      const [namedHead, agreedToDelete] = [yes === 'namedHead', yes === 'agreedToDelete'];
      const own = {
        correctedBeforeStart: yes === 'correctedBeforeStart',
        firstRoundOver: yes === 'firstRoundOver',
      };
      await h.inIt((tx) =>
        tx
          .update(members)
          .set({ namedHead, agreedToDelete, ...own })
          .where(eq(members.id, h.robin)),
      );
      expect((await exported(h, account)).households[0]?.memberships[0]).toMatchObject({
        namedHeadByLastHead: namedHead,
        agreedToDeleteHousehold: agreedToDelete,
        ...own,
      });
    }
  });

  it('holds what a draft gives only for a current head, who sees it (ADR-0006 §2, clarification)', async () => {
    const h = await published();
    const week = '2026-10-12';
    // Alex's share is all, then Robin's, so each has work in a draft in turn.
    const drafts = async (member: string, name: string) => {
      await draftPlan(h.head, { week });
      const plan = await h.plan(week);
      // The draft does give them something.
      expect(plan?.rows.some((row) => row.member === name)).toBe(true);
      const file = await exported(h, await accountOf(h, member));
      return file.households[0]?.memberships[0]?.assignments.filter(
        (assignment) => (assignment as { plan: string }).plan === 'draft',
      );
    };
    expect(await drafts(h.alex, 'Alex')).toEqual([]);
    await h.share(h.robin, 100);
    await h.share(h.alex, 0);
    expect(await drafts(h.robin, 'Robin')).not.toEqual([]);
    // A head without two factors can't open the draft either (ADR-0010 §3).
    await db.delete(passkeys).where(eq(passkeys.userId, await accountOf(h, h.robin)));
    expect(await drafts(h.robin, 'Robin')).toEqual([]);
  });

  it('holds a trade, one proposed to someone else and one that went void, by their days', async () => {
    const h = await published();
    const at = new Date('2026-10-08T06:07:08Z');
    const { rows } = await h.inIt((tx) =>
      tx.execute<{ id: string }>(sql`
        select a.id from assignments a join occurrences o on o.id = a.occurrence_id
        order by o.date limit 3`),
    );
    const [first = '', second = '', third = ''] = rows.map(({ id }) => id);
    const swap = { householdId: h.householdId, proposedAt: at, answeredAt: at };
    const mine = { ...swap, fromMember: h.alex, toMember: h.robin };
    await h.inIt((tx) =>
      tx.insert(swaps).values([
        { ...mine, give: first, take: second, status: 'accepted' },
        { ...mine, give: third, status: 'void' },
        { ...mine, give: second, status: 'pending', answeredAt: null },
      ]),
    );
    const file = await exported(h, await accountOf(h, h.alex));
    const sides = { from: { me: true }, to: { name: 'Robin' }, proposedAt: '2026-10-08' };
    const dishes = (date: string) => ({ task: 'Dishes', date });
    const [membership] = file.households[0]?.memberships ?? [];
    expect(membership?.swaps).toHaveLength(3);
    expect(membership?.swaps).toEqual(
      expect.arrayContaining([
        {
          ...sides,
          give: dishes('2026-10-08'),
          take: dishes('2026-10-09'),
          status: 'accepted',
          answeredAt: '2026-10-08',
        },
        {
          ...sides,
          give: dishes('2026-10-10'),
          take: null,
          status: 'void',
          answeredAt: '2026-10-08',
        },
        { ...sides, give: dishes('2026-10-09'), take: null, status: 'pending', answeredAt: null },
      ]),
    );
  });

  it('holds a catalogue task by the name its reader sees, until a head renames it (ADR-0016 §6)', async () => {
    const h = await published();
    const windows = await h.sinceLastDone('Windows', 45, { count: 3, unit: 'weeks' }, '2026-10-12');
    await followTemplate({ db, householdId: h.householdId }, h.dishes, 'wash-up');
    await followTemplate({ db, householdId: h.householdId }, windows, 'clean-windows');
    await completeOccurrence(h.adult, { occurrence: h.first, doers: [h.alex] });
    const own = { householdId: h.householdId, memberId: h.alex };
    const at = new Date('2026-10-08T07:00:00Z');
    await h.inIt(async (tx) => {
      await tx.insert(taskConstraints).values({ ...own, taskId: windows, constraint: 'excluded' });
      await tx
        .insert(comparisons)
        .values({ ...own, harderTaskId: windows, easierTaskId: h.dishes, answeredAt: at });
      await tx.insert(activityLog).values({
        householdId: h.householdId,
        at,
        actorId: h.robin,
        action: 'assignment.given',
        subjectId: h.alex,
        taskTemplate: 'wash-up',
      });
      const { rows } = await tx.execute<{ id: string }>(sql`
        select a.id from assignments a join occurrences o on o.id = a.occurrence_id
        order by o.date limit 2`);
      const [give = '', take = ''] = rows.map(({ id }) => id);
      const swap = { householdId: h.householdId, fromMember: h.alex, toMember: h.robin };
      await tx
        .insert(swaps)
        .values({ ...swap, give, take, status: 'accepted', proposedAt: at, answeredAt: at });
    });
    const account = await accountOf(h, h.alex);
    const membership = async () => (await exported(h, account)).households[0]?.memberships[0];

    const file = await membership();
    expect(file).toMatchObject({
      constraints: [{ task: 'The clean-windows (en-BE)' }],
      completions: [{ task: 'The wash-up (en-BE)' }],
      swaps: [{ give: { task: 'The wash-up (en-BE)' }, take: { task: 'The wash-up (en-BE)' } }],
      burdens: {
        answers: [{ harder: 'The clean-windows (en-BE)', easier: 'The wash-up (en-BE)' }],
      },
    });
    expect(file?.assignments).toHaveLength(4);
    for (const assignment of file?.assignments ?? []) {
      expect(assignment).toMatchObject({ task: 'The wash-up (en-BE)' });
    }
    expect(file?.burdens.estimates.map(({ task }) => task).toSorted()).toEqual([
      'The clean-windows (en-BE)',
      'The wash-up (en-BE)',
    ]);
    expect(file?.activity).toContainEqual(
      expect.objectContaining({ action: 'assignment.given', task: 'The wash-up (en-BE)' }),
    );

    // Renamed, it shows as typed; the log keeps the name it had then.
    await h.inIt((tx) => tx.update(tasks).set({ name: 'Pans' }).where(eq(tasks.id, h.dishes)));
    const renamed = await membership();
    expect(renamed).toMatchObject({ completions: [{ task: 'Pans' }] });
    expect(renamed?.activity).toContainEqual(
      expect.objectContaining({ action: 'assignment.given', task: 'The wash-up (en-BE)' }),
    );
  });

  it('holds nothing of anyone else’s but the name the household shows (ADR-0018 §1, §3)', async () => {
    const h = await published();
    const { householdId } = h;
    // Robin's: an account, a share, days away, an answer, a completion and a log entry of their own.
    const other = { householdId, memberId: h.robin };
    await h.share(h.robin, 37);
    await h.absent(h.robin, '2027-02-03', '2027-02-04');
    const windows = await h.sinceLastDone('Windows', 45, { count: 3, unit: 'weeks' }, '2026-10-12');
    await h.inIt(async (tx) => {
      await tx.insert(shareChanges).values({ ...other, fromWeek: '2026-10-12', percent: 37 });
      await tx.insert(temporaryShares).values({
        ...other,
        firstDay: '2027-02-05',
        lastDay: '2027-02-06',
        percent: 38,
      });
      await tx.insert(comparisons).values({
        ...other,
        harderTaskId: windows,
        easierTaskId: h.dishes,
        answeredAt: new Date('2026-10-08T06:07:08Z'),
      });
      await tx.insert(ledgerEntries).values({
        ...other,
        kind: 'settlement',
        week: thisWeek,
        change: 98.75,
        at: new Date('2026-10-08T06:07:08Z'),
      });
      await tx.insert(activityLog).values([
        {
          householdId,
          at: new Date('2026-10-08T06:07:08Z'),
          actorId: h.robin,
          action: 'share.changed',
          subjectId: h.alex,
        },
        {
          householdId,
          at: new Date('2026-10-08T06:07:09Z'),
          actorId: h.robin,
          action: 'share.changed',
          subjectId: h.robin,
        },
      ]);
    });
    // Alex only logs this one, for Robin.
    h.clock.advance({ minutes: 11 });
    await completeOccurrence(h.adult, { occurrence: h.first, doers: [h.robin] });

    const file = await exported(h, await accountOf(h, h.alex));
    const [membership] = file.households[0]?.memberships ?? [];
    expect(membership?.activity).toHaveLength(3);
    // The last two are of the same moment, in any order.
    expect(membership?.activity).toEqual(
      expect.arrayContaining([
        // Not the change of Robin's own share, which Robin made and Alex has no part in.
        { action: 'share.changed', at: '2026-10-08', by: { name: 'Robin' }, member: { me: true } },
        {
          action: 'completion.picked-up',
          at: '2026-10-08',
          by: { name: 'Robin' },
          member: { me: true },
        },
        {
          action: 'completion.logged',
          at: '2026-10-08',
          by: { me: true },
          member: { name: 'Robin' },
        },
      ]),
    );
    // The day it was done only: the exact time is Robin's.
    expect(membership?.completions).toEqual([
      {
        task: 'Dishes',
        date: '2026-10-08',
        at: '2026-10-08',
        loggedBy: { me: true },
        doneBy: [{ name: 'Robin' }],
        points: null,
        // Whether a head still has to approve it isn't theirs to know either.
        waitsForApproval: null,
      },
    ]);
    expect(membership?.burdens).toMatchObject({ answers: [], feedback: [] });
    const text = JSON.stringify(file.households);
    for (const theirs of ['robin-', '"percent":3', '2027-02', '98.75', '06:07', '08:11']) {
      expect(text).not.toContain(theirs);
    }
    // No ids either.
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it('orders activity entries that show only their day by day, and then the account’s own by time (ADR-0018 §3)', async () => {
    const h = await published();
    const { householdId, robin, alex } = h;
    const to = { householdId, subjectId: alex };
    const own = { householdId, actorId: alex, action: 'away.added' as const };
    await h.inIt((tx) =>
      tx.insert(activityLog).values([
        { ...own, at: new Date('2026-10-08T05:00:00Z') },
        { ...to, actorId: robin, action: 'share.changed', at: new Date('2026-10-08T06:00:00Z') },
        // Alex's too, but about someone else, so it shows only its day.
        {
          ...own,
          action: 'share.changed',
          subjectId: robin,
          at: new Date('2026-10-08T06:30:00Z'),
        },
        { ...own, at: new Date('2026-10-08T07:00:00Z') },
        {
          ...to,
          actorId: robin,
          action: 'completion.picked-up',
          at: new Date('2026-10-08T08:00:00Z'),
        },
        // The next day in Brussels, though not yet in UTC.
        { ...own, at: new Date('2026-10-08T22:30:00Z') },
        { ...to, actorId: robin, action: 'share.changed', at: new Date('2026-10-09T06:00:00Z') },
      ]),
    );
    const file = await exported(h, await accountOf(h, alex));
    const activity = file.households[0]?.memberships[0]?.activity as {
      action: string;
      at: string;
    }[];
    expect(activity.map(({ action, at }) => [action, at])).toEqual([
      ['completion.picked-up', '2026-10-08'],
      ['share.changed', '2026-10-08'],
      ['share.changed', '2026-10-08'],
      ['away.added', '2026-10-08T05:00:00.000Z'],
      ['away.added', '2026-10-08T07:00:00.000Z'],
      ['share.changed', '2026-10-09'],
      ['away.added', '2026-10-08T22:30:00.000Z'],
    ]);
  });

  it('orders completions that show only their day by day, and then the account’s own by time (ADR-0018 §3)', async () => {
    const h = await published();
    const { householdId, robin, alex } = h;
    await h.inIt(async (tx) => {
      const { rows } = await tx.execute<{ id: string; plan: string }>(sql`
        select o.id, a.plan_id as plan from assignments a join occurrences o on o.id = a.occurrence_id
        order by o.date`);
      const [first = '', second = '', third = '', fourth = ''] = rows.map(({ id }) => id);
      const planId = rows[0]?.plan ?? '';
      // Alex logs them all, the first and third for Robin.
      for (const [occurrenceId, doer, at] of [
        [second, alex, '2026-10-08T05:00:00Z'],
        [third, robin, '2026-10-08T06:00:00Z'],
        [fourth, alex, '2026-10-08T07:00:00Z'],
        [first, robin, '2026-10-08T08:00:00Z'],
      ] as const) {
        const [completion] = await tx
          .insert(completions)
          .values({ householdId, occurrenceId, planId, loggedBy: alex, at: new Date(at) })
          .returning({ id: completions.id });
        if (!completion) throw new Error('No completion');
        await tx
          .insert(completionCredits)
          .values({ householdId, completionId: completion.id, memberId: doer, points: 20 });
      }
    });
    const file = await exported(h, await accountOf(h, alex));
    const listed = file.households[0]?.memberships[0]?.completions as {
      date: string;
      at: string;
    }[];
    expect(listed.map(({ date, at }) => [date, at])).toEqual([
      ['2026-10-08', '2026-10-08'],
      ['2026-10-10', '2026-10-08'],
      ['2026-10-09', '2026-10-08T05:00:00.000Z'],
      ['2026-10-11', '2026-10-08T07:00:00.000Z'],
    ]);
  });

  it('is only ever one the account has something in (ADR-0008 §9)', async () => {
    const ash = await published();
    const birch = await plannedHousehold(db);
    await birch.inIt((tx) => tx.update(households).set({ name: 'Birch Row' }));
    const names = async (h: PlannedHousehold, member: string) =>
      (await exported(h, await accountOf(h, member))).households.map(({ name }) => name);
    expect(await names(ash, ash.alex)).toEqual(['Ash Lane']);
    expect(await names(birch, birch.alex)).toEqual(['Birch Row']);
    // An account in no household has none.
    const [stranger] = await db
      .insert(accounts)
      .values({ name: 'Sam', email: 'sam@example.org', culture: 'en-BE' })
      .returning();
    expect((await exported(ash, stranger?.id ?? '')).households).toEqual([]);
  });

  it('gives only the day of what was done to someone whose profile is gone (ADR-0012 §6)', async () => {
    const h = await published();
    const at = new Date('2026-10-08T06:07:08Z');
    const entry = { householdId: h.householdId, at, actorId: h.robin };
    await h.inIt((tx) =>
      tx.insert(activityLog).values([
        { ...entry, action: 'profile.corrected' },
        { ...entry, action: 'away.added' },
      ]),
    );
    const file = await exported(h, await accountOf(h, h.robin));
    const [membership] = file.households[0]?.memberships ?? [];
    expect(membership?.activity).toHaveLength(2);
    expect(membership?.activity).toEqual(
      expect.arrayContaining([
        {
          action: 'profile.corrected',
          at: '2026-10-08',
          by: { me: true },
          member: { formerMember: true },
        },
        // Done to nobody, so the time is their own.
        { action: 'away.added', at: at.toISOString(), by: { me: true } },
      ]),
    );
  });

  it('lists what was set before the start whole for who started it, and else only what is about them', async () => {
    const h = await published();
    await h.inIt((tx) =>
      tx.insert(activityLog).values({
        householdId: h.householdId,
        at: new Date('2026-10-05T06:07:08Z'),
        actorId: h.robin,
        action: 'household.started',
        setBeforeStart: { shares: [h.robin, h.alex], daysAway: [h.robin], profiles: [h.alex] },
      }),
    );
    const activity = async (member: string) =>
      (await exported(h, await accountOf(h, member))).households[0]?.memberships[0]?.activity;
    expect(await activity(h.robin)).toEqual([
      {
        action: 'household.started',
        at: '2026-10-05T06:07:08.000Z',
        by: { me: true },
        setBeforeStart: [
          { what: 'shares', for: [{ me: true }, { name: 'Alex' }] },
          { what: 'daysAway', for: [{ me: true }] },
          { what: 'profiles', for: [{ name: 'Alex' }] },
        ],
      },
    ]);
    expect(await activity(h.alex)).toEqual([
      {
        action: 'household.started',
        at: '2026-10-05',
        by: { name: 'Robin' },
        setBeforeStart: [
          { what: 'shares', for: [{ me: true }] },
          { what: 'profiles', for: [{ me: true }] },
        ],
      },
    ]);
  });
});

describe('a household the account has left (ADR-0018 §2, clarification)', () => {
  it('stays in the export, up to when the membership ended, closed or not', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    await completeOccurrence(h.adult, { occurrence: h.first, doers: [h.alex] });
    h.clock.advance({ hours: 1 });
    expect(await leaveHousehold(h.adult, { shownAs: 'former member' })).toMatchObject({ ok: true });
    h.clock.advance({ hours: 1 });
    // Afterwards, a head undoes what they did, and the household closes.
    await h.inIt(async (tx) => {
      await tx.insert(activityLog).values({
        householdId: h.householdId,
        at: new Date(h.clock.now().epochMilliseconds),
        actorId: h.robin,
        action: 'completion.undone',
        subjectId: h.alex,
      });
      await tx.update(households).set({ closedAt: new Date() });
    });
    const file = await exported(h, alex);
    expect(file.households).toMatchObject([
      {
        name: 'Ash Lane',
        memberships: [
          {
            name: 'Alex',
            leftOn: '2026-10-08',
            shownAs: 'former member',
            completions: [{ task: 'Dishes', loggedBy: { me: true }, doneBy: [{ me: true }] }],
            burdens: { answers: [], feedback: [], estimates: [] },
            activity: [],
          },
        ],
      },
    ]);
  });

  it('says that a head removed them and when, not which head (ADR-0018 §5)', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    await completeOccurrence(h.adult, { occurrence: h.first, doers: [h.alex] });
    expect(await removeMember({ ...h.head, recentSignIn: true }, { member: h.alex })).toEqual({
      ok: true,
    });
    const file = await exported(h, alex);
    expect(file.households[0]?.memberships).toMatchObject([
      {
        leftOn: '2026-10-08',
        activity: [{ action: 'member.removed', at: '2026-10-08', member: { me: true } }],
      },
    ]);
    expect(JSON.stringify(file)).not.toContain('Robin');
  });

  it('names nobody else in it, in any part, once the account has left (ADR-0012 §6, clarification)', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    await completeOccurrence(h.adult, { occurrence: h.first, doers: [h.robin, h.alex] });
    const at = new Date(h.clock.now().epochMilliseconds);
    await h.inIt(async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`
        select a.id from assignments a join occurrences o on o.id = a.occurrence_id
        order by o.date limit 1`);
      const [give] = rows;
      if (!give) throw new Error('No assignment');
      await tx.insert(swaps).values({
        householdId: h.householdId,
        fromMember: h.alex,
        toMember: h.robin,
        give: give.id,
        status: 'declined',
        proposedAt: at,
        answeredAt: at,
      });
      await tx.insert(activityLog).values([
        {
          householdId: h.householdId,
          at,
          actorId: h.robin,
          action: 'share.changed',
          subjectId: h.alex,
        },
        // Whose profile is gone: they show no differently either.
        { householdId: h.householdId, at, actorId: h.alex, action: 'profile.corrected' },
      ]);
    });
    const shared = await exported(h, alex);
    expect(shared.households[0]?.memberships).toMatchObject([
      {
        completions: [{ doneBy: [{ me: true }, { name: 'Robin' }] }],
        swaps: [{ from: { me: true }, to: { name: 'Robin' } }],
      },
    ]);
    expect(JSON.stringify(shared.households)).toContain('formerMember');

    await leaveHousehold(h.adult, { shownAs: 'name' });
    const left = await exported(h, alex);
    expect(left.households).toMatchObject([
      {
        name: 'Ash Lane',
        memberships: [
          {
            name: 'Alex',
            completions: [
              {
                loggedBy: { me: true },
                doneBy: [{ me: true }, { member: true }],
              },
            ],
            swaps: [{ from: { me: true }, to: { member: true } }],
            activity: expect.arrayContaining([
              expect.objectContaining({ by: { member: true }, member: { me: true } }),
              expect.objectContaining({ by: { me: true }, member: { member: true } }),
            ]) as unknown,
          },
        ],
      },
    ]);
    expect(JSON.stringify(left)).not.toMatch(/Robin|formerMember/);
    // Robin, who is still in it, sees Alex by the name they chose to keep.
    const robins = await exported(h, await accountOf(h, h.robin));
    expect(JSON.stringify(robins.households)).toContain('{"name":"Alex"}');
  });

  it('holds both memberships of someone who came back, who shares it again', async () => {
    const h = await published();
    const alex = await accountOf(h, h.alex);
    await completeOccurrence(h.adult, { occurrence: h.first, doers: [h.robin, h.alex] });
    await leaveHousehold(h.adult, { shownAs: 'name' });
    await inHousehold(db, h.householdId, (tx) =>
      tx.insert(members).values({
        householdId: h.householdId,
        name: 'Lex',
        role: 'adult',
        accountId: alex,
        joinedAt: new Date('2026-10-20T08:00:00Z'),
      }),
    );
    expect((await exported(h, alex)).households).toMatchObject([
      {
        memberships: [
          {
            name: 'Alex',
            leftOn: '2026-10-08',
            shownAs: 'name',
            completions: [{ doneBy: [{ me: true }, { name: 'Robin' }] }],
          },
          { name: 'Lex', leftOn: null, joinedOn: '2026-10-20' },
        ],
      },
    ]);
  });
});

describe('children the account answers for (ADR-0010 §9, ADR-0012 §6, clarification)', () => {
  it('are in the export with the consents it gave, by name while it is in the household', async () => {
    const h = await plannedHousehold(db);
    const { householdId } = h;
    const robin = await accountOf(h, h.robin);
    await h.inIt(async (tx) => {
      const [kim] = await tx
        .insert(members)
        .values({ householdId, name: 'Kim', role: 'child', birthDate: '2016-03-01' })
        .returning();
      if (!kim) throw new Error('No child');
      await tx.insert(profileGuardians).values({ householdId, memberId: kim.id, accountId: robin });
      await tx.insert(parentalConsents).values({
        householdId,
        memberId: kim.id,
        givenBy: robin,
        givenAt: new Date('2026-10-08T08:00:00Z'),
        text: 'I agree.',
        language: 'en',
      });
      await tx.insert(absences).values({
        householdId,
        memberId: kim.id,
        firstDay: '2026-11-01',
        lastDay: '2026-11-02',
      });
    });
    const answersFor = (child: object) => ({
      guardianOf: [child],
      consentsForMe: [],
      consentsGiven: [
        { child, givenAt: '2026-10-08T08:00:00.000Z', text: 'I agree.', language: 'en' },
      ],
    });
    const file = await exported(h, robin);
    expect(file.households).toMatchObject([answersFor({ name: 'Kim' })]);
    // Nothing else of the child's: neither a birth date nor days away.
    expect(JSON.stringify(file)).not.toMatch(/2016-03-01|2026-11-0/);
    // A child with an account is under it as well.
    const accountId = await managedTestAccount(db, { guardians: [robin] });
    await h.inIt((tx) => tx.update(members).set({ accountId }).where(eq(members.name, 'Kim')));
    const both = await exported(h, robin);
    expect(both.guardianOf).toEqual([{ name: 'Mia' }]);
    expect(both.households).toMatchObject([answersFor({ name: 'Kim' })]);

    // Leaving before there was any history deletes their profile, yet they still answer for Kim. As
    // for a guardian who was never in it, the household isn't named (ADR-0018 §6).
    await leaveHousehold(h.head, { shownAs: 'former member', expected: h.alex });
    expect((await exported(h, robin)).households).toEqual([
      { name: null, memberships: [], ...answersFor({ member: true }) },
    ]);
  });

  it('are in it without their name once their profile is deleted, with the consents it gave (ADR-0012 §2, clarification)', async () => {
    const h = await plannedHousehold(db);
    const { householdId } = h;
    const robin = await accountOf(h, h.robin);
    const kim = await h.inIt(async (tx) => {
      const [child] = await tx
        .insert(members)
        .values({ householdId, name: 'Kim', role: 'child', birthDate: '2016-03-01' })
        .returning({ id: members.id });
      if (!child) throw new Error('No child');
      const memberId = child.id;
      await tx.insert(profileGuardians).values({ householdId, memberId, accountId: robin });
      await tx.insert(parentalConsents).values({
        householdId,
        memberId,
        givenBy: robin,
        givenAt: new Date('2026-10-08T08:00:00Z'),
        text: 'I agree.',
        language: 'en',
      });
      return memberId;
    });
    expect(await deleteProfile({ ...h.head, recentSignIn: true }, { member: kim })).toEqual({
      ok: true,
    });
    const file = await exported(h, robin);
    expect(file.households).toMatchObject([
      {
        guardianOf: [],
        consentsForMe: [],
        consentsGiven: [
          {
            child: { formerMember: true },
            givenAt: '2026-10-08T08:00:00.000Z',
            text: 'I agree.',
            language: 'en',
          },
        ],
      },
    ]);
    // What the record keeps is shown to nobody, guardians included.
    expect(JSON.stringify(file)).not.toMatch(/Kim|2016-03-01/);
  });

  it('leave out a consent whose giver’s account is deleted, also for who has their address since (ADR-0012 §2, clarification)', async () => {
    const h = await plannedHousehold(db);
    const { householdId } = h;
    const robin = await accountOf(h, h.robin);
    const [account] = await db.select().from(accounts).where(eq(accounts.id, robin));
    if (!account) throw new Error('No account');
    await h.inIt(async (tx) => {
      const [kim] = await tx
        .insert(members)
        .values({ householdId, name: 'Kim', role: 'child', birthDate: '2016-03-01' })
        .returning({ id: members.id });
      if (!kim) throw new Error('No child');
      // Robin guards Kim, and someone whose account is gone gave the consent.
      await tx.insert(profileGuardians).values({ householdId, memberId: kim.id, accountId: robin });
      await tx.insert(parentalConsents).values({
        householdId,
        memberId: kim.id,
        giverName: 'Giver of old',
        giverEmail: account.email,
        givenAt: new Date('2026-10-08T08:00:00Z'),
        text: 'I agree.',
        language: 'en',
      });
    });
    const file = await exported(h, robin);
    expect(file.households).toMatchObject([{ guardianOf: [{ name: 'Kim' }], consentsGiven: [] }]);
    expect(JSON.stringify(file)).not.toContain('Giver of old');
  });

  it('leave the consents it gave once their household is deleted, without its name (ADR-0012 §5, §6, clarifications)', async () => {
    const h = await plannedHousehold(db);
    const { householdId } = h;
    const robin = await accountOf(h, h.robin);
    const alex = await accountOf(h, h.alex);
    await h.inIt(async (tx) => {
      const [kim] = await tx
        .insert(members)
        .values({ householdId, name: 'Kim', role: 'child', birthDate: '2016-03-01' })
        .returning({ id: members.id });
      if (!kim) throw new Error('No child');
      const child = { householdId, memberId: kim.id };
      await tx.insert(profileGuardians).values({ ...child, accountId: robin });
      await tx.insert(parentalConsents).values({
        ...child,
        givenBy: robin,
        givenAt: new Date('2026-10-08T08:00:00Z'),
        text: 'I agree.',
        language: 'en',
      });
      const closedAt = new Date(h.clock.now().epochMilliseconds);
      await tx.update(households).set({ closedAt });
    });
    h.clock.advance({ hours: 14 * 24 + 1 });
    const worker = { db, clock: h.clock, logger: recordingLogger() };
    await deleteClosedHouseholds(worker);
    // One it is in comes first, by its name.
    const birch = await plannedHousehold(db);
    await birch.inIt((tx) =>
      tx.update(members).set({ accountId: robin }).where(eq(members.id, birch.robin)),
    );
    const file = await exported(h, robin);
    expect(file.households).toMatchObject([{ name: 'Ash Lane' }, { name: null }]);
    expect(file.households[1]).toEqual({
      name: null,
      memberships: [],
      guardianOf: [],
      consentsForMe: [],
      consentsGiven: [
        {
          child: { member: true },
          givenAt: '2026-10-08T08:00:00.000Z',
          text: 'I agree.',
          language: 'en',
        },
      ],
    });
    expect(JSON.stringify(file)).not.toMatch(/Kim|2016-03-01/);
    // Nothing of it for who gave none, nor for anyone once the records' year is over.
    expect((await exported(h, alex)).households).toEqual([]);
    h.clock.advance({ hours: 366 * 24 });
    await deleteExpiredConsents(worker);
    expect((await exported(h, robin)).households).toMatchObject([{ name: 'Ash Lane' }]);
  });
});
