import {
  cultureFor,
  prepareSameDayEmail,
  queueDueSameDayEmails,
  sameDayEmailFailed,
  type JobQueue,
  type Jobs,
  type Logger,
  type Mail,
  type PreparedSameDayEmail,
} from '@householdr/application';
import { m } from './lib/paraglide/messages.js';
import { mail } from './mail';
import type { MorningEmailsContext } from './morning-emails';
import {
  cut,
  cutNames,
  nameLength,
  sayIn,
  sentence,
  taskWindow,
  weekSummaries,
} from './notification-text';
import { delivery } from './pushes';

/** Queues the same-day e-mails that may be due, every minute (ADR-0014 §5, clarification). */
export async function tickSameDayEmails(
  context: MorningEmailsContext & { queue: JobQueue; logger: Logger },
) {
  const { queue, logger } = context;
  await queueDueSameDayEmails({ ...delivery(context), queue, logger });
}

/**
 * What a same-day e-mail says (ADR-0014 §5–§6, clarifications): the household, the notification in
 * the sentence of its list, each fixed task it is for with its window, in the household's time zone,
 * the summary of the week if they chose it, and a link to the plan, where a swap is answered; then
 * what every e-mail that isn't mandatory ends with, as the morning e-mail does. Names are cut and
 * escaped as there.
 */
export function sameDayEmail(
  email: PreparedSameDayEmail,
  householdId: string,
  origin: string,
): Mail {
  const unsubscribe = `${origin}/unsubscribe/${email.unsubscribe}`;
  const say = sayIn(email.culture);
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
          sentence(cutNames(email.about, email.culture), email.culture),
          ...email.tasks.map((task) => taskWindow(task, email)),
        ],
      },
      ...weekSummaries(email.summaries, household, email),
      {
        text: m['email.same-day.plan']({}, say),
        link: `${origin}/households/${householdId}/plan`,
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
 * Sends a notification's same-day e-mail, if it needs one (ADR-0014 §5, clarification). One
 * that fails gives its notification back for a later try (§7), and fails the job, which
 * logs it.
 */
export async function deliverSameDayEmail(
  context: MorningEmailsContext,
  job: Jobs['same-day-email'],
) {
  const prepared = await prepareSameDayEmail(delivery(context), job);
  if (!prepared) return;
  const culture = cultureFor(prepared.culture, context.flags);
  try {
    await context.mailer.send(
      sameDayEmail({ ...prepared, culture }, job.household, context.origin),
    );
  } catch (error) {
    await sameDayEmailFailed(delivery(context), {
      ...job,
      account: prepared.account,
      place: prepared.place,
      summaries: prepared.summaries,
    });
    throw error;
  }
}
