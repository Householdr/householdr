import { sql } from 'drizzle-orm';
import { fromDrizzle, PgBoss, type Db } from 'pg-boss';
import type { Database, Transaction } from './connection';

/**
 * Every queue, with what its jobs carry: an ID, never personal data, which a job would otherwise
 * keep in the queue's archive (ADR-0014 §7, clarification). Of our own errors, a failed job
 * keeps only a code.
 */
export interface Jobs {
  /** An account e-mail to send: the ID of its row in `auth.account_emails`. */
  'account-email': { id: string };
  /**
   * Deletes the e-mailed links to sign up or to change an address that expired a week ago, and the
   * unsubscribe links and sessions that expired, every hour: carries nothing (ADR-0012 §5,
   * clarifications).
   */
  'expired-sign-up-links': Record<string, never>;
  /** Deletes the in-app notifications older than 90 days: carries nothing (ADR-0014 §7). */
  'expired-notifications': Record<string, never>;
  /**
   * Deletes the consent records whose child's profile and account were both gone a year ago, the
   * invitations that expired a week ago and the names of former members nobody can show by name any
   * more, every night: carries nothing (ADR-0012 §5, clarifications).
   */
  'expired-consents': Record<string, never>;
  /**
   * Deletes the households closed 14 days ago, every night: carries nothing (ADR-0018 §2, ADR-0012
   * §6, clarifications).
   */
  'closed-households': Record<string, never>;
  /**
   * Warns of deleting the accounts and households nobody used for 24 months, and deletes those
   * warned of 30 days ago, every day: carries nothing (ADR-0012 §5, clarifications).
   */
  inactivity: Record<string, never>;
  /**
   * Makes an adult of the children who are 18, every hour, as midnight comes at another hour in
   * each time zone: carries nothing (ADR-0010 §7, clarification).
   */
  'coming-of-age': Record<string, never>;
  /**
   * Makes the accounts whose child asked for it 7 days ago their own, ends what the operator didn't
   * decide in time, and tells whom it concerns of a new report: every hour, and at a report, and it
   * carries nothing (ADR-0043 §1, §3).
   */
  'take-overs': Record<string, never>;
  /** Logs what the operator still has to check with a child, every day: carries nothing (ADR-0043 §3). */
  'take-over-checks': Record<string, never>;
  /**
   * Forgets when pushes and same-day e-mails took their place in the daily ceiling, two days on:
   * carries nothing (ADR-0014 §4–§5, clarifications).
   */
  'expired-pushes': Record<string, never>;
  /**
   * Deletes the account e-mails older than 3 days, every hour: carries nothing (ADR-0012 §5,
   * clarification).
   */
  'expired-account-emails': Record<string, never>;
  /**
   * Deletes the security records older than 90 days, and the browsers that last signed in a year ago,
   * every night: carries nothing (ADR-0012 §5).
   */
  'expired-security-records': Record<string, never>;
  /** Deletes requests to sign in from another device, 7 days on: carries nothing (ADR-0012 §5). */
  'expired-device-requests': Record<string, never>;
  /**
   * Ends a connection with an assistant whose code wasn't used in time, or forgets the last answer it
   * got: the ID of its row in `auth.access_keys` (ADR-0053 §4).
   */
  'connection-tidy': { id: string };
  /** Builds an account's export: the ID of its row in `auth.data_exports` (ADR-0012 §6). */
  'data-export': { id: string };
  /**
   * Deletes the exports kept for their 24 hours, and the rate-limit counters whose window ended, every
   * 5 minutes: carries nothing (ADR-0012 §5, clarification).
   */
  'expired-data-exports': Record<string, never>;
  /** Queues the pushes that are due, household by household: carries nothing (ADR-0014 §7). */
  'push-tick': Record<string, never>;
  /** A notification's push: its household's id, and its own (ADR-0014 §7). */
  'notification-push': { household: string; notification: string };
  /** The push of an account message: the ID of its row in `auth.account_pushes` (ADR-0014 §2). */
  'account-push': { id: string };
  /**
   * Queues the morning and same-day e-mails that are due, household by household: carries nothing
   * (ADR-0014 §5).
   */
  'email-tick': Record<string, never>;
  /**
   * A member's morning e-mail from a household: the household's id, and the member's
   * (ADR-0014 §5, clarification).
   */
  'morning-email': { household: string; member: string };
  /**
   * The e-mail of its own of a notification that may need the same day: its household's id, and
   * its own (ADR-0014 §5, clarification).
   */
  'same-day-email': { household: string; notification: string };
  /**
   * The e-mail that tells a member their household closed, a day later: the household's id, the
   * member's, and the moment it closed (ADR-0035).
   */
  'household-closed-email': { household: string; member: string; closedAt: string };
  /**
   * Queues the plan steps that are due, and writes the reminders that are, household by household:
   * carries nothing (ADR-0008 §10, ADR-0014 §7).
   */
  'plan-tick': Record<string, never>;
  /** Drafts a household's plan: its id, and the first day of the plan week (ADR-0006 §2). */
  'plan-draft': PlanJob;
  /** Publishes a household's draft: its id, and the first day of the plan week (ADR-0006 §2). */
  'plan-publish': PlanJob;
  /**
   * Closes what a household's plan week closes as missed, once it has begun: its id, and the first
   * day of the week (ADR-0002 §2).
   */
  'plan-close': PlanJob;
  /**
   * Settles a household's plan week into its members' balances once it is over: its id, and the
   * first day of the week (ADR-0002 §1, §7).
   */
  'plan-settle': PlanJob;
  /** Logs that the operator had figures made: the month they are over, `YYYY-MM` (ADR-0052 §5). */
  'figures-made': { month: string };
}

/** A step for one household's plan week: the household's id, and the week's first day. */
interface PlanJob {
  household: string;
  week: string;
}

export type QueueName = keyof Jobs;

/**
 * How long a queue whose finished jobs tell when something was sent to a member keeps them: a day,
 * well within the two days such times are kept (ADR-0012 §2, clarifications, SEC-10), as pg-boss
 * may take up to a day more to delete them.
 */
const sentJobsKept = 24 * 60 * 60;

/**
 * A failed build is tried again after at most 2, 4 and 8 minutes. A try that takes longer than
 * `expireInSeconds` counts as failed.
 */
const dataExport = {
  retryLimit: 3,
  retryDelay: 60,
  retryBackoff: true,
  expireInSeconds: 15 * 60,
};

/**
 * How long building a data export can take before nothing works on it any more: each try as long as
 * it may run, the longest waits between them, which pg-boss doubles from twice the delay on, and
 * the time of one more try, for the job to be picked up and a lost worker's to be noticed.
 */
export const dataExportBuildTime = Temporal.Duration.from({
  seconds:
    (dataExport.retryLimit + 2) * dataExport.expireInSeconds +
    dataExport.retryDelay * (2 ** (dataExport.retryLimit + 1) - 2),
});

const queues: Record<QueueName, Parameters<PgBoss['createQueue']>[1]> = {
  // A failed send is tried again after 1, 2, 4… minutes, at most ten times (ADR-0014 §7).
  'account-email': { retryLimit: 10, retryDelay: 60, retryBackoff: true },
  // A failed run waits for the next one.
  'expired-sign-up-links': { retryLimit: 0 },
  'expired-notifications': { retryLimit: 0 },
  'expired-consents': { retryLimit: 0 },
  'closed-households': { retryLimit: 0 },
  inactivity: { retryLimit: 0 },
  'coming-of-age': { retryLimit: 0 },
  'take-overs': { retryLimit: 0 },
  'take-over-checks': { retryLimit: 0 },
  'expired-pushes': { retryLimit: 0 },
  'expired-account-emails': { retryLimit: 0 },
  'expired-security-records': { retryLimit: 0 },
  'expired-device-requests': { retryLimit: 0 },
  // What the hourly deletion of ended keys would else leave until then is soon tried again.
  'connection-tidy': { retryLimit: 5, retryDelay: 10, retryBackoff: true },
  'data-export': dataExport,
  'expired-data-exports': { retryLimit: 0 },
  // One tick at a time; a failed one waits for the next.
  'push-tick': { policy: 'exclusive', retryLimit: 0 },
  // One job for a notification's push at a time, by its key (ADR-0014 §7); one that fails is
  // queued again by a later tick, while it is still due.
  'notification-push': { policy: 'exclusive', retryLimit: 0, deleteAfterSeconds: sentJobsKept },
  // The same for an account message's.
  'account-push': { policy: 'exclusive', retryLimit: 0, deleteAfterSeconds: sentJobsKept },
  // One tick at a time; a failed one waits for the next.
  'email-tick': { policy: 'exclusive', retryLimit: 0 },
  // One job for a member's morning e-mail at a time, by its key; one that fails is queued again by
  // a later tick, while it is still due.
  'morning-email': { policy: 'exclusive', retryLimit: 0, deleteAfterSeconds: sentJobsKept },
  // One job for a notification's same-day e-mail at a time, by its key; one that fails is queued
  // again by a later tick, while it is still due.
  'same-day-email': { policy: 'exclusive', retryLimit: 0, deleteAfterSeconds: sentJobsKept },
  // A failed send is tried again as an account e-mail's is (ADR-0014 §7).
  'household-closed-email': {
    retryLimit: 10,
    retryDelay: 60,
    retryBackoff: true,
    deleteAfterSeconds: sentJobsKept,
  },
  // One tick at a time; a failed one waits for the next.
  'plan-tick': { policy: 'exclusive', retryLimit: 0 },
  // One job for a household's week at a time, by its key (ADR-0008 §10); a failed one is queued
  // again by the next tick while it is still due.
  'plan-draft': { policy: 'exclusive', retryLimit: 0 },
  'plan-publish': { policy: 'exclusive', retryLimit: 0 },
  'plan-close': { policy: 'exclusive', retryLimit: 0 },
  'plan-settle': { policy: 'exclusive', retryLimit: 0 },
  // Tried again after 1, 2, 4… minutes, so that the log misses none.
  'figures-made': { retryLimit: 10, retryDelay: 60, retryBackoff: true },
};

/**
 * What a job of the queues with one is known by while it waits or runs, so it is never queued twice
 * (ADR-0008 §10, ADR-0014 §7): the household, the week and, by its queue, the step; the
 * notification, for its push or its same-day e-mail; an account message's push; or the member, for their morning e-mail.
 */
const keys: { [Q in QueueName]?: (data: Jobs[Q]) => string } = {
  'plan-draft': ({ household, week }) => `${household}/${week}`,
  'plan-publish': ({ household, week }) => `${household}/${week}`,
  'plan-close': ({ household, week }) => `${household}/${week}`,
  'plan-settle': ({ household, week }) => `${household}/${week}`,
  'notification-push': ({ notification }) => notification,
  'account-push': ({ id }) => id,
  'morning-email': ({ member }) => member,
  'same-day-email': ({ notification }) => notification,
};

/**
 * The queues that get a job on a schedule, in cron's terms and UTC: the deletion jobs (ADR-0012 §5,
 * §6, ADR-0014 §4, §7), the children who turn 18 (ADR-0010 §7), the plans' tick (ADR-0008 §10), the
 * pushes' (ADR-0014 §7) and the e-mails' (§5).
 */
const schedules: Partial<Record<QueueName, string>> = {
  // Every hour, off the full hour that other schedules crowd.
  'expired-sign-up-links': '23 * * * *',
  // Every night, when little else runs.
  'expired-notifications': '41 3 * * *',
  // Every night, off the other deletions.
  'expired-consents': '11 4 * * *',
  // Every night, off the other deletions.
  'closed-households': '29 4 * * *',
  // Every day just after noon in UTC, not at night: only then has the day that the warnings name begun
  // in every time zone, so nobody who still has until that day finds everything gone (ADR-0012 §5).
  inactivity: '7 12 * * *',
  // Every hour, just after it begins, so soon after midnight in most time zones.
  'coming-of-age': '3 * * * *',
  // Every hour, off the full hour and the other jobs: within an hour of the 7 days (ADR-0043 §1).
  'take-overs': '13 * * * *',
  // Every morning, when the operator may read it.
  'take-over-checks': '17 6 * * *',
  // Every night, off the other deletions.
  'expired-security-records': '47 4 * * *',
  // Every night, off the other deletions.
  'expired-device-requests': '51 4 * * *',
  // Every hour, off the full hour and the other deletions.
  'expired-pushes': '53 * * * *',
  // Every hour, off the full hour and the other deletions.
  'expired-account-emails': '37 * * * *',
  // Every 5 minutes, as an export and a rate-limit counter are kept 24 hours, not a day and an hour.
  'expired-data-exports': '*/5 * * * *',
  // Every minute, which is as late as a push may come.
  'push-tick': '* * * * *',
  // Every minute, which is as late as a morning or same-day e-mail may come.
  'email-tick': '* * * * *',
  // Every minute, which is as late as a draft or a publish may come (ADR-0008 §10).
  'plan-tick': '* * * * *',
};

/** pg-boss's statements over `db`'s pool, as its own connections. */
function overPool(db: Database): Db {
  return { executeSql: (text, values) => db.$client.query(text, values) };
}

/**
 * What pg-boss reports, as an error: a worker's comes as an object with the error's fields, a
 * message that names the queue, and more. Of those, only what says what went wrong is kept.
 */
function asError(reported: unknown): Error {
  if (reported instanceof Error) return reported;
  const { message, stack, code } = reported as Partial<NodeJS.ErrnoException>;
  return Object.assign(new Error(message), { stack, code });
}

/** A job that failed: its queue, and its own ID. */
export interface FailedJob {
  queue: string;
  id: string;
}

/** PostgreSQL's codes, such as `40P01`, and those of Node.js and nodemailer, such as `EENVELOPE`. */
const plainCode = /^(?:[0-9A-Z]{5}|E[A-Z0-9_]+)$/;

/** The first code of `error` or of what caused it, if any has one. */
function codeOf(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  for (let at = error; at instanceof Error && !seen.has(at); at = at.cause) {
    seen.add(at);
    if ('code' in at && typeof at.code === 'string' && plainCode.test(at.code)) return at.code;
  }
  return undefined;
}

/**
 * What a failed job keeps, for about a week, of an error of ours: only a code (SEC-10). pg-boss's
 * own messages stay as they are: of a job that ran out of time, of one still active as the worker
 * stops, and of one it couldn't mark as done.
 */
class JobFailed extends Error {
  constructor(readonly code: string | undefined) {
    super('The job failed.');
    this.name = 'JobFailed';
  }

  /** What pg-boss writes to the job. */
  toJSON() {
    return { name: this.name, code: this.code };
  }
}

type Handler = (jobs: { id: string }[], ...rest: unknown[]) => Promise<unknown>;

/**
 * Has every handler `boss` works a queue with report its error to `onError`, for the log, and fail
 * its jobs with only a code. What a handler returns isn't kept either.
 */
function keepOnlyCodes(boss: PgBoss, onError: (error: Error, job: FailedJob) => void) {
  const work = boss.work.bind(boss) as (queue: string, ...rest: unknown[]) => Promise<string>;
  boss.work = ((queue: string, ...rest: unknown[]) => {
    const handler = rest.pop() as Handler;
    return work(queue, ...rest, async (...given: Parameters<Handler>) => {
      try {
        await handler(...given);
      } catch (thrown) {
        const error = thrown instanceof Error ? thrown : new Error('Not an error was thrown.');
        for (const { id } of given[0]) onError(error, { queue, id });
        throw new JobFailed(codeOf(error));
      }
    });
  }) as PgBoss['work'];
  return boss;
}

/**
 * The job queue over `db`, for the web app to queue jobs and for the worker to work them and send
 * the scheduled ones; `start` it before use. It never changes the schema: the migration step does
 * (ADR-0008 §10, clarification). Every error a handler throws goes to `onError` with its job, and
 * so does one outside any job, as when the database is away, without: unheard, it would end the
 * process. A job that runs out of time isn't reported; only the job itself says so.
 */
export function jobQueue(
  db: Database,
  {
    worker = false,
    onError,
  }: { worker?: boolean; onError: (error: Error, job?: FailedJob) => void },
) {
  const boss = new PgBoss({
    db: overPool(db),
    migrate: false,
    supervise: worker,
    schedule: worker,
  }).on('error', (reported: unknown) => {
    onError(asError(reported));
  });
  return keepOnlyCodes(boss, onError);
}

/** The job queue, as `jobQueue` makes it. */
export type JobQueue = PgBoss;

/**
 * Queues a job inside `tx`, the transaction of the change that causes it (ADR-0008 §10), to run as
 * soon as it can, or not before `from`.
 */
export async function queueJob<Q extends QueueName>(
  queue: JobQueue,
  tx: Transaction,
  name: Q,
  data: Jobs[Q],
  from?: Temporal.Instant,
) {
  const key = keys[name]?.(data);
  // pg-boss's statements run in `tx`, so the job commits or rolls back with the change.
  await queue.send(name, data, {
    db: fromDrizzle(tx, sql),
    ...(key === undefined ? {} : { singletonKey: key }),
    ...(from === undefined ? {} : { startAfter: new Date(from.epochMilliseconds) }),
  });
}

/**
 * Creates or upgrades pg-boss's tables, creates its queues or brings their options up to date, and
 * sets their schedules: part of the migration step.
 */
export async function migrateJobs(db: Database) {
  const boss = new PgBoss({ db: overPool(db), migrate: true, supervise: false, schedule: false });
  await boss.start();
  try {
    for (const [name, options = {}] of Object.entries(queues)) {
      await boss.createQueue(name, options);
      // `createQueue` leaves a queue that exists as it was, so its options are set again on every
      // run: a release that changes them reaches an instance that has the queue already. They
      // reach the jobs queued from then on; a job queued or retrying keeps the ones it was queued
      // with. pg-boss can't change a queue's policy or partitioning once it is created: changing
      // either needs a step that moves the queue's jobs, so a changed one stops the migration.
      const { policy = 'standard', partition = false, ...settings } = options;
      const existing = await boss.getQueue(name);
      const fixed = [
        ['policy', policy, existing?.policy],
        ['partition', partition, existing?.partition ?? false],
      ] as const;
      for (const [option, declared, stored] of fixed) {
        if (stored !== declared) {
          throw new Error(
            `The queue ${name} has the ${option} ${String(stored)}, not ${String(declared)}, and pg-boss can't change it.`,
          );
        }
      }
      if (Object.keys(settings).length > 0) await boss.updateQueue(name, settings);
    }
    for (const [name, cron] of Object.entries(schedules)) await boss.schedule(name, cron);
  } finally {
    await boss.stop({ graceful: false });
  }
}
