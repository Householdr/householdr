import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomInt,
  sign,
  type KeyObject,
} from 'node:crypto';
import {
  accountOf,
  addTask,
  completeOccurrence,
  createHousehold,
  draftPlan,
  membership,
  publishPlan,
  queueDueReminders,
  settlePlanWeek,
} from '@householdr/application';
import {
  managedTestAccount,
  makeGrownAdultsIn,
  recordingLogger,
  settableClock,
  settableFlags,
} from '@householdr/application/testing';
import {
  accessKeys,
  accountGuardians,
  absences,
  accountEmails,
  accounts,
  assignments,
  calendarAddresses,
  connect,
  credentials,
  forgetCount,
  households,
  inHousehold,
  members,
  parentalConsents,
  notificationPreferences,
  occurrences,
  notifications,
  passkeys,
  plans,
  profileGuardians,
  pushSubscriptions,
  queueJob,
  recoveryCodes,
  sessions,
  takeOvers,
  tasks,
  twoFactors,
  type Database,
  type JobQueue,
} from '@householdr/db';
import { idleQueue, startTestQueue, testDatabase } from '@householdr/db/testing';
import { createOTP } from '@better-auth/utils/otp';
import { symmetricEncrypt } from 'better-auth/crypto';
import { and, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import {
  forgetAccountEmail,
  prepareAccountEmail,
  queueAccountEmail,
  type AccountEmailContext,
} from './account-emails';
import { createAuth, type Auth } from './auth';
import { cookiesFrom, type Cookie } from './cookies';
import { counterKeys } from './counter-keys';
import { factorChallenge, type Factor, type FactorChange } from './factor';
import { addPasskey, confirmAddingPasskey, passkeyOptions, type PasskeysContext } from './passkeys';
import { codeHash, giveRecoveryCodes } from './recovery-codes';
import { currentSession, sessionCookie, type Session } from './sessions';
import { signInWithPassword, type Client, type SignInContext } from './sign-in';
import { suspendAccount } from './suspension';
import { finishTakeOvers } from './take-over';
import { decideTakeOver } from './take-over-check';
import type { TotpKeys } from './totp-keys';
import { finishTwoFactor, startTwoFactor, type TwoFactorContext } from './two-factor';
import { usedCodeKey } from './two-factor-sign-in';

/** What signs in to an account in tests. */
export interface TestAccount {
  email: string;
  password: string;
}

/**
 * Adds an account with a password, its address confirmed unless said otherwise, reading English
 * with Belgian conventions, and returns its ID.
 */
export async function createTestAccount(
  auth: Auth,
  { email, password }: TestAccount,
  emailVerified = true,
) {
  const internal = await auth.$context;
  const user = await internal.internalAdapter.createUser(
    { name: 'Robin', email, emailVerified, culture: 'en-BE' },
    { method: 'email-password' },
  );
  await internal.internalAdapter.linkAccount({
    userId: user.id,
    providerId: 'credential',
    accountId: user.id,
    password: await internal.password.hash(password),
  });
  return user.id;
}

/**
 * Makes a passkey that no device holds the only way into `accountId`, without the password it was made
 * with, so it has the two factors a head or a guardian needs (ADR-0037 §1).
 */
export async function passkeyInsteadOfPassword({ db }: { db: Database }, accountId: string) {
  await db.delete(credentials).where(eq(credentials.userId, accountId));
  await db.insert(passkeys).values({
    userId: accountId,
    publicKey: 'a-key-no-device-holds',
    credentialID: randomBytes(16).toString('base64url'),
    counter: 0,
    deviceType: 'singleDevice',
    backedUp: false,
  });
}

/**
 * Signs `accountId` in as a device that was approved does (ADR-0010 §4): its session, and the headers
 * a browser sends with it. The only way in for a managed account without a passkey (§7).
 */
export async function testSessionOf(auth: Auth, accountId: string) {
  const { headers } = await auth.api.startApprovedSession({
    body: { accountId },
    returnHeaders: true,
  });
  const cookies = cookiesFrom(headers).map(
    ({ name, value }) => `${name}=${encodeURIComponent(value)}`,
  );
  const sent = new Headers({ cookie: cookies.join('; ') });
  const { session } = await currentSession(auth, sent);
  if (!session) throw new Error('No session');
  return { session, headers: sent };
}

/**
 * Takes household `householdId` out of setup, with its first plan week starting on `firstWeek`,
 * as Start does (ADR-0007 §2, §3), for tests that need a started household without its draft or
 * its entry in the activity log. Its members joined before its first week, whatever the tests'
 * clocks say, so every plan includes them (ADR-0005 §4, clarification).
 */
export async function startTestHousehold(db: Database, householdId: string, firstWeek: string) {
  await inHousehold(db, householdId, async (tx) => {
    await tx.update(households).set({ firstPlanWeek: firstWeek });
    await tx.update(members).set({ joinedAt: new Date(0) });
  });
}

/**
 * Sets household `householdId`'s time zone, unchecked: with one that doesn't exist, whatever reads
 * its week fails, for tests of what an error in one household does to the others.
 */
export async function setTestTimeZone(db: Database, householdId: string, timeZone: string) {
  await inHousehold(db, householdId, (tx) => tx.update(households).set({ timeZone }));
}

/**
 * A time zone in which it is daytime at `now`, from 06:00 until 20:00, whatever the hour and the time
 * of year: Brussels', or while it is evening or night there, Honolulu's, 11 or 12 hours behind.
 */
export function daytimeZone(now: Temporal.Instant): string {
  const { hour } = now.toZonedDateTimeISO('Europe/Brussels');
  return hour >= 6 && hour < 20 ? 'Europe/Brussels' : 'Pacific/Honolulu';
}

/** What day it is now in household `householdId`, in its time zone. */
async function todayIn(db: Database, householdId: string): Promise<Temporal.PlainDate> {
  const [household] = await inHousehold(db, householdId, (tx) =>
    tx.select({ timeZone: households.timeZone }).from(households),
  );
  if (!household) throw new Error('No such household');
  return Temporal.Now.plainDateISO(household.timeZone);
}

/**
 * Adds a child with a managed account (ADR-0010 §7) to household `householdId`, guarded by the accounts
 * `guardians`, and returns the account's ID.
 */
export async function addTestChild(
  db: Database,
  householdId: string,
  guardians: readonly string[] = [],
  birthDate = '2014-03-02',
) {
  const accountId = await managedTestAccount(db, { birthDate, guardians });
  await inHousehold(db, householdId, async (tx) => {
    const [profile] = await tx
      .insert(members)
      .values({ householdId, name: 'Mia', role: 'child', birthDate, accountId })
      .returning({ id: members.id });
    const [givenBy] = guardians;
    if (!profile || givenBy === undefined) return;
    await tx.insert(parentalConsents).values({
      ...{ householdId, memberId: profile.id, childAccountId: accountId, givenBy },
      ...{ givenAt: new Date(), text: 'I agree.', language: 'en' },
    });
  });
  return accountId;
}

/** Adds a child who has made their account their own (ADR-0010 §7), at `email`, to a household. */
export async function addTestChildOfTheirOwn(
  auth: Auth,
  db: Database,
  householdId: string,
  { name, email }: { name: string; email: string },
) {
  const password = randomBytes(16).toString('base64');
  const accountId = await createTestAccount(auth, { email, password });
  await inHousehold(db, householdId, (tx) =>
    tx
      .insert(members)
      .values({ householdId, name, role: 'child', birthDate: '2014-03-02', accountId }),
  );
}

export { breakConnections, idleQueue, startTestQueue } from '@householdr/db/testing';

/**
 * A fresh database for a test server of its own (TEST-11): where to connect, and how to drop it
 * afterwards. A worker on it never plans by itself: the tests draft and publish what they need, and
 * its tick, every minute, would draft or publish more in the middle of one, depending on the day.
 */
export async function serverDatabase() {
  const { db, url, close } = await testDatabase();
  await db.execute(sql`delete from pgboss.schedule where name = 'plan-tick'`);
  return { url, close };
}

/** The secret of the authenticator app of every account `addSecondFactor` is for. */
const testAppSecret = 'anauthenticatorappsownsecretofit';

/**
 * Adds accounts to the database at `url` from a process other than the server's, such as an
 * end-to-end test's. Until sign-up exists, this is how an account comes to be. `totpKey` is the
 * server's own key for two-factor secrets, version 1, for `addSecondFactor`.
 */
export async function testAccounts(url: string, totpKey?: string) {
  const { db, close } = await connect(url, (error) => {
    throw error;
  });
  const secret = randomBytes(32).toString('base64');
  const totpKeys = totpKey ? { current: 1, keys: new Map([[1, totpKey]]) } : testTotpKeys();
  const auth = createAuth({ db, baseUrl: 'http://localhost', secret, totpKeys });
  const idOf = async (email: string) => {
    const [account] = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.email, email));
    if (!account) throw new Error('No such account');
    return account.id;
  };
  return {
    add: (account: TestAccount) => createTestAccount(auth, account),
    /** Suspends the account at `email`, as the operator's command does (ADR-0018 §8). */
    suspend: async (email: string) => {
      const clock = { now: () => Temporal.Now.instant() };
      const result = await suspendAccount(
        { db, clock },
        { email, reason: 'taken-over', caseNumber: '1' },
        { preview: false },
      );
      if (!result.ok) throw new Error(`Not suspended: ${result.error}`);
    },
    /**
     * Turns two-factor on for the account at `email`, as a head with a password needs (ADR-0037 §1),
     * for the app of `appCode`.
     */
    addSecondFactor: async (email: string) => {
      const id = await idOf(email);
      const { secretConfig } = await auth.$context;
      const encrypted = (data: string) => symmetricEncrypt({ key: secretConfig, data });
      const row = { secret: await encrypted(testAppSecret), backupCodes: await encrypted('[]') };
      await db.transaction(async (tx) => {
        await tx.insert(twoFactors).values({ ...row, userId: id, verified: true });
        await tx.update(accounts).set({ twoFactorEnabled: true }).where(eq(accounts.id, id));
      });
    },
    /** The code the app shows now of any account `addSecondFactor` was for: each works once. */
    appCode: () => createOTP(testAppSecret).totp(),
    /**
     * One more recovery code for the account at `email`, to sign in with, and another that is left
     * then: using the last one shows ten new ones first (ADR-0030 §1).
     */
    oneMoreRecoveryCode: async (email: string) => {
      const accountId = await idOf(email);
      const newCode = () =>
        Array.from({ length: 16 }, () => 'ABCDEFGH'.charAt(randomInt(8)))
          .join('')
          .replace(/.{4}(?=.)/g, '$&-');
      const code = newCode();
      const hashes = await Promise.all([code, newCode()].map((one) => codeHash(accountId, one)));
      await db.insert(recoveryCodes).values(hashes.map((hash) => ({ accountId, hash })));
      return code;
    },
    /** Gives the account at `email` a passkey that no device holds, so it can't sign in with it. */
    addPasskey: async (email: string) => {
      await db.insert(passkeys).values({
        userId: await idOf(email),
        publicKey: 'a-key-no-device-holds',
        credentialID: randomBytes(16).toString('base64url'),
        counter: 0,
        deviceType: 'singleDevice',
        backedUp: false,
      });
    },
    /** Gives the account at `email` ten new recovery codes, as signing up does (ADR-0030 §1). */
    giveRecoveryCodes: async (email: string) => {
      const [account] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.email, email));
      if (!account) throw new Error('No such account');
      return giveTestRecoveryCodes({ db }, account.id);
    },
    /** The same, with all of them used but the one it returns. */
    leaveOneRecoveryCode: async (email: string) => {
      const [account] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.email, email));
      if (!account) throw new Error('No such account');
      const codes = await giveTestRecoveryCodes({ db }, account.id);
      return lastTestRecoveryCode({ db }, account.id, codes);
    },
    /**
     * A household named `name`, founded by the account at `email` as its head (ADR-0007 §2).
     * Returns its ID.
     */
    addHousehold: async (email: string, name: string) => {
      const [account] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.email, email));
      if (!account) throw new Error('No such account');
      const result = await createHousehold(
        {
          db,
          actor: { account: account.id, twoFactor: true },
          account: await accountOf(db, account.id),
        },
        {
          name,
          headName: 'Robin',
          country: 'BE',
          timeZone: 'Europe/Brussels',
          language: 'en',
          weekStartDay: 1,
          adult: true,
        },
      );
      if (!result.ok) throw new Error(`No household: ${result.error}`);
      return result.householdId;
    },
    /**
     * Moves household `householdId`, before it has tasks, to a time zone in which it is daytime now, so
     * that neither its day nor its week ends during a test. Its settings don't offer that zone, so it
     * isn't for a test that saves them. Returns the time zone.
     */
    moveToDaytime: async (householdId: string) => {
      const timeZone = daytimeZone(Temporal.Now.instant());
      await setTestTimeZone(db, householdId, timeZone);
      return timeZone;
    },
    /**
     * Makes the account at `email` a member of household `householdId`, named `name`: an adult, as
     * accepting an invitation will (ADR-0010 §5), a head, or a child.
     */
    addMember: async (
      email: string,
      householdId: string,
      name = 'Sam',
      role: 'head' | 'adult' | 'child' = 'adult',
    ) => {
      const [account] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.email, email));
      if (!account) throw new Error('No such account');
      await inHousehold(db, householdId, (tx) =>
        tx.insert(members).values({
          householdId,
          name,
          role,
          accountId: account.id,
          birthDate: role === 'child' ? '2014-03-02' : null,
        }),
      );
    },
    /**
     * Adds weekly tasks named `names` to household `householdId`, as its head at `email` does on
     * the tasks page: with two factors (ADR-0010 §3).
     */
    addTasks: async (email: string, householdId: string, ...names: string[]) => {
      const [account] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.email, email));
      if (!account) throw new Error('No such account');
      const clock = { now: () => Temporal.Now.instant() };
      const member = await membership({ db, clock }, account.id, householdId);
      if (!member) throw new Error('Not a member');
      for (const name of names) {
        const result = await addTask(
          { db, clock, householdId, member },
          { name, duration: 20, frequency: 'weekly', onMiss: 'roll over' },
        );
        if (!result.ok) throw new Error(`No task: ${result.error}`);
      }
    },
    /**
     * Adds a task to household `householdId`, starting today, as its head with two factors would
     * (ADR-0004 §3).
     */
    addTask: async (
      householdId: string,
      task: {
        name: string;
        duration: number;
        frequency: string;
        /** How long after it was last done it is due, for `since-last-done` (ADR-0004 §8). */
        everyCount?: number;
        everyUnit?: string;
        onMiss?: string;
        /** Its times on its day (ADR-0004 §4), for a task at set times. */
        window?: { from: string; to: string };
      },
    ) => {
      const [found] = await inHousehold(db, householdId, (tx) =>
        tx
          .select({ id: members.id })
          .from(members)
          .where(and(eq(members.role, 'head'), isNull(members.leftAt))),
      );
      if (!found) throw new Error('No head');
      const head = { id: found.id, role: 'head' as const, hasAccount: true, twoFactor: true };
      const clock = { now: () => Temporal.Now.instant() };
      const context = { db, clock, householdId, member: head };
      const { window, ...fields } = task;
      const result = await addTask(context, {
        onMiss: 'roll over',
        ...fields,
        ...(window && {
          when: 'set',
          fromDay: 0,
          fromTime: window.from,
          toDay: 0,
          toTime: window.to,
        }),
      });
      if (!result.ok) throw new Error(`No task: ${result.error}`);
    },
    /** Moves the one-off task `name` of household `householdId` to a week long over, never planned. */
    letOneOffPass: async (householdId: string, name: string) => {
      await inHousehold(db, householdId, (tx) =>
        tx.update(tasks).set({ once: '2026-01-05', deadline: null }).where(eq(tasks.name, name)),
      );
    },
    /**
     * Has the one-off task `name`, in this week's plan of household `householdId`, be one of last week
     * that this week carries over.
     */
    carryOverOneOff: async (householdId: string, name: string) => {
      await inHousehold(db, householdId, async (tx) => {
        const [held] = await tx
          .select({ occurrence: occurrences, week: plans })
          .from(assignments)
          .innerJoin(plans, eq(plans.id, assignments.planId))
          .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
          .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
          .where(eq(tasks.name, name));
        if (!held?.occurrence.date) throw new Error('No such one-off in a plan');
        const { occurrence, week } = held;
        const earlier = (day: string) =>
          Temporal.PlainDate.from(day).subtract({ days: 7 }).toString();
        const once = earlier(held.occurrence.date);
        const window = {
          windowStart: sql`${occurrence.windowStart}::timestamptz - interval '7 days'`,
          windowEnd: sql`${occurrence.windowEnd}::timestamptz - interval '7 days'`,
        };
        const [last] = await tx
          .insert(plans)
          .values({
            householdId,
            weekStart: earlier(week.weekStart),
            weekEnd: week.weekStart,
            status: 'published',
            draftedAt: week.draftedAt,
            publishedAt: week.publishedAt,
          })
          .returning({ id: plans.id });
        if (!last) throw new Error('No plan was written.');
        await tx.update(tasks).set({ once, deadline: null }).where(eq(tasks.id, occurrence.taskId));
        await tx
          .update(occurrences)
          .set({ date: once, ...window })
          .where(eq(occurrences.id, occurrence.id));
        await tx.insert(assignments).values({
          householdId,
          planId: last.id,
          occurrenceId: occurrence.id,
          ...window,
          unassignedCause: 'nobody eligible',
        });
      });
    },
    /**
     * Has the set times of task `name` in the plans of household `householdId` end `minutes` after
     * they begin: over once they began, unless told otherwise.
     */
    letTimesPass: async (householdId: string, name: string, minutes = 1) => {
      await inHousehold(db, householdId, (tx) =>
        tx
          .update(assignments)
          .set({ windowEnd: sql`${assignments.windowStart} + make_interval(mins => ${minutes})` })
          .from(occurrences)
          .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
          .where(and(eq(occurrences.id, assignments.occurrenceId), eq(tasks.name, name))),
      );
    },
    /**
     * Plans an absence for the account at `email` in household `householdId`, both days included,
     * as `YYYY-MM-DD` (ADR-0005 §2).
     */
    absent: async (householdId: string, email: string, firstDay: string, lastDay: string) => {
      const [account] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.email, email));
      if (!account) throw new Error('No such account');
      await inHousehold(db, householdId, async (tx) => {
        const [member] = await tx
          .select({ id: members.id })
          .from(members)
          .where(eq(members.accountId, account.id));
        if (!member) throw new Error('Not a member');
        await tx.insert(absences).values({ householdId, memberId: member.id, firstDay, lastDay });
      });
    },
    /**
     * Makes the child named `name` in household `householdId` 18 years old, as if time had passed
     * since their birth date was entered.
     */
    turnEighteen: async (householdId: string, name: string) => {
      const birthDate = Temporal.Now.plainDateISO().subtract({ years: 18, days: 7 }).toString();
      await inHousehold(db, householdId, (tx) =>
        tx.update(members).set({ birthDate }).where(eq(members.name, name)),
      );
    },
    /**
     * Adds a profile without an account named `name` to household `householdId`, as a head does
     * (ADR-0007 §1), and sets what a head can set for it before the start: a share, in percent
     * (ADR-0001 §4), and days away, both days included, as `YYYY-MM-DD` (ADR-0018 §4).
     */
    addProfile: async (
      householdId: string,
      name: string,
      { share, away }: { share?: number; away?: [string, string] } = {},
    ) => {
      await inHousehold(db, householdId, async (tx) => {
        const [profile] = await tx
          .insert(members)
          .values({ householdId, name, role: 'adult', sharePercent: share ?? null })
          .returning({ id: members.id });
        if (!profile) throw new Error('No profile');
        if (away) {
          const [firstDay, lastDay] = away;
          await tx
            .insert(absences)
            .values({ householdId, memberId: profile.id, firstDay, lastDay });
        }
      });
    },
    /**
     * Adds a child's profile named `name` to household `householdId`, born `birthDate` as
     * `YYYY-MM-DD`, whose guardians are the accounts at `guardians` (ADR-0010 §1).
     */
    addChild: async (
      householdId: string,
      name: string,
      birthDate: string,
      ...guardians: string[]
    ) => {
      const theirs = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(inArray(accounts.email, guardians));
      if (theirs.length !== guardians.length) throw new Error('No such account');
      await inHousehold(db, householdId, async (tx) => {
        const [child] = await tx
          .insert(members)
          .values({ householdId, name, role: 'child', birthDate })
          .returning({ id: members.id });
        if (!child) throw new Error('No child');
        await tx
          .insert(profileGuardians)
          .values(theirs.map(({ id }) => ({ householdId, memberId: child.id, accountId: id })));
      });
    },
    /**
     * Makes the managed account of a child, Mia, guarded by the account at `guardian` (ADR-0010 §7),
     * with a passkey, and signs it in on a device named `browser` on Android for each of `browsers`.
     * The child is born on `birthDate`, or under every consent age, and has a profile in
     * `household`, if one is given. The accounts at `others` guard it too.
     */
    addChildAccount: async (
      guardian: string,
      browsers: readonly string[],
      {
        birthDate,
        household,
        others = [],
      }: { birthDate?: string; household?: string; others?: readonly string[] } = {},
    ) => {
      const [account] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.email, guardian));
      if (!account) throw new Error('No such account');
      const child = household
        ? await addTestChild(db, household, [account.id], birthDate)
        : await managedTestAccount(db, { guardians: [account.id], birthDate });
      await db.insert(accountGuardians).select(
        db
          .select({ childId: sql<string>`${child}::uuid`.as('child_id'), guardianId: accounts.id })
          .from(accounts)
          .where(inArray(accounts.email, [...others])),
      );
      for (const browser of browsers) {
        const { session } = await testSessionOf(auth, child);
        await db
          .update(sessions)
          .set({ browser, system: 'Android' })
          .where(eq(sessions.id, session.id));
      }
    },
    /** Makes an adult of the children of household `householdId` who are 18, as the worker does. */
    makeGrownAdults: (householdId: string) =>
      makeGrownAdultsIn({ db, clock: { now: () => Temporal.Now.instant() } }, householdId),
    /** Sets the share of the account at `email` in household `householdId`, in percent. */
    setShare: async (householdId: string, email: string, percent: number) => {
      const account = db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.email, email));
      await inHousehold(db, householdId, (tx) =>
        tx
          .update(members)
          .set({ sharePercent: percent })
          .where(inArray(members.accountId, account)),
      );
    },
    /**
     * Takes household `householdId` out of setup from this plan week on, and drafts next week's
     * plan as the scheduler does at its draft time (ADR-0006 §2, ADR-0007 §2). Returns the next
     * week's first day.
     */
    draftNextWeek: async (householdId: string) => {
      const today = await todayIn(db, householdId);
      // Weeks start on Mondays, as `addHousehold` makes them.
      const monday = today.subtract({ days: today.dayOfWeek - 1 });
      const week = monday.add({ weeks: 1 }).toString();
      await startTestHousehold(db, householdId, monday.toString());
      const scheduler = {
        db,
        clock: { now: () => Temporal.Now.instant() },
        householdId,
        member: 'scheduler' as const,
      };
      const result = await draftPlan(scheduler, { week });
      if (!result.ok) throw new Error(`No draft: ${result.error}`);
      return week;
    },
    /**
     * Takes household `householdId` out of setup from this plan week on, and drafts and publishes
     * this week's plan for the days left, as starting now and a head publishing its draft do
     * (ADR-0006 §2, ADR-0007 §3), without an entry in the activity log.
     */
    publishThisWeek: async (householdId: string) => {
      const today = await todayIn(db, householdId);
      // Weeks start on Mondays, as `addHousehold` makes them.
      const week = today.subtract({ days: today.dayOfWeek - 1 }).toString();
      await startTestHousehold(db, householdId, week);
      const scheduler = {
        db,
        clock: { now: () => Temporal.Now.instant() },
        householdId,
        member: 'scheduler' as const,
      };
      const drafted = await draftPlan(scheduler, { week });
      if (!drafted.ok) throw new Error(`No draft: ${drafted.error}`);
      const published = await publishPlan(scheduler, { week });
      if (!published.ok) throw new Error(`Not published: ${published.error}`);
    },
    /** Has the 7 days be over that make `email` the address of a child's account (ADR-0043 §1). */
    endTakeOverWait: async (email: string) => {
      await db
        .update(takeOvers)
        .set({ startedAt: sql`${takeOvers.startedAt} - interval '7 days'` })
        .where(eq(takeOvers.email, email));
      const queue = await startTestQueue(db);
      try {
        const clock = { now: () => Temporal.Now.instant() };
        await finishTakeOvers({ db, clock, queue, logger: recordingLogger() });
      } finally {
        await queue.stop({ graceful: false });
      }
    },
    /** Has the operator find that the child of `email`'s take-over asked for it (ADR-0043 §3). */
    foundToBeTheChild: async (email: string) => {
      const [open] = await db.select().from(takeOvers).where(eq(takeOvers.email, email));
      const queue = await startTestQueue(db);
      try {
        const context = { db, queue, clock: { now: () => Temporal.Now.instant() } };
        const yes = { account: open?.accountId, decision: 'yes', address: email, caseNumber: '1' };
        const decided = await decideTakeOver(context, yes, { preview: false });
        if (!decided.ok) throw new Error(`Not decided: ${decided.error}`);
      } finally {
        await queue.stop({ graceful: false });
      }
    },
    /** Writes the reminders due now, as the worker's tick does (ADR-0014 §4, §7), without push. */
    remind: async () => {
      const queue = await startTestQueue(db);
      try {
        await queueDueReminders({
          db,
          clock: { now: () => Temporal.Now.instant() },
          flags: settableFlags(),
          pushOffered: false,
          queue,
          logger: recordingLogger(),
        });
      } finally {
        await queue.stop({ graceful: false });
      }
    },
    /**
     * Has the worker send the account at `email` its morning e-mail from household `householdId`,
     * as if what waits for it came, and its plan was published, an hour ago, the quiet hours it
     * saved ended since, and any weekly summary was chosen before (ADR-0014 §2, §5).
     */
    sendMorningEmail: async (householdId: string, email: string) => {
      const now = Temporal.Now.zonedDateTimeISO('Europe/Brussels');
      const timeAt = (minutesAgo: number) =>
        now.subtract({ minutes: minutesAgo }).toPlainTime().toString({ smallestUnit: 'minute' });
      const [account] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.email, email));
      if (!account) throw new Error('No such account');
      const saved = await db
        .update(notificationPreferences)
        .set({ quietStart: timeAt(120), quietEnd: timeAt(30) })
        .where(eq(notificationPreferences.accountId, account.id))
        .returning();
      if (saved.length === 0) throw new Error('No saved settings');
      await db
        .update(notificationPreferences)
        .set({ weekSummarySince: new Date(now.subtract({ hours: 2 }).epochMilliseconds) })
        .where(
          and(
            eq(notificationPreferences.accountId, account.id),
            isNotNull(notificationPreferences.weekSummarySince),
          ),
        );
      const queue = await startTestQueue(db);
      try {
        await inHousehold(db, householdId, async (tx) => {
          const [member] = await tx
            .select({ id: members.id })
            .from(members)
            .where(eq(members.accountId, account.id));
          if (!member) throw new Error('Not a member');
          const at = new Date(now.subtract({ hours: 1 }).epochMilliseconds);
          await tx
            .update(notifications)
            .set({ at, emailAfter: at })
            .where(and(eq(notifications.memberId, member.id), isNotNull(notifications.emailAfter)));
          await tx.update(plans).set({ publishedAt: at }).where(isNotNull(plans.publishedAt));
          await queueJob(queue, tx, 'morning-email', { household: householdId, member: member.id });
        });
      } finally {
        await queue.stop({ graceful: false });
      }
    },
    /**
     * Takes household `householdId` out of setup from last plan week on, gives it `tasks` and
     * plans that week as the scheduler did before it began, has the accounts at `doneBy` do every
     * task it gave them, and settles it, now that it is over (ADR-0002 §1, §7). Returns the week's
     * first day.
     */
    settleLastWeek: async (
      householdId: string,
      {
        tasks,
        doneBy,
      }: {
        tasks: { name: string; duration: number; frequency: string }[];
        doneBy: string[];
      },
    ) => {
      const timeZone = 'Europe/Brussels';
      const today = Temporal.Now.plainDateISO(timeZone);
      // Weeks start on Mondays in Brussels, as `addHousehold` makes them.
      const week = today.subtract({ days: today.dayOfWeek - 1 + 7 });
      const at = (day: Temporal.PlainDate) => ({
        now: () => day.toZonedDateTime(timeZone).toInstant(),
      });
      await startTestHousehold(db, householdId, week.toString());
      const rows = await inHousehold(db, householdId, (tx) =>
        tx
          .select({ id: members.id, role: members.role, email: accounts.email })
          .from(members)
          .innerJoin(accounts, eq(accounts.id, members.accountId)),
      );
      const memberAt = (email: string) => {
        const row = rows.find((r) => r.email === email);
        if (!row) throw new Error('Not a member');
        return { id: row.id, role: row.role, hasAccount: true, twoFactor: row.role === 'head' };
      };
      const head = rows.find((r) => r.role === 'head');
      if (!head) throw new Error('No head');
      // The Saturday before the week, its draft time.
      const before = at(week.subtract({ days: 2 }));
      for (const task of tasks) {
        const context = { db, clock: before, householdId, member: memberAt(head.email) };
        const result = await addTask(context, { onMiss: 'roll over', ...task });
        if (!result.ok) throw new Error(`No task: ${result.error}`);
      }
      const scheduler = { db, clock: before, householdId, member: 'scheduler' as const };
      const drafted = await draftPlan(scheduler, { week: week.toString() });
      if (!drafted.ok || !drafted.planned) throw new Error('No draft');
      await publishPlan(scheduler, { week: week.toString() });
      for (const email of doneBy) {
        const member = memberAt(email);
        const theirs = await inHousehold(db, householdId, (tx) =>
          tx
            .select({ occurrence: assignments.occurrenceId })
            .from(assignments)
            .innerJoin(plans, eq(plans.id, assignments.planId))
            .where(and(eq(plans.weekStart, week.toString()), eq(assignments.memberId, member.id))),
        );
        // On the Sunday that ends it.
        const context = { db, clock: at(week.add({ days: 6 })), householdId, member };
        for (const { occurrence } of theirs) {
          const result = await completeOccurrence(context, { occurrence });
          if (!result.ok) throw new Error(`Not done: ${result.error}`);
        }
      }
      const now = { now: () => Temporal.Now.instant() };
      const settled = await settlePlanWeek({ ...scheduler, clock: now }, { week: week.toString() });
      if (!settled.ok || !settled.settled) throw new Error('Not settled');
      return week.toString();
    },
    /** Makes every sign-in of the account at `email` 11 minutes old (ADR-0010 §6). */
    signedInLongAgo: async (email: string) => {
      const at = new Date(Temporal.Now.instant().subtract({ minutes: 11 }).epochMilliseconds);
      const account = db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.email, email));
      await db.update(sessions).set({ createdAt: at }).where(inArray(sessions.userId, account));
    },
    close,
  };
}

/** A key of its own to encrypt two-factor secrets with, as version 1 (ADR-0017 §7). */
export const testTotpKeys = (): TotpKeys => ({
  current: 1,
  keys: new Map([[1, randomBytes(32).toString('base64')]]),
});

/** What signing in needs, over a fresh database and with a clock the test sets (TEST-11). */
export async function testSignInContext() {
  const { db, owner, url, close } = await testDatabase();
  const secret = randomBytes(32).toString('base64');
  const totpKeys = testTotpKeys();
  const context = {
    auth: createAuth({ db, baseUrl: 'https://householdr.example.org', secret, totpKeys }),
    db,
    clock: settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z')),
    counterKey: counterKeys(secret),
    queue: idleQueue,
  } satisfies SignInContext & { queue: JobQueue };
  return { context, owner, url, close, secret, totpKeys };
}

/** Turns push on in `session`, for the browser that `endpoint` reaches. */
export const addTestPush = (
  db: Database,
  { id, accountId }: Session,
  endpoint = `https://push.example.org/${id}`,
) =>
  db
    .insert(pushSubscriptions)
    .values({ accountId, sessionId: id, endpoint, p256dh: 'key', auth: 'secret' });

/**
 * Gives the account an address for its calendar and an access key, and returns whether either still
 * works (ADR-0041 §2, ADR-0025 §2).
 */
export async function giveTestCalendar(db: Database, accountId: string) {
  const tokenHash = randomBytes(32).toString('base64url');
  await db.insert(calendarAddresses).values({ accountId, tokenHash, madeOn: '2026-10-08' });
  const secretHash = await giveTestAccessKey(db, accountId);
  return async () =>
    (await db.$count(calendarAddresses, eq(calendarAddresses.tokenHash, tokenHash))) > 0 ||
    (await db.$count(accessKeys, eq(accessKeys.secretHash, secretHash))) > 0;
}

/** Gives the account an access key (ADR-0025 §2), and returns its secret's hash. */
export async function giveTestAccessKey(db: Database, accountId: string) {
  const secretHash = randomBytes(32).toString('base64url');
  const madeOn = Temporal.Now.plainDateISO('UTC').toString();
  await db
    .insert(accessKeys)
    .values({ accountId, name: 'Kitchen screen', mayMark: false, secretHash, madeOn });
  return secretHash;
}

/** The browsers that get a push for the account of `session`, each with the session it is for. */
export const testPushes = (db: Database, { accountId }: Session) =>
  db
    .select({ session: pushSubscriptions.sessionId, endpoint: pushSubscriptions.endpoint })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.accountId, accountId))
    .orderBy(pushSubscriptions.endpoint);

/**
 * A browser signed in to `account`, or to a new one, which is signed in on another device too, and
 * has push on on both. `left` says which of the two sessions are left, and which devices still get a
 * push, for whichever session.
 */
export async function signedInBrowser(
  context: SignInContext & { queue: JobQueue },
  account?: TestAccount,
) {
  const mark = randomBytes(8).toString('hex');
  const { email, password } = account ?? {
    email: `browser-${mark}@example.org`,
    password: 'correct horse battery staple',
  };
  if (!account) await createTestAccount(context.auth, { email, password });
  const signIn = async (device: string) => {
    const result = await signInWithPassword(context, { email, password }, testClient);
    if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
    const cookie = result.cookies
      .map(({ name, value }) => `${name}=${encodeURIComponent(value)}`)
      .join('; ');
    const { session } = await currentSession(context.auth, new Headers({ cookie }));
    if (!session) throw new Error('No session');
    const endpoint = `https://push.example.org/${mark}-${device}`;
    await addTestPush(context.db, session, endpoint);
    return { device, session, endpoint };
  };
  const here = await signIn('here');
  const devices = [here, await signIn('elsewhere')];
  const nameOf = ({ device }: { device: string }) => device;
  const left = async () => {
    const rows = await context.db.select({ id: sessions.id }).from(sessions);
    const pushes = await context.db
      .select({ endpoint: pushSubscriptions.endpoint })
      .from(pushSubscriptions);
    return {
      signedIn: devices.filter((d) => rows.some(({ id }) => id === d.session.id)).map(nameOf),
      pushed: devices.filter((d) => pushes.some((p) => p.endpoint === d.endpoint)).map(nameOf),
    };
  };
  return { session: here.session, left };
}

/** What a browser that signs in again leaves: its earlier session has ended, and nothing else. */
export const onlyElsewhere = { signedIn: ['elsewhere'], pushed: ['elsewhere'] };

/** What a sign-in that fails, or isn't finished, leaves: everything. */
export const hereAndElsewhere = {
  signedIn: ['here', 'elsewhere'],
  pushed: ['here', 'elsewhere'],
};

/** The bytes of a key in base 32 (RFC 4648), as authenticator apps take it. */
function fromBase32(key: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const character of key.replaceAll(' ', '').toUpperCase()) {
    value = ((value << 5) | alphabet.indexOf(character)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 255);
    }
  }
  return Buffer.from(bytes);
}

/**
 * The code an authenticator app set up with `key` shows at `at` (RFC 6238): six digits, a new one
 * every 30 seconds. The library checks codes against the system's clock, so that is the default.
 */
export function totpCode(key: string, at: Temporal.Instant = Temporal.Now.instant()) {
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(at.epochMilliseconds / 30_000)));
  const hash = createHmac('sha1', fromBase32(key)).update(step).digest();
  const offset = (hash.at(-1) ?? 0) & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Ten recovery codes for `accountId`, as signing up gives them (ADR-0030 §1). */
export const giveTestRecoveryCodes = ({ db }: { db: Database }, accountId: string) =>
  db.transaction((tx) => giveRecoveryCodes(tx, accountId));

/**
 * The password with a recovery code, one of ten new ones: what an account with a passkey and no
 * two-factor confirms a change with, besides that passkey (ADR-0037 §1).
 */
export async function testCodeFactor(
  context: { db: Database },
  accountId: string,
  password: string,
): Promise<Factor> {
  const [code] = await giveTestRecoveryCodes(context, accountId);
  return testPasswordFactor(password, code);
}

/** One of the `codes` of `accountId`, as its last: the others are gone, as if they were used. */
export async function lastTestRecoveryCode(
  { db }: { db: Database },
  accountId: string,
  [last = '']: string[],
) {
  const kept = await codeHash(accountId, last);
  await db
    .delete(recoveryCodes)
    .where(and(eq(recoveryCodes.accountId, accountId), ne(recoveryCodes.hash, kept)));
  return last;
}

/**
 * Turns two-factor on for the account of `session`, signed in with `cookie`, the way the security
 * page does, with `factor` and a code from the setup's key (ADR-0010 §2, ADR-0028 §3). As if that was
 * a while ago, the code isn't remembered as used, so a test can go on with the one the app shows now.
 * Returns the key, new recovery codes, and the session that replaced this one with its cookie.
 */
export async function turnOnTestTwoFactor(
  context: TwoFactorContext,
  session: Session,
  cookie: Cookie,
  factor: Factor,
) {
  const started = await startTwoFactor(context, session);
  if (!started.ok) throw new Error(`Not started: ${started.error}`);
  const headers = new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` });
  const { key } = started.setup;
  const code = totpCode(key);
  const finished = await finishTwoFactor(context, session, headers, { key, code }, factor);
  if (!finished.ok) throw new Error(`Not finished: ${finished.error}`);
  await forgetCount(context.db, usedCodeKey(context, session.accountId, code));
  const replaced = finished.cookies.find(({ name }) => name === sessionCookie);
  if (!replaced) throw new Error('No new session');
  const recoveryCodes = await giveTestRecoveryCodes(context, session.accountId);
  return { key, recoveryCodes, session: finished.session, cookie: replaced };
}

/**
 * A password reset e-mail waiting for `accountId`, its job queued on `queue` when given, as the
 * request for one writes it (ADR-0014 §7, clarification). Returns its row's ID.
 */
export async function waitingAccountEmail(db: Database, accountId: string, queue?: JobQueue) {
  if (queue)
    return db.transaction((tx) => queueAccountEmail(tx, queue, accountId, 'password-reset'));
  const [row] = await db
    .insert(accountEmails)
    .values({ kind: 'password-reset', accountId })
    .returning({ id: accountEmails.id });
  if (!row) throw new Error('No row');
  return row.id;
}

/**
 * The token of a link to sign up as `email`, made as the worker makes it for its e-mail
 * (ADR-0010 §1, clarification).
 */
export async function signUpLinkTo(context: AccountEmailContext, email: string) {
  const [row] = await context.db
    .insert(accountEmails)
    .values({ kind: 'sign-up', email })
    .returning({ id: accountEmails.id });
  if (!row) throw new Error('No row');
  const prepared = await prepareAccountEmail(context, row.id);
  if (prepared?.kind !== 'sign-up') throw new Error('No link');
  await forgetAccountEmail(context, row.id);
  return prepared.link.split('/').at(-1) ?? '';
}

/** The few CBOR types WebAuthn's structures use: integers, byte strings, text and maps. */
type Cbor = number | string | Uint8Array | Map<number | string, Cbor>;

function cbor(value: Cbor): Buffer {
  const head = (major: number, length: number) =>
    length < 24
      ? Buffer.from([(major << 5) | length])
      : length < 256
        ? Buffer.from([(major << 5) | 24, length])
        : Buffer.from([(major << 5) | 25, length >> 8, length & 255]);
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') {
    const text = Buffer.from(value);
    return Buffer.concat([head(3, text.length), text]);
  }
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([
    head(5, value.size),
    ...Array.from(value, ([key, item]) => Buffer.concat([cbor(key), cbor(item)])),
  ]);
}

/** What a site asks of an authenticator: to make a passkey, or to sign in with one. */
interface TestCreationOptions {
  challenge: string;
  rp: { id?: string };
}
interface TestRequestOptions {
  challenge: string;
  rpId?: string;
  allowCredentials?: { id: string }[];
}

/**
 * A software authenticator, like the one built into a phone, that says yes to every fingerprint.
 * It answers as a browser hands answers back from `navigator.credentials` (WebAuthn's JSON form),
 * with ES256 keys and no attestation, and keeps the passkeys it made to sign in with them. With
 * `verifies` off, it answers without having checked who holds it, as a security key without a PIN
 * can.
 */
export function testAuthenticator() {
  const made = new Map<string, { privateKey: KeyObject; signCount: number }>();
  const person = { verified: true };
  /** The flags of an answer: the user was present, and verified unless that is off. */
  const flags = () => 0x01 | (person.verified ? 0x04 : 0);
  const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest();
  const clientData = (type: string, challenge: string, origin: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin }));
  return {
    set verifies(verifies: boolean) {
      person.verified = verifies;
    },
    /** A passkey made for registration `options` on the site at `origin`. */
    register(options: TestCreationOptions, origin: string) {
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const jwk = publicKey.export({ format: 'jwk' });
      const credentialId = randomBytes(16);
      made.set(credentialId.toString('base64url'), { privateKey, signCount: 0 });
      const coseKey = new Map<number, Cbor>([
        [1, 2], // key type: EC2
        [3, -7], // algorithm: ES256
        [-1, 1], // curve: P-256
        [-2, Buffer.from(jwk.x ?? '', 'base64url')],
        [-3, Buffer.from(jwk.y ?? '', 'base64url')],
      ]);
      const authenticatorData = Buffer.concat([
        sha256(options.rp.id ?? ''),
        Buffer.from([flags() | 0x40]), // a credential follows
        Buffer.alloc(4), // signature counter
        Buffer.alloc(16), // no AAGUID
        Buffer.from([0, credentialId.length]),
        credentialId,
        cbor(coseKey),
      ]);
      const attestation = new Map<string, Cbor>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authenticatorData],
      ]);
      return {
        id: credentialId.toString('base64url'),
        rawId: credentialId.toString('base64url'),
        type: 'public-key',
        response: {
          clientDataJSON: clientData('webauthn.create', options.challenge, origin).toString(
            'base64url',
          ),
          attestationObject: cbor(attestation).toString('base64url'),
          transports: ['internal'],
        },
        clientExtensionResults: {},
        authenticatorAttachment: 'platform',
      };
    },
    /**
     * Signs the challenge of sign-in `options` on the site at `origin` with one of the passkeys it
     * made: the first the site allows, or the first it made when the site allows any.
     */
    authenticate(options: TestRequestOptions, origin: string) {
      const allowed = options.allowCredentials?.map((credential) => credential.id) ?? [];
      const id = [...made.keys()].find((key) => allowed.length === 0 || allowed.includes(key));
      const passkey = id === undefined ? undefined : made.get(id);
      if (id === undefined || !passkey) throw new Error('No passkey for this site.');
      passkey.signCount += 1;
      const signCount = Buffer.alloc(4);
      signCount.writeUInt32BE(passkey.signCount);
      const authenticatorData = Buffer.concat([
        sha256(options.rpId ?? ''),
        Buffer.from([flags()]),
        signCount,
      ]);
      const data = clientData('webauthn.get', options.challenge, origin);
      const signature = sign(
        'sha256',
        Buffer.concat([authenticatorData, sha256(data)]),
        passkey.privateKey,
      );
      return {
        id,
        rawId: id,
        type: 'public-key',
        response: {
          clientDataJSON: data.toString('base64url'),
          authenticatorData: authenticatorData.toString('base64url'),
          signature: signature.toString('base64url'),
        },
        clientExtensionResults: {},
        authenticatorAttachment: 'platform',
      };
    },
  };
}

export type TestAuthenticator = ReturnType<typeof testAuthenticator>;

/**
 * Adds a passkey made by `authenticator` to the account of `session`, signed in with `cookie` from
 * `client`, the way the security page does, confirmed with `factor` (ADR-0028 §3), and returns what
 * came of it.
 */
export async function addTestPasskey(
  context: PasskeysContext,
  session: Session,
  cookie: Cookie,
  client: Client,
  factor: Factor,
  authenticator: TestAuthenticator = testAuthenticator(),
) {
  const headers = (...cookies: Cookie[]) =>
    new Headers({
      cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
      'user-agent': client.userAgent ?? '',
    });
  const confirmed = await confirmAddingPasskey(context, session, factor);
  if (!confirmed.ok) return confirmed;
  const options = await passkeyOptions(context, session, confirmed.token, headers(cookie));
  if (!options.ok) return options;
  const origin = new URL(context.auth.options.baseURL).origin;
  const response = authenticator.register(options.options as TestCreationOptions, origin);
  const sent = headers(cookie, ...options.cookies);
  return addPasskey(context, session, confirmed.token, sent, { response }, client);
}

/** The client of a test's change: an address for documentation (RFC 5737), and no browser. */
const testClient: Client = { address: '192.0.2.1', userAgent: null };

/**
 * The account's `password`, and a code from its app or a recovery code while two-factor is on, as
 * a change's form sends them to show it is the account's holder (ADR-0028 §3).
 */
export const testPasswordFactor = (password: string, code?: string): Factor => ({
  password,
  ...(code === undefined ? {} : { code }),
  headers: new Headers(),
  client: testClient,
});

/**
 * A passkey of `authenticator` answering a challenge for `change` of `session`, signed in with
 * `cookie`, as the security page sends it with the change (ADR-0028 §3).
 */
export async function testPasskeyFactor(
  context: SignInContext,
  session: Session,
  cookie: Cookie,
  change: FactorChange,
  authenticator: TestAuthenticator,
): Promise<Factor> {
  const headers = (...cookies: Cookie[]) =>
    new Headers({
      cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
    });
  const challenge = await factorChallenge(context, session, headers(cookie), { change });
  if (!challenge.ok) throw new Error(`No challenge: ${challenge.error}`);
  const origin = new URL(context.auth.options.baseURL).origin;
  const answer = authenticator.authenticate(challenge.options as TestRequestOptions, origin);
  return {
    passkey: JSON.stringify(answer),
    headers: headers(cookie, ...challenge.cookies),
    client: testClient,
  };
}

/**
 * Has `first` and then `second`, two changes to one account that each queue an account e-mail, meet
 * midway: `first` stops as it queues its e-mail, `second` starts and gets as far as it can, and then
 * both go on. Returns what came of them. The database must have no other work.
 */
export async function meetingMidway<A, B>(
  db: Database,
  first: () => Promise<A>,
  second: () => Promise<B>,
) {
  /** Waits, at most 4 seconds, until `count` connections to this database wait for a lock. */
  const blocked = async (count: number) => {
    for (const until = Date.now() + 4_000; Date.now() < until;) {
      const { rows } = await db.execute(
        sql`select pid from pg_stat_activity
        where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`,
      );
      if (rows.length === count) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Not ${String(count)} waiting for a lock.`);
  };
  let one!: Promise<PromiseSettledResult<A>[]>;
  let other!: Promise<PromiseSettledResult<B>[]>;
  await db.transaction(async (tx) => {
    await tx.execute(sql`lock table auth.account_emails in share mode`);
    one = Promise.allSettled([first()]);
    await blocked(1);
    other = Promise.allSettled([second()]);
    await blocked(2);
  });
  return [...(await one), ...(await other)];
}
