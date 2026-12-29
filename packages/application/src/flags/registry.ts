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
  'offline-completions': {
    kind: 'release',
    description:
      'Marking tasks done on the open plan while there is no connection: they are kept in that page’s memory and sent once there is one (ADR-0019 §7, clarification). Every other form then says that it wasn’t sent, and keeps what was entered.',
    owner: 'Jens',
    expires: '2027-03-31',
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
  'choose-language': {
    kind: 'release',
    description:
      'Reading the app in Dutch: choosing a language and country on the account page, or a language on the sign-in page, and pages in the account’s language or, before signing in, the browser’s (ADR-0016 §1, §2). On only for an instance that invites its households, as a trial, until no message needs review any more (§4, clarification).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'do-ahead': {
    kind: 'release',
    description:
      'Marking a task’s next time done before its week, on a page the plan leads to (ADR-0002 §4, clarification).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'daily-overview': {
    kind: 'release',
    description:
      'Telling each member once a day, at a time they choose, how many tasks they have that day (ADR-0014 §2, clarifications): in the list, by push or in the morning e-mail as they chose, with its category and its time on the settings page.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'choose-theme': {
    kind: 'release',
    description:
      'Choosing light or dark for this browser on the account page, instead of following the device (ADR-0011 §3).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'plan-settings': {
    kind: 'release',
    description:
      'Heads choose the day weeks start on, when plans are drafted and published and how fast balances even out, on a page of the household’s settings (ADR-0006 §1, §2, ADR-0002 §3).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
} as const satisfies Record<string, Flag>;

export type FlagKey = keyof typeof flags;
