import { cultureFor, type Flags, type Mail, type Mailer } from '@householdr/application';
import {
  accountEmailSent,
  forgetAccountEmail,
  prepareAccountEmail,
  type AccountEmail,
  type AccountEmailContext,
  type EmailToAccount,
  type Warning,
} from '@householdr/auth';
import { m } from './lib/paraglide/messages.js';
import { baseLocale, isLocale, type Locale } from './lib/paraglide/runtime.js';
import { mail } from './mail';
import { longDay, sayIn } from './notification-text';

/**
 * What delivering an account e-mail needs: with where the instance takes reports, if it says, for
 * the notice that the e-mail address changed (ADR-0018 §8, clarification; ADR-0028 §2).
 */
export interface DeliveryContext extends AccountEmailContext {
  flags: Flags;
  mailer: Mailer;
  reportContact?: string | null;
}

/**
 * Sends the account e-mail of the row `id`, with a fresh link, and deletes the row (ADR-0014 §7,
 * clarification). Nothing happens for a row that is gone. One whose preparing or sending fails is
 * kept for the job to try again, unless that was its `last` try: then it goes too, since what it
 * holds is kept only until it is sent (ADR-0012 §5, clarification). Either way the job fails
 * with the error.
 */
export async function deliverAccountEmail(
  context: DeliveryContext,
  id: string,
  { last = false } = {},
) {
  try {
    const email = await prepareAccountEmail(context, id);
    if (!email) return;
    const theirs = inTheirs(context.flags, email);
    await context.mailer.send(written(theirs.email, context.reportContact ?? null, theirs.locale));
    await accountEmailSent(context, id, email);
  } catch (error) {
    if (last) await forgetAccountEmail(context, id);
    throw error;
  }
}

/**
 * `email` for whoever gets it, and the language to write it in (ADR-0014 §6): their account's, or, to
 * someone without one, that of the page it was asked for on, if the app has it. English for everyone
 * while the flag is off.
 */
function inTheirs(flags: Flags, email: AccountEmail) {
  if (email.kind === 'sign-up') {
    const { language } = email;
    const theirs = flags.isOn('choose-language') && isLocale(language);
    return { email, locale: theirs ? language : baseLocale };
  }
  const culture = cultureFor(email.culture, flags);
  return { email: { ...email, culture }, locale: sayIn(culture).locale };
}

/** What an e-mail says: its subject, and paragraphs, of which some may be links. */
interface Content {
  subject: string;
  paragraphs: (string | { text: string; link: string })[];
}

/**
 * The e-mails with a link: their subject, why it came, the link, how long it works, and what to do
 * if it wasn't you.
 */
const links = {
  'sign-up': [
    m['email.sign-up.subject'],
    m['email.sign-up.request'],
    m['email.sign-up.action'],
    m['email.sign-up.expiry'],
    m['email.sign-up.not-you'],
  ],
  'password-reset': [
    m['email.password-reset.subject'],
    m['email.password-reset.request'],
    m['email.password-reset.action'],
    m['email.password-reset.expiry'],
    m['email.password-reset.not-you'],
  ],
  'email-change': [
    m['email.email-change.subject'],
    m['email.email-change.request'],
    m['email.email-change.action'],
    m['email.email-change.expiry'],
    m['email.email-change.not-you'],
  ],
  'data-export-ready': [
    m['email.data-export-ready.subject'],
    m['email.data-export-ready.done'],
    m['email.data-export-ready.action'],
    m['email.data-export-ready.expiry'],
    m['email.data-export-ready.not-you'],
  ],
} as const;

/**
 * The notices that a way of signing in changed (ADR-0014 §2): their subject, what happened, and
 * what to do if it wasn't you.
 */
const notices = {
  'password-changed': [
    m['email.password-changed.subject'],
    m['email.password-changed.done'],
    m['email.password-changed.not-you'],
  ],
  'password-set': [
    m['email.password-set.subject'],
    m['email.password-set.done'],
    m['email.password-set.not-you'],
  ],
  'email-changed': [
    m['email.email-changed.subject'],
    m['email.email-changed.done'],
    m['email.email-changed.not-you'],
  ],
  'passkey-added': [
    m['email.passkey-added.subject'],
    m['email.passkey-added.done'],
    m['email.passkey-added.not-you'],
  ],
  'passkey-recovered': [
    m['email.passkey-recovered.subject'],
    m['email.passkey-recovered.done'],
    m['email.passkey-recovered.not-you'],
  ],
  'recovered-with-code': [
    m['email.recovered-with-code.subject'],
    m['email.recovered-with-code.done'],
    m['email.recovered-with-code.not-you'],
  ],
  'passkey-removed': [
    m['email.passkey-removed.subject'],
    m['email.passkey-removed.done'],
    m['email.passkey-removed.not-you'],
  ],
  'two-factor-on': [
    m['email.two-factor-on.subject'],
    m['email.two-factor-on.done'],
    m['email.two-factor-on.not-you'],
  ],
  'two-factor-off': [
    m['email.two-factor-off.subject'],
    m['email.two-factor-off.done'],
    m['email.two-factor-off.not-you'],
  ],
  'account-unlinked': [
    m['email.account-unlinked.subject'],
    m['email.account-unlinked.done'],
    m['email.account-unlinked.not-you'],
  ],
  'recovery-codes-changed': [
    m['email.recovery-codes-changed.subject'],
    m['email.recovery-codes-changed.done'],
    m['email.recovery-codes-changed.not-you'],
  ],
  'new-browser': [
    m['email.new-browser.subject'],
    m['email.new-browser.done'],
    m['email.new-browser.not-you'],
  ],
  'device-approved': [
    m['email.device-approved.subject'],
    m['email.device-approved.done'],
    m['email.device-approved.not-you'],
  ],
} as const;

/**
 * For a head who can't sign in after the address changed: they report it to whoever runs the
 * instance, with the account's id as `reference` (ADR-0028 §2, clarification), at the `contact` it
 * takes reports at, when it has one (ADR-0018 §8, clarification).
 */
function headsWayBack(reference: string, contact: string | null, say: { locale: Locale }) {
  const report = m['email.email-changed.head']({ reference }, say);
  return contact
    ? [report, { text: m['email.email-changed.report']({}, say), link: contact }]
    : [report];
}

/**
 * For someone whose own profile it was, and who no longer sees the household: whoever runs the
 * instance can give them their data (ADR-0010 §5, ADR-0018 §2), at the same `contact`.
 */
function wayToOwnData(contact: string | null, say: { locale: Locale }) {
  const own = m['email.account-unlinked.own']({}, say);
  return contact ? [own, { text: m['email.account-unlinked.ask']({}, say), link: contact }] : [own];
}

/**
 * That the account, or the household, is deleted on a day, and how to keep it, without pressure
 * (ADR-0012 §5).
 */
function warning(email: Warning, say: { locale: Locale }): Content {
  const day = longDay(email.deletionDay, email.culture);
  if (email.kind === 'account-inactive') {
    return {
      subject: m['email.account-inactive.subject']({ day }, say),
      paragraphs: [
        m['email.account-inactive.done']({ day }, say),
        m['email.account-inactive.households']({}, say),
        m['email.account-inactive.keep']({ day }, say),
        { text: m['email.account-inactive.action']({}, say), link: email.keep },
        m['email.account-inactive.nothing']({}, say),
      ],
    };
  }
  return {
    subject: m['email.household-inactive.subject']({ day }, say),
    paragraphs: [
      m['email.household-inactive.done']({ household: email.name, day }, say),
      m['email.household-inactive.keep']({ household: email.name, day }, say),
      { text: m['email.household-inactive.action']({}, say), link: email.keep },
      m['email.household-inactive.nothing']({}, say),
    ],
  };
}

/**
 * That a calendar address was made (ADR-0041 §2). Ending it on the account page always works,
 * whichever devices are signed in, so that comes first.
 */
function calendarMade(link: string, say: { locale: Locale }): Content {
  return {
    subject: m['email.calendar-address-made.subject']({}, say),
    paragraphs: [
      m['email.calendar-address-made.done']({}, say),
      m['email.calendar-address-made.not-you']({}, say),
      { text: m['email.calendar-address-made.action']({}, say), link },
      m['email.calendar-address-made.account']({}, say),
    ],
  };
}

/** What each account e-mail says, in `locale`, with where the instance takes reports, if it says. */
function content(
  email: AccountEmail | EmailToAccount,
  locale: Locale,
  contact: string | null,
): Content {
  const say = { locale };
  if ('deletionDay' in email) return warning(email, say);
  if (email.kind === 'calendar-address-made') return calendarMade(email.link, say);
  if ('link' in email) {
    const [subject, request, action, expiry, notYou] = links[email.kind];
    return {
      subject: subject({}, say),
      paragraphs: [
        request({}, say),
        { text: action({}, say), link: email.link },
        expiry({}, say),
        notYou({}, say),
      ],
    };
  }
  const [subject, done, notYou] = notices[email.kind];
  return {
    subject: subject({}, say),
    paragraphs: [
      done({}, say),
      notYou({}, say),
      ...(email.kind === 'email-changed' ? headsWayBack(email.account, contact, say) : []),
      ...(email.kind === 'account-unlinked' ? wayToOwnData(contact, say) : []),
    ],
  };
}

/**
 * The e-mail in the recipient's language, `locale`, as plain text and as accessible HTML (ADR-0014 §6), with
 * the `contact` the instance takes reports at, if it has one.
 */
export function written(
  email: AccountEmail | EmailToAccount,
  contact: string | null = null,
  locale: Locale = baseLocale,
): Mail {
  const { subject, paragraphs } = content(email, locale, contact);
  return mail(email.to, subject, paragraphs, locale);
}
