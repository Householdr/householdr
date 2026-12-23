// Background jobs that build a system context and call one use case each (ADR-0008 §10, CODE-10).
import {
  flagSource,
  smtpMailer,
  stdoutLogger,
  systemClock,
  webPush,
  type VapidSettings,
} from '@householdr/adapters';
import {
  buildDataExport,
  connect,
  deleteClosedHouseholds,
  deleteExpiredConsents,
  deleteExpiredExports,
  deleteExpiredNotifications,
  forgetListedReminders,
  jobQueue,
  logQueueErrors,
  type Jobs,
  type Logger,
} from '@householdr/application';
import {
  createAuth,
  deleteExpiredLinks,
  deleteExpiredSecurityRecords,
  deleteOldDeviceRequests,
  forgetOldBrowsers,
  deleteOldAccountEmails,
  sessionSecret,
} from '@householdr/auth';
import { deliverAccountEmail, type DeliveryContext } from './account-emails';
import { serveHealth } from './health';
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
  deliverPush,
  forgetSentPushes,
  tickPushes,
  tickReminders,
  type PushesContext,
} from './pushes';
import { templateName } from './template-names';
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

/** One address of a `mailto:` URI: something, an @, and something, without spaces. */
const mailAddress = /^[^\s@]+@[^\s@]+$/;

/**
 * Whether `contact` is something a link in an e-mail can open: a `mailto:` URI with an address, or
 * an `https:` URL with a host. A bare address or a `tel:` URI, which security.txt allows, isn't.
 */
function linkable(contact: string) {
  try {
    const url = new URL(contact);
    if (url.protocol === 'https:') return url.hostname !== '';
    if (url.protocol !== 'mailto:') return false;
    // Throws on a % that encodes nothing, which a URL may hold.
    const addresses = decodeURIComponent(url.pathname).split(',');
    return addresses.every((address) => mailAddress.test(address.trim()));
  } catch {
    return false;
  }
}

/**
 * Where the instance takes reports of a taken account (ADR-0018 §8, clarification), for the
 * e-mails to link (.env.example): its abuse contact, which must be a link, so a wrong one stops the
 * worker as it starts; else its security contact, when that is one; else none, and the e-mails say
 * to contact whoever runs the instance. The security contact is security.txt's and may be something
 * else, which is no reason to stop: that is logged once.
 */
export function reportContactOf(env: Environment, logger: Pick<Logger, 'warn'>): string | null {
  const abuse = env.ABUSE_CONTACT;
  if (abuse) {
    if (linkable(abuse)) return abuse;
    throw new Error(
      'Set ABUSE_CONTACT to a mailto: URI with an address, or an https: URL (.env.example).',
    );
  }
  const security = env.SECURITY_CONTACT;
  if (!security) return null;
  if (linkable(security)) return security;
  logger.warn('worker.security-contact-not-a-link');
  return null;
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
    origin: setting('ORIGIN'),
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
  const queue = await workQueues({
    auth: createAuth({ db, baseUrl: settings.origin, secret: settings.secret }),
    db,
    mailer: smtpMailer(settings.smtp),
    push: vapid && webPush(vapid, systemClock),
    origin: settings.origin,
    reportContact,
    clock: systemClock,
    flags: flagSource(env),
  });
  const health = await serveHealth(settings.healthPort);
  logger.info('worker.started');
  // Unhealthy first, so nothing counts on a worker that is stopping (ADR-0008 §13).
  return async () => {
    await health.close();
    await queue.stop();
    await close();
  };
}

/**
 * For the queues of what should come on time: while jobs wait, the next one starts as soon as one is
 * done, still one at a time, rather than at the next look two seconds later. An empty queue is
 * looked at every two seconds, as the others are.
 */
const promptly = { burstWhenBatchFull: true };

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
        await deliverAccountEmail(context, job.data.id, { last });
      }
    },
  );
  await queue.work<Jobs['expired-sign-up-links']>('expired-sign-up-links', () =>
    deleteExpiredLinks(context),
  );
  // Like the other deletions, behind no flag (ADR-0012 §5, clarification).
  await queue.work<Jobs['expired-account-emails']>('expired-account-emails', () =>
    deleteOldAccountEmails(context),
  );
  // Like the other deletions, behind no flag (ADR-0012 §5).
  await queue.work<Jobs['expired-security-records']>('expired-security-records', async () => {
    await deleteExpiredSecurityRecords(context);
    await forgetOldBrowsers(context);
  });
  // Like the other deletions, behind no flag (ADR-0012 §5).
  await queue.work<Jobs['expired-device-requests']>('expired-device-requests', () =>
    deleteOldDeviceRequests(context),
  );
  // With each job's tries, so the last one can give up.
  await queue.work<Jobs['data-export'], unknown, { includeMetadata: true }>(
    'data-export',
    { includeMetadata: true },
    async (jobs) => {
      for (const job of jobs) {
        const last = job.retryCount >= job.retryLimit;
        await buildDataExport({ ...context, queue, templateName }, job.data.id, { last });
      }
    },
  );
  // Like the other deletions, behind no flag (ADR-0012 §5).
  await queue.work<Jobs['expired-data-exports']>('expired-data-exports', () =>
    deleteExpiredExports(context),
  );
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
  await queue.work<Jobs['expired-consents']>('expired-consents', () =>
    deleteExpiredConsents({ ...context, logger: stdoutLogger() }),
  );
  // Like the other deletions, behind no flag (ADR-0012 §6, ADR-0018 §2, clarifications).
  await queue.work<Jobs['closed-households']>('closed-households', () =>
    deleteClosedHouseholds({ ...context, logger: stdoutLogger() }),
  );
  // Like the other deletions, behind no flag (ADR-0012 §5).
  await queue.work<Jobs['expired-pushes']>('expired-pushes', () => forgetSentPushes(context));
  await queue.work<Jobs['push-tick']>('push-tick', () =>
    tickPushes({ ...context, queue, logger: stdoutLogger() }),
  );
  await queue.work<Jobs['notification-push']>('notification-push', promptly, async (jobs) => {
    for (const job of jobs) await deliverPush(context, job.data);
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
    for (const job of jobs) await deliverMorningEmail(context, job.data);
  });
  await queue.work<Jobs['same-day-email']>('same-day-email', promptly, async (jobs) => {
    for (const job of jobs) await deliverSameDayEmail(context, job.data);
  });
  await queue.work<Jobs['plan-tick']>('plan-tick', async () => {
    const work = { ...context, queue, logger: stdoutLogger() };
    try {
      await tickPlans(work);
    } finally {
      // Whatever came of the plans: a reminder missed can't always come later (ADR-0014 §4).
      await tickReminders(work);
    }
  });
  await queue.work<Jobs['plan-draft']>('plan-draft', promptly, async (jobs) => {
    for (const job of jobs) await draftScheduledPlan(context, job.data);
  });
  await queue.work<Jobs['plan-publish']>('plan-publish', promptly, async (jobs) => {
    for (const job of jobs) await publishScheduledPlan(context, job.data);
  });
  await queue.work<Jobs['plan-close']>('plan-close', async (jobs) => {
    for (const job of jobs) await closeScheduledOccurrences(context, job.data);
  });
  await queue.work<Jobs['plan-settle']>('plan-settle', async (jobs) => {
    for (const job of jobs) await settleScheduledWeek(context, job.data);
  });
  return queue;
}

if (import.meta.main) {
  const stop = await startWorker();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void stop());
}
