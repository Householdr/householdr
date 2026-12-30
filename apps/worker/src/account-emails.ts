import {
  cultureFor,
  type Flags,
  type JobQueue,
  type Mail,
  type Mailer,
} from '@householdr/application';
import {
  accountEmailSent,
  forgetAccountEmail,
  passToGuardians,
  prepareAccountEmail,
  type AccountEmail,
  type AccountEmailContext,
  type EmailToAccount,
  type TakeOverNews,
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
 * clarification). One about a child's managed account goes to its guardians instead, each with a row
 * of their own. Nothing happens for a row that is gone. One whose preparing or sending fails is
 * kept for the job to try again, unless that was its `last` try: then it goes too, since what it
 * holds is kept only until it is sent (ADR-0012 §5, clarification). Either way the job fails
 * with the error.
 */
export async function deliverAccountEmail(
  context: DeliveryContext & { queue: JobQueue },
  id: string,
  { last = false } = {},
) {
  try {
    await passToGuardians(context, id);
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
  'took-over': [
    m['email.took-over.subject'],
    m['email.took-over.request'],
    m['email.took-over.action'],
    m['email.took-over.expiry'],
    m['email.took-over.not-you'],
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
  'child-took-over': [
    m['email.child-took-over.subject'],
    m['email.child-took-over.done'],
    m['email.child-took-over.not-you'],
  ],
  'take-over-ended': [
    m['email.take-over-ended.subject'],
    m['email.take-over-ended.done'],
    m['email.take-over-ended.again'],
  ],
  'take-over-checking': [
    m['email.take-over-checking.subject'],
    m['email.take-over-checking.done'],
    m['email.take-over-checking.next'],
  ],
  'take-over-goes-ahead': [
    m['email.take-over-goes-ahead.subject'],
    m['email.take-over-goes-ahead.done'],
    m['email.take-over-goes-ahead.stop'],
  ],
  'child-removed': [
    m['email.child-removed.subject'],
    m['email.child-removed.done'],
    m['email.child.stays'],
  ],
} as const;

/**
 * What happened to a child's managed account, for its guardians (ADR-0014 §2): the subject, what
 * happened, the link to their children's devices, and what to do if it wasn't one of them. None says
 * which child or household, as a guardian may not know the household (ADR-0018 §6).
 */
const aboutChildren = {
  'guardians-asked': [
    m['email.guardians-asked.subject'],
    m['email.guardians-asked.done'],
    m['email.guardians-asked.answer'],
  ],
  'guardian-joined': [
    m['email.guardian-joined.subject'],
    m['email.guardian-joined.done'],
    m['email.guardian-joined.unknown'],
  ],
  'guardian-left': [
    m['email.guardian-left.subject'],
    m['email.guardian-left.done'],
    m['email.guardian-left.again'],
  ],
  'child-device-approved': [
    m['email.child-device-approved.subject'],
    m['email.child-device-approved.done'],
    m['email.child.not-you'],
  ],
  'child-passkey-added': [
    m['email.child-passkey-added.subject'],
    m['email.child-passkey-added.done'],
    m['email.child.not-you'],
  ],
  'child-passkey-removed': [
    m['email.child-passkey-removed.subject'],
    m['email.child-passkey-removed.done'],
    m['email.child.not-you'],
  ],
  'child-new-browser': [
    m['email.child-new-browser.subject'],
    m['email.child-new-browser.done'],
    m['email.child.not-you'],
  ],
  'child-unlinked': [
    m['email.child-unlinked.subject'],
    m['email.child-unlinked.done'],
    m['email.child.stays'],
  ],
  'child-take-over-ended': [
    m['email.child-take-over-ended.subject'],
    m['email.child-take-over-ended.done'],
    m['email.child-take-over-ended.again'],
  ],
  'child-take-over-checking': [
    m['email.child-take-over-checking.subject'],
    m['email.child-take-over-checking.done'],
    m['email.child-take-over-checking.next'],
  ],
  'child-take-over-goes-ahead': [
    m['email.child-take-over-goes-ahead.subject'],
    m['email.child-take-over-goes-ahead.done'],
    m['email.child-take-over-goes-ahead.next'],
  ],
} as const;

const isAboutChild = (
  email: AccountEmail | EmailToAccount,
): email is Extract<EmailToAccount, { kind: keyof typeof aboutChildren }> =>
  email.kind in aboutChildren;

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
        email.child
          ? m['email.account-inactive.profile']({}, say)
          : m['email.account-inactive.households']({}, say),
        m['email.account-inactive.keep']({ day }, say),
        { text: m['email.account-inactive.action']({}, say), link: email.keep },
        m['email.account-inactive.nothing']({}, say),
      ],
    };
  }
  if (email.kind === 'child-inactive') {
    return {
      subject: m['email.child-inactive.subject']({ day }, say),
      paragraphs: [
        m['email.child-inactive.done']({ day }, say),
        m['email.child-inactive.profile']({}, say),
        m['email.child-inactive.keep']({ day }, say),
        { text: m['children.title']({}, say), link: email.keep },
        m['email.child-inactive.nothing']({}, say),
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

/**
 * That an access key was made (ADR-0025 §2). Ending it always works, whichever devices are signed in, so
 * that comes first.
 */
function keyMade(link: string, say: { locale: Locale }): Content {
  return {
    subject: m['email.access-key-made.subject']({}, say),
    paragraphs: [
      m['email.access-key-made.done']({}, say),
      m['email.access-key-made.not-you']({}, say),
      { text: m['email.access-key-made.action']({}, say), link },
      m['email.access-key-made.account']({}, say),
    ],
  };
}

/**
 * That an AI assistant was connected with "Allow" (ADR-0053 §1). It doesn't say which: the page does,
 * where it can be ended.
 */
function assistantConnected(link: string, say: { locale: Locale }): Content {
  return {
    subject: m['email.assistant-connected.subject']({}, say),
    paragraphs: [
      m['email.assistant-connected.done']({}, say),
      m['email.assistant-connected.not-you']({}, say),
      { text: m['email.access-key-made.action']({}, say), link },
      m['email.access-key-made.account']({}, say),
    ],
  };
}

/** Whom a child writes to if it worries them (ADR-0043 §1), at the same `contact`. */
const worried = (contact: string | null, say: { locale: Locale }) => [
  m['email.take-over.worried']({}, say),
  ...asking(contact, say),
];

/** The link to that `contact`, if there is one. */
const asking = (contact: string | null, say: { locale: Locale }) =>
  contact ? [{ text: m['contact.ask']({}, say), link: contact }] : [];

/** That a child is taking their account over, and when: to their new address, or a guardian (ADR-0043). */
function takeOverNews(
  email: TakeOverNews,
  contact: string | null,
  say: { locale: Locale },
): Content {
  const day = longDay(email.day, email.culture);
  if (email.kind === 'child-takes-over') {
    return {
      subject: m['email.child-takes-over.subject']({}, say),
      paragraphs: [
        m['email.child-takes-over.done']({ day }, say),
        m['email.child-takes-over.next']({}, say),
        m['email.child-takes-over.report'](
          { button: m['children.report']({}, say), page: m['children.title']({}, say) },
          say,
        ),
        { text: m['children.title']({}, say), link: email.link },
      ],
    };
  }
  return {
    subject: m['email.take-over-started.subject']({ day }, say),
    paragraphs: [
      m['email.take-over-started.done']({ day }, say),
      ...(email.guarded ? [m['email.take-over-started.guardians']({}, say)] : []),
      m['email.take-over-started.next']({}, say),
      m['email.take-over-started.not-you']({}, say),
      { text: m['take-over.stop']({}, say), link: email.link },
      ...worried(contact, say),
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
  if ('day' in email) return takeOverNews(email, contact, say);
  if (isAboutChild(email)) {
    const [subject, done, next] = aboutChildren[email.kind];
    return {
      subject: subject({}, say),
      paragraphs: [
        done({}, say),
        next({}, say),
        { text: m['children.title']({}, say), link: email.link },
      ],
    };
  }
  if (email.kind === 'calendar-address-made') return calendarMade(email.link, say);
  if (email.kind === 'access-key-made') return keyMade(email.link, say);
  if (email.kind === 'assistant-connected') return assistantConnected(email.link, say);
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
      ...(email.kind === 'take-over-ended' ? worried(contact, say) : []),
      ...(email.kind === 'take-over-checking' ? asking(contact, say) : []),
      ...(email.kind === 'child-took-over' && contact
        ? [{ text: m['email.email-changed.report']({}, say), link: contact }]
        : []),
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
