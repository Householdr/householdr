// Background jobs that build a system context and call one use case each (ADR-0008 §10, CODE-10).
import {
  flagSource,
  smtpMailer,
  stdoutLogger,
  systemClock,
  webPush,
  type VapidSettings,
  reportContactOf,
} from '@householdr/adapters';
import {
  buildDataExport,
  connect,
  deleteClosedHouseholds,
  deleteExpiredConsents,
  deleteExpiredExports,
  deleteExpiredGuardianInvitations,
  deleteExpiredGuardianRequests,
  deleteExpiredInvitations,
  deleteExpiredNotifications,
  deleteExpiredUnsubscribeLinks,
  deleteFormerNames,
  deleteInactiveHouseholds,
  flagsFor,
  forgetListedReminders,
  jobQueue,
  logQueueErrors,
  makeGrownChildrenAdults,
  writeDueOverviews,
  type Flags,
  type Jobs,
} from '@householdr/application';
import {
  createAuth,
  deleteExpiredLinks,
  deleteExpiredSecurityRecords,
  deleteExpiredAccessKeys,
  tidyConnection,
  deleteExpiredSessions,
  deleteForgottenCounts,
  deleteInactiveAccounts,
  deleteOldDeviceRequests,
  deleteOldSuspensions,
  deleteOldTakeOverChecks,
  finishTakeOvers,
  forgetOldBrowsers,
  deleteOldAccountEmails,
  instanceOrigin,
  logOpenChecks,
  sessionSecret,
  tellOfChecks,
} from '@householdr/auth';
import { deliverAccountEmail, type DeliveryContext } from './account-emails';
import { serveHealth } from './health';
import { deliverClosedEmail } from './household-closed-emails';
import { deliverMorningEmail, tickEmails, type MorningEmailsContext } from './morning-emails';
import {
  closeScheduledOccurrences,
  draftScheduledPlan,
  publishScheduledPlan,
  settleScheduledWeek,
  tickPlans,
  type PlansContext,
} from './plans';
import {
  deliverAccountPush,
  deliverPush,
  forgetSentPushes,
  tickPushes,
  tickReminders,
  type PushesContext,
} from './pushes';
import { mailOperator } from './take-over-report';
import { templateNames } from './template-names';
import { deliverSameDayEmail, tickSameDayEmails } from './same-day-emails';

/**
 * What the worker's jobs need: sending account e-mails, pushes and notifications' e-mails, the time
 * for the deletion jobs and the plans, and the flags that hold features back (CODE-20).
 */
export interface WorkerContext
  extends DeliveryContext, PlansContext, PushesContext, MorningEmailsContext {}

type Environment = Record<string, string | undefined>;

/**
 * The instance's VAPID keys and contact (ADR-0014 §7, clarification; .env.example): all three, or
 * none, and then the instance offers no push.
 */
function vapidOf(env: Environment): VapidSettings | null {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey } = env;
  const subject = env.VAPID_SUBJECT;
  if (!publicKey && !privateKey && !subject) return null;
  if (!publicKey || !privateKey || !subject) {
    throw new Error(
      'Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT, or none (.env.example).',
    );
  }
  return { publicKey, privateKey, subject };
}

/** Starts working the queues, with the instance's settings (ADR-0008 §13, .env.example). */
export async function startWorker(env: Environment = process.env) {
  const setting = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`Set ${name} (.env.example).`);
    return value;
  };
  const settings = {
    database: setting('DATABASE_URL'),
    healthPort: Number(setting('WORKER_HEALTH_PORT')),
    origin: instanceOrigin(setting('ORIGIN')),
    secret: sessionSecret(setting('SESSION_SECRET')),
    smtp: {
      host: setting('SMTP_HOST'),
      port: Number(setting('SMTP_PORT')),
      auth: env.SMTP_USER ? { user: env.SMTP_USER, password: setting('SMTP_PASSWORD') } : undefined,
      from: setting('MAIL_FROM'),
      requireTls: env.SMTP_REQUIRE_TLS !== 'false',
    },
  };
  const vapid = vapidOf(env);
  const logger = stdoutLogger();
  const reportContact = reportContactOf(env, logger);
  const { db, close } = await connect(settings.database, (error) => {
    logger.error('database.connection-lost', {}, error);
  });
  const flags = flagSource(env);
  const queue = await workQueues({
    auth: createAuth({ db, baseUrl: settings.origin, secret: settings.secret }),
    db,
    mailer: smtpMailer(settings.smtp),
    push: vapid && webPush(vapid, systemClock),
    origin: settings.origin,
    reportContact,
    clock: systemClock,
    flags,
  });
  const health = await serveHealth(settings.healthPort);
  logger.info('worker.started');
  // Unhealthy first, so nothing counts on a worker that is stopping (ADR-0008 §13).
  return async () => {
    await health.close();
    await queue.stop();
    flags.close?.();
    await close();
  };
}

/**
 * For the queues of what should come on time: while jobs wait, the next one starts as soon as one is
 * done, still one at a time, rather than at the next look two seconds later. An empty queue is
 * looked at every two seconds, as the others are.
 */
const promptly = { burstWhenBatchFull: true };

/** Logs how many of `what` a job deleted, if any: a count, never whose (SEC-3). */
const logDeleted = async (what: string, deleting: Promise<number>) => {
  const count = await deleting;
  if (count > 0) stdoutLogger().info(`${what}.deleted`, { count });
};

/** `context` for a job about one household, with the flags as they are for it (ADR-0015 §3). */
const forHousehold = <Context extends { flags: Flags }>(
  context: Context,
  { household }: { household: string },
): Context => ({ ...context, flags: flagsFor(context.flags, household) });

/** Runs each of a job's `parts` in turn, whatever fails in the ones before, and then the job fails. */
async function runEach(...parts: (() => Promise<unknown>)[]): Promise<void> {
  const [part, ...others] = parts;
  if (!part) return;
  try {
    await part();
  } finally {
    await runEach(...others);
  }
}

/**
 * Works every queue's jobs with `context`, and sends the scheduled ones, until the returned queue is
 * stopped.
 */
export async function workQueues(context: WorkerContext) {
  const queue = await jobQueue(context.db, {
    worker: true,
    onError: logQueueErrors({ logger: stdoutLogger(), clock: context.clock }),
  }).start();
  // With each job's tries, so the last one can give up (ADR-0012 §5, clarification).
  await queue.work<Jobs['account-email'], unknown, { includeMetadata: true }>(
    'account-email',
    { ...promptly, includeMetadata: true },
    async (jobs) => {
      for (const job of jobs) {
        const last = job.retryCount >= job.retryLimit;
        await deliverAccountEmail({ ...context, queue }, job.data.id, { last });
      }
    },
  );
  // Like the other deletions, behind no flag (ADR-0012 §5, clarifications).
  await queue.work<Jobs['expired-sign-up-links']>('expired-sign-up-links', async () => {
    await runEach(
      () => deleteExpiredLinks(context),
      () => logDeleted('expired-unsubscribe-links', deleteExpiredUnsubscribeLinks(context)),
      () => logDeleted('expired-sessions', deleteExpiredSessions(context)),
      () => logDeleted('expired-access-keys', deleteExpiredAccessKeys(context)),
      () => logDeleted('expired-guardian-requests', deleteExpiredGuardianRequests(context)),
      () => logDeleted('expired-guardian-links', deleteExpiredGuardianInvitations(context)),
    );
  });
  // Like the other deletions, behind no flag (ADR-0012 §5, clarification).
  await queue.work<Jobs['expired-account-emails']>('expired-account-emails', () =>
    deleteOldAccountEmails(context),
  );
  // Like the other deletions, behind no flag (ADR-0012 §5).
  await queue.work<Jobs['expired-security-records']>('expired-security-records', async () => {
    await runEach(
      () => deleteExpiredSecurityRecords(context),
      () => forgetOldBrowsers(context),
      () => deleteOldSuspensions(context),
      () => deleteOldTakeOverChecks(context),
    );
  });
  // Like the other deletions, behind no flag (ADR-0012 §5).
  await queue.work<Jobs['expired-device-requests']>('expired-device-requests', () =>
    deleteOldDeviceRequests(context),
  );
  // Like the other deletions, behind no flag (ADR-0053 §4).
  await queue.work<Jobs['connection-tidy']>('connection-tidy', promptly, async (jobs) => {
    for (const job of jobs) await tidyConnection(context, job.data.id);
  });
  // With each job's tries, so the last one can give up.
  await queue.work<Jobs['data-export'], unknown, { includeMetadata: true }>(
    'data-export',
    { includeMetadata: true },
    async (jobs) => {
      for (const job of jobs) {
        const last = job.retryCount >= job.retryLimit;
        await buildDataExport(
          { ...context, queue, templateName: templateNames(context.flags) },
          job.data.id,
          { last },
        );
      }
    },
  );
  // Like the other deletions, behind no flag (ADR-0012 §5).
  await queue.work<Jobs['expired-data-exports']>('expired-data-exports', async () => {
    await runEach(
      () => deleteExpiredExports(context),
      () => logDeleted('forgotten-counts', deleteForgottenCounts(context)),
    );
  });
  // Unlike the features it serves, behind no flag: what was kept is deleted in time whatever is
  // switched off since (ADR-0012 §5).
  await queue.work<Jobs['expired-notifications']>('expired-notifications', async () => {
    const work = { ...context, logger: stdoutLogger() };
    // Each part runs whatever fails in the other, here and in the ticks below, and the job fails.
    try {
      await deleteExpiredNotifications(work);
    } finally {
      await forgetListedReminders(work);
    }
  });
  // Like the other deletions, behind no flag (ADR-0012 §5).
  await queue.work<Jobs['expired-consents']>('expired-consents', async () => {
    const work = { ...context, logger: stdoutLogger() };
    await runEach(
      () => deleteExpiredConsents(work),
      () => logDeleted('expired-invitations', deleteExpiredInvitations(work)),
      () => logDeleted('former-names', deleteFormerNames(work)),
    );
  });
  // Like the other deletions, behind no flag (ADR-0012 §6, ADR-0018 §2, clarifications).
  await queue.work<Jobs['closed-households']>('closed-households', () =>
    deleteClosedHouseholds({ ...context, logger: stdoutLogger() }),
  );
  // Like the other deletions, behind no flag: 24 months go by before it does anything (ADR-0012 §5).
  await queue.work<Jobs['inactivity']>('inactivity', async () => {
    const work = { ...context, queue, logger: stdoutLogger() };
    // First the households, so that one due is deleted before an account in it is.
    await runEach(
      () => deleteInactiveHouseholds(work),
      () => deleteInactiveAccounts(work),
    );
  });
  await queue.work<Jobs['coming-of-age']>('coming-of-age', () =>
    makeGrownChildrenAdults({ ...context, logger: stdoutLogger() }),
  );
  // Behind no flag: what a child was told would happen does.
  await queue.work<Jobs['take-overs']>('take-overs', () =>
    runEach(
      () => finishTakeOvers({ ...context, queue, logger: stdoutLogger() }),
      () =>
        tellOfChecks({
          ...{ ...context, queue, logger: stdoutLogger() },
          tellOperator: (account) => mailOperator(context, account),
        }),
    ),
  );
  await queue.work<Jobs['take-over-checks']>('take-over-checks', () =>
    logOpenChecks({ db: context.db, logger: stdoutLogger() }),
  );
  // Behind no flag: only the operator's command queues it (ADR-0052 §5).
  await queue.work<Jobs['figures-made']>('figures-made', (jobs) => {
    for (const { data } of jobs) stdoutLogger().info('figures.made', { month: data.month });
    return Promise.resolve();
  });
  // Like the other deletions, behind no flag (ADR-0012 §5).
  await queue.work<Jobs['expired-pushes']>('expired-pushes', () => forgetSentPushes(context));
  await queue.work<Jobs['push-tick']>('push-tick', () =>
    tickPushes({ ...context, queue, logger: stdoutLogger() }),
  );
  await queue.work<Jobs['notification-push']>('notification-push', promptly, async (jobs) => {
    for (const job of jobs) await deliverPush(forHousehold(context, job.data), job.data);
  });
  await queue.work<Jobs['account-push']>('account-push', promptly, async (jobs) => {
    for (const job of jobs) await deliverAccountPush(context, job.data);
  });
  await queue.work<Jobs['email-tick']>('email-tick', async () => {
    const work = { ...context, queue, logger: stdoutLogger() };
    try {
      await tickEmails(work);
    } finally {
      await tickSameDayEmails(work);
    }
  });
  await queue.work<Jobs['morning-email']>('morning-email', promptly, async (jobs) => {
    for (const job of jobs) await deliverMorningEmail(forHousehold(context, job.data), job.data);
  });
  await queue.work<Jobs['same-day-email']>('same-day-email', promptly, async (jobs) => {
    for (const job of jobs) await deliverSameDayEmail(forHousehold(context, job.data), job.data);
  });
  await queue.work<Jobs['household-closed-email']>('household-closed-email', async (jobs) => {
    for (const job of jobs) await deliverClosedEmail(forHousehold(context, job.data), job.data);
  });
  await queue.work<Jobs['plan-tick']>('plan-tick', async () => {
    const work = { ...context, queue, logger: stdoutLogger() };
    try {
      await tickPlans(work);
    } finally {
      // Whatever came of the plans: a reminder missed can't always come later (ADR-0014 §4).
      await runEach(
        () => tickReminders(work),
        () => writeDueOverviews(work),
      );
    }
  });
  await queue.work<Jobs['plan-draft']>('plan-draft', promptly, async (jobs) => {
    for (const job of jobs) await draftScheduledPlan(context, job.data);
  });
  await queue.work<Jobs['plan-publish']>('plan-publish', promptly, async (jobs) => {
    for (const job of jobs) await publishScheduledPlan(context, job.data);
  });
  await queue.work<Jobs['plan-close']>('plan-close', promptly, async (jobs) => {
    for (const job of jobs) await closeScheduledOccurrences(context, job.data);
  });
  await queue.work<Jobs['plan-settle']>('plan-settle', promptly, async (jobs) => {
    for (const job of jobs) await settleScheduledWeek(context, job.data);
  });
  return queue;
}

if (import.meta.main) {
  const stop = await startWorker();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void stop());
}
