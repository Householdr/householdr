import type { Flag } from './flag';

/**
 * Every flag the app uses (ADR-0015 §4). Code reads flags only through this registry, so a misspelt
 * key is a type error and deleting an entry shows every remaining use (CODE-21).
 */
export const flags = {
  'sign-in': {
    kind: 'release',
    description:
      'Signing in with a password, signing in a new device by approving it on another one, and the signed-in devices and the recovery codes on the security page (ADR-0010 §2, §4, §6, ADR-0030 §1).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'password-reset': {
    kind: 'release',
    description:
      'Choosing a new password with a link by e-mail (ADR-0010 §8), and getting back in with a recovery code, after which risky actions wait 7 days (ADR-0030 §1, §2).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  onboarding: {
    kind: 'release',
    description:
      'Signing up with a confirmed e-mail address, and setting up a new household (ADR-0007 §2, ADR-0010 §1).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  passkeys: {
    kind: 'release',
    description: 'Adding and removing passkeys on the security page (ADR-0010 §2).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'two-factor': {
    kind: 'release',
    description:
      'Two-factor codes from an authenticator app, for accounts with a password: turning them on and off on the security page, and asking for a code after the password and with a new password from a reset link (ADR-0010 §2, §3, §8).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  walkthrough: {
    kind: 'release',
    description:
      'The page on how the app works, right after someone creates their account and from their household’s page (ADR-0007 §5).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'child-approval': {
    kind: 'release',
    description:
      'Heads turn approval of a child’s completions on or off, see what waits and approve it (ADR-0006 §4, clarifications), with its notification and its category on the settings page (ADR-0014 §2). It stays off until children have accounts.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'children-accounts': {
    kind: 'release',
    description:
      'Children’s accounts: a guardian sets up a child’s managed account by approving their device, and runs it on the page “Your children”, with its devices, notifications, birth date and deletion (ADR-0010 §4, §7, §9, ADR-0033). Children of the consent age are invited to an account of their own, or take over the managed one. Guardians decide together about a child’s account or profile, and invite another guardian (ADR-0029).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'push-notifications': {
    kind: 'kill-switch',
    description:
      'Sending each notification as a push to the devices its member turned push on for, as they chose, after quiet hours and within the daily ceiling (ADR-0014 §4, §7, clarifications). While it is off, a push already queued is dropped for good. One not queued yet waits, and goes out once the switch is on again, if it is under a day old. Members with the e-mail fallback get the morning e-mail instead.',
    owner: 'Jens',
  },
  'morning-email': {
    kind: 'kill-switch',
    description:
      'Sending each member, once a day for each household as their quiet hours end, an e-mail with the notifications they get by e-mail, or by e-mail because push doesn’t reach them (ADR-0014 §5, clarification). The same-day e-mails go off with it. While it is off, what a morning e-mail already queued was to tell is dropped for good, except a weekly summary. That and what isn’t queued yet wait, and are e-mailed once the switch is on again, if they are under a day old.',
    owner: 'Jens',
  },
  reminders: {
    kind: 'kill-switch',
    description:
      'Reminders of fixed tasks to whoever has them, or to the guardians or heads of someone without an account, as their window opens and 1 hour before it closes, around quiet hours (ADR-0014 §2, §4, §7, clarifications), in the list and by push, with their category on the settings page. With morning-email, the morning e-mail lists the day’s for whoever gets them by e-mail (§5). While it is off, none is written, those written before and the category aren’t shown, and a push queued or held until then is dropped for good. A reminder due meanwhile comes once the switch is on again, if its task’s window is still open.',
    owner: 'Jens',
  },
  'live-updates': {
    kind: 'kill-switch',
    description:
      'The plan, the household’s page and its settings follow what others change while they are open, over one connection per page (ADR-0019 §1–§4). While it is off, no page opens one, those open end within 25 seconds, and a page shows what changed when it next loads.',
    owner: 'Jens',
  },
  'calendar-address': {
    kind: 'release',
    description:
      'An adult’s own tasks in their calendar app, at a private address it fetches (ADR-0041).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'access-keys': {
    kind: 'release',
    description:
      'An adult’s own tasks in their own tools and AI assistants, with a key they make: the public API and the MCP server (ADR-0025, ADR-0026).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'offline-tasks': {
    kind: 'release',
    description:
      'Someone’s own tasks of this week without a connection, on a device where they turned that on, and marking them done there (ADR-0050). While it is off, a device removes its copy when it next opens the app.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'task-list-import': {
    kind: 'release',
    description:
      'A head pastes a list of tasks or chooses a file, checks it, and adds them all at once, with an undo (ADR-0051).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'allow-assistants': {
    kind: 'release',
    description:
      'Connecting ChatGPT or Claude to an adult’s own tasks with an “Allow” button instead of an access key (ADR-0053). It needs `access-keys`: while that is off, this is off too.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'choose-language': {
    kind: 'release',
    description:
      'Reading the app in Dutch: choosing a language and country on the account page, or a language on the sign-in page, and pages in the account’s language or, before signing in, the browser’s (ADR-0016 §1, §2). On only for an instance that invites its households, as a trial, until no message needs review any more (§4, clarification).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  insights: {
    kind: 'release',
    description:
      'The page with how much time the household’s work takes, and how much of it got done (ADR-0052 §1).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'operator-figures': {
    kind: 'release',
    description:
      'The operator’s figures over all households and the setting “Help improve Householdr” (ADR-0052 §3–§5). The command goes by this default, not by Flipt, so it refuses until the flag is removed and every household can switch it off (§7).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  french: {
    kind: 'release',
    description:
      'French among the languages of the choose-language flag, which has to be on too (ADR-0016 §1). Off until a native speaker has reviewed every message (§4).',
    owner: 'Jens',
    expires: '2027-06-30',
  },
} as const satisfies Record<string, Flag>;

export type FlagKey = keyof typeof flags;
