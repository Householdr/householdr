import {
  prepareSameDayEmail,
  queueDueSameDayEmails,
  sameDayEmailFailed,
  sameDayEmailSent,
  type JobQueue,
  type Jobs,
  type Mail,
  type PreparedSameDayEmail,
} from '@householdr/application';
import { m } from './lib/paraglide/messages.js';
import { baseLocale } from './lib/paraglide/runtime.js';
import { mail } from './mail';
import { cut, cutNames, nameLength, type MorningEmailsContext } from './morning-emails';
import { localeOf, sentence } from './notification-text';
import { delivery } from './pushes';

/** Queues the same-day e-mails that may be due, every minute (ADR-0014 §5, clarification). */
export async function tickSameDayEmails(context: MorningEmailsContext & { queue: JobQueue }) {
  await queueDueSameDayEmails({ ...delivery(context), queue: context.queue });
}

/** The day and time of `at` in `timeZone`, in `locale`, such as “Tuesday, 13 October at 18:00”. */
const dayAndTime = (at: Temporal.Instant, timeZone: string, locale: string) =>
  new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  }).format(at.epochMilliseconds);

/**
 * What a same-day e-mail says (ADR-0014 §5–§6, clarifications): the household, the notification in
 * the sentence of its list, each fixed task it is for with its window, in the household's time
 * zone, and a link to the plan, where a swap is answered; then what every e-mail that isn't
 * mandatory ends with, as the morning e-mail does. Names are cut and escaped as there.
 */
export function sameDayEmail(
  email: PreparedSameDayEmail,
  householdId: string,
  origin: string,
): Mail {
  const unsubscribe = `${origin}/unsubscribe/${email.unsubscribe}`;
  const locale = localeOf(email.culture);
  const say = { locale: baseLocale };
  const household = cut(email.household, nameLength);
  const written = mail(
    email.to,
    email.about.kind === 'swap.proposed'
      ? m['email.same-day.subject-swap']({ household }, say)
      : m['email.same-day.subject-task']({ household }, say),
    [
      m['email.morning.intro']({ household }, say),
      {
        list: [
          sentence(cutNames(email.about), email.culture),
          ...email.tasks.map(({ name, start, end }) =>
            m['email.same-day.task'](
              {
                task: cut(name, nameLength),
                from: dayAndTime(start, email.timeZone, locale),
                to: dayAndTime(end, email.timeZone, locale),
              },
              say,
            ),
          ),
        ],
      },
      {
        text: m['email.same-day.plan']({}, say),
        link: `${origin}/households/${householdId}/plan`,
      },
      m['email.morning.why']({}, say),
      { text: m['email.morning.settings']({}, say), link: `${origin}/notification-settings` },
      { text: m['email.morning.unsubscribe']({}, say), link: unsubscribe },
    ],
    baseLocale,
  );
  // Not mandatory, so one click turns e-mails off, in the e-mail and its header (ADR-0014 §6).
  return { ...written, unsubscribe };
}

/**
 * Sends a notification's same-day e-mail, if it needs one (ADR-0014 §5, clarification), and counts
 * it. One that fails gives its notification back for a later try (§7), and fails the job, which
 * logs it.
 */
export async function deliverSameDayEmail(
  context: MorningEmailsContext,
  job: Jobs['same-day-email'],
) {
  const prepared = await prepareSameDayEmail(delivery(context), job);
  if (!prepared) return;
  try {
    await context.mailer.send(sameDayEmail(prepared, job.household, context.origin));
  } catch (error) {
    await sameDayEmailFailed(delivery(context), job);
    throw error;
  }
  await sameDayEmailSent(delivery(context), { ...job, account: prepared.account });
}
