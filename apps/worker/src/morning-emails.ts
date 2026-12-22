import {
  morningEmailFailed,
  prepareMorningEmail,
  queueDueEmails,
  type JobQueue,
  type Jobs,
  type Mail,
  type Mailer,
  type NotificationAbout,
  type PreparedEmail,
} from '@householdr/application';
import { m } from './lib/paraglide/messages.js';
import { baseLocale } from './lib/paraglide/runtime.js';
import { mail } from './mail';
import { localeOf, sentence } from './notification-text';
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
export async function tickEmails(context: MorningEmailsContext & { queue: JobQueue }) {
  await queueDueEmails({ ...delivery(context), queue: context.queue });
}

/**
 * How much of a name members wrote an e-mail shows: the household's, a task's or a member's
 * (ADR-0017 §5, clarification; ADR-0014 §5, clarification).
 */
export const nameLength = 50;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** `text`, cut to `length` characters with an ellipsis if it is longer, never within one. */
export function cut(text: string, length: number) {
  const characters = Array.from(graphemes.segment(text), ({ segment }) => segment);
  return characters.length <= length ? text : `${characters.slice(0, length - 1).join('')}…`;
}

/**
 * `about`, with the names of members and tasks in it cut as an e-mail shows them. Each kind is
 * named, so a new one doesn't compile until it says what of it to cut.
 */
export function cutNames(about: NotificationAbout): NotificationAbout {
  switch (about.kind) {
    case 'plan.drafted':
    case 'plan.published':
    case 'plan.changed':
    case 'head.named':
      return about;
    case 'swap.closed':
      return { ...about, give: cut(about.give, nameLength) };
    case 'swap.proposed':
    case 'swap.accepted':
    case 'swap.declined': {
      const { member, give, take } = about;
      return {
        ...about,
        member: member === null ? null : cut(member, nameLength),
        give: cut(give, nameLength),
        take: take === null ? null : cut(take, nameLength),
      };
    }
    case 'reminder.due':
      return {
        ...about,
        tasks: about.tasks.map((task) => ({ ...task, name: cut(task.name, nameLength) })),
      };
    case 'membership.ended':
      return { ...about, member: about.member === null ? null : cut(about.member, nameLength) };
  }
}

/**
 * What a morning e-mail says (ADR-0014 §5–§6, clarifications): the household and the day, each
 * notification in the sentence of its list, in the order they came, and a link to that list; then
 * why it came, with a link to choose otherwise, and one to turn its e-mails off at once (§6,
 * clarification). The names of the household, its tasks and its members are plain, escaped text,
 * cut to a fixed length, never a link (ADR-0017 §5, clarification).
 */
export function morningEmail(email: PreparedEmail, householdId: string, origin: string): Mail {
  const unsubscribe = `${origin}/unsubscribe/${email.unsubscribe}`;
  const locale = localeOf(email.culture);
  const say = { locale: baseLocale };
  const household = cut(email.household, nameLength);
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' }).format(
    Date.UTC(email.day.year, email.day.month - 1, email.day.day),
  );
  const written = mail(
    email.to,
    m['email.morning.subject']({ household, day }, say),
    [
      m['email.morning.intro']({ household }, say),
      {
        list: email.notifications.map((notification) =>
          sentence(cutNames(notification), email.culture),
        ),
      },
      {
        text: m['email.morning.list']({}, say),
        link: `${origin}/households/${householdId}/notifications`,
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
 * Sends a member's morning e-mail from a household, if one is due with something in it (ADR-0014
 * §5, clarification). One that fails gives its notifications back for a later try (§7), and fails
 * the job, which logs it.
 */
export async function deliverMorningEmail(
  context: MorningEmailsContext,
  job: Jobs['morning-email'],
) {
  const prepared = await prepareMorningEmail(delivery(context), job);
  if (!prepared) return;
  try {
    await context.mailer.send(morningEmail(prepared, job.household, context.origin));
  } catch (error) {
    await morningEmailFailed(delivery(context), { ...job, taken: prepared.taken });
    throw error;
  }
}
