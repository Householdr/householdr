import {
  cultureFor,
  dateText,
  morningEmailFailed,
  prepareMorningEmail,
  queueDueEmails,
  type JobQueue,
  type Jobs,
  type Logger,
  type Mail,
  type Mailer,
  type PreparedEmail,
} from '@householdr/application';
import { m } from './lib/paraglide/messages.js';
import { mail } from './mail';
import {
  cut,
  cutNames,
  nameLength,
  sayIn,
  sentence,
  taskWindow,
  weekSummaries,
} from './notification-text';
import { delivery, type PushesContext } from './pushes';

/**
 * What the morning e-mails' jobs need: what pushes need, since push decides the fallback
 * (ADR-0014 §5), the mailer, and the app's public URL for the links.
 */
export interface MorningEmailsContext extends PushesContext {
  mailer: Mailer;
  origin: string;
}

/** Queues the morning e-mails that are due, every minute (ADR-0014 §5, clarification). */
export async function tickEmails(
  context: MorningEmailsContext & { queue: JobQueue; logger: Logger },
) {
  const { queue, logger } = context;
  await queueDueEmails({ ...delivery(context), queue, logger });
}

/**
 * What a morning e-mail says (ADR-0014 §5–§6, clarifications): the household and the day, the
 * day's reminders, each task with its window, the reader's own first, the summary of
 * their week if they chose it, with a link to the plan, then each notification in the
 * sentence of its list, in the order they came, and a link to that list; then why it came, with a
 * link to choose otherwise, and one to turn its e-mails off at once (§6, clarification). The names of
 * the household, its tasks and its members are plain, escaped text, cut to a fixed length, never a
 * link (ADR-0017 §5, clarification).
 */
export function morningEmail(email: PreparedEmail, householdId: string, origin: string): Mail {
  const unsubscribe = `${origin}/unsubscribe/${email.unsubscribe}`;
  const say = sayIn(email.culture);
  const household = cut(email.household, nameLength);
  const day = dateText(
    new Intl.DateTimeFormat(email.culture, { dateStyle: 'full', timeZone: 'UTC' }),
    Date.UTC(email.day.year, email.day.month - 1, email.day.day),
  );
  const own = email.reminders.filter(({ member }) => member === undefined);
  const others = email.reminders.filter(({ member }) => member !== undefined);
  const written = mail(
    email.to,
    m['email.morning.subject']({ household, day }, say),
    [
      ...(own.length > 0
        ? [
            m['email.morning.reminders']({ household }, say),
            { list: own.map((task) => taskWindow(task, email)) },
          ]
        : []),
      ...(others.length > 0
        ? [
            m['email.morning.reminders-of-others']({ household }, say),
            { list: others.map((task) => taskWindow(task, email)) },
          ]
        : []),
      ...weekSummaries(email.summaries, household, email),
      ...(email.summaries.length > 0
        ? [
            {
              text: m['email.same-day.plan']({}, say),
              link: `${origin}/households/${householdId}/plan`,
            },
          ]
        : []),
      ...(email.notifications.length > 0
        ? [
            m['email.morning.intro']({ household }, say),
            {
              list: email.notifications.map((notification) =>
                sentence(cutNames(notification, email.culture), email.culture),
              ),
            },
          ]
        : []),
      {
        text: m['email.morning.list']({}, say),
        link: `${origin}/households/${householdId}/notifications`,
      },
    ],
    say.locale,
    [
      m['email.morning.why']({}, say),
      { text: m['email.morning.settings']({}, say), link: `${origin}/notification-settings` },
      { text: m['email.morning.unsubscribe']({}, say), link: unsubscribe },
    ],
  );
  // Not mandatory, so one click turns e-mails off, in the e-mail and its header (ADR-0014 §6).
  return { ...written, unsubscribe };
}

/**
 * Sends a member's morning e-mail from a household, if one is due with something in it (ADR-0014
 * §5, clarification). One that fails gives what it took back for a later try (§7), and fails
 * the job, which logs it.
 */
export async function deliverMorningEmail(
  context: MorningEmailsContext,
  job: Jobs['morning-email'],
) {
  const prepared = await prepareMorningEmail(delivery(context), job);
  if (!prepared) return;
  const culture = cultureFor(prepared.culture, context.flags);
  try {
    await context.mailer.send(
      morningEmail({ ...prepared, culture }, job.household, context.origin),
    );
  } catch (error) {
    const { taken, listed, overview, summaries } = prepared;
    await morningEmailFailed(delivery(context), {
      ...job,
      ...{ taken, listed, overview, summaries },
    });
    throw error;
  }
}
