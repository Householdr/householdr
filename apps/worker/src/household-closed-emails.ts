import {
  householdClosedEmail,
  type Clock,
  type Database,
  type HouseholdClosedEmail,
  type Jobs,
  type Mail,
  type Mailer,
} from '@householdr/application';
import { m } from './lib/paraglide/messages.js';
import { baseLocale, type Locale } from './lib/paraglide/runtime.js';
import { mail } from './mail';
import { cut, longDay, nameLength } from './notification-text';

/** What telling a member that their household closed needs. */
interface ClosedEmailsContext {
  db: Database;
  clock: Clock;
  mailer: Mailer;
  origin: string;
}

/**
 * What the e-mail says (ADR-0035): that the household has closed, when it is deleted, that they can
 * download their data until then, with a link to their account's page, and that a head can restore it,
 * where one can. The household's name is cut and escaped as in a morning e-mail.
 */
export function closedEmail(
  email: HouseholdClosedEmail,
  origin: string,
  locale: Locale = baseLocale,
): Mail {
  const say = { locale };
  const household = cut(email.household, nameLength);
  const day = longDay(email.deletionDay, email.culture);
  return mail(
    email.to,
    m['email.household-closed.subject']({}, say),
    [
      m['email.household-closed.done']({ household, day }, say),
      m['email.household-closed.data']({}, say),
      { text: m['email.household-closed.action']({}, say), link: `${origin}/account` },
      ...(email.restorable ? [m['email.household-closed.restorable']({}, say)] : []),
    ],
    locale,
  );
}

/**
 * Tells one member that their household closed, if they still get the e-mail as it is sent
 * (ADR-0035). One that fails fails the job, which is tried again (ADR-0014 §7).
 */
export async function deliverClosedEmail(
  context: ClosedEmailsContext,
  job: Jobs['household-closed-email'],
) {
  const email = await householdClosedEmail(context, job);
  if (email) await context.mailer.send(closedEmail(email, context.origin));
}
