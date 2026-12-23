import type { Flag } from './flag';

/**
 * Every flag the app uses (ADR-0015 §4). Code reads flags only through this registry, so a misspelt
 * key is a type error and deleting an entry shows every remaining use (CODE-21).
 */
export const flags = {
  'sign-in': {
    kind: 'release',
    description:
      'Signing in with a password, and the signed-in devices on the security page (ADR-0010 §2, §6).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'password-reset': {
    kind: 'release',
    description: 'Choosing a new password with a link by e-mail (ADR-0010 §8).',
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
  'household-settings': {
    kind: 'release',
    description: "Changing a household's name, country, time zone and language (ADR-0007 §2).",
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'activity-log': {
    kind: 'release',
    description: "A household's activity log, which every member sees (ADR-0018 §5).",
    owner: 'Jens',
    expires: '2027-03-31',
  },
  shares: {
    kind: 'release',
    description: "Members' shares, which heads set (ADR-0001 §4, ADR-0007 §2 step 6).",
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'two-factor': {
    kind: 'release',
    description:
      'Two-factor codes from an authenticator app, with recovery codes, for accounts with a password: turning them on and off on the security page, and asking for a code after the password and with a new password from a reset link (ADR-0010 §2, §3, §8).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  tasks: {
    kind: 'release',
    description:
      'A household’s tasks: the list, and heads adding, changing and removing custom tasks on a simple frequency (ADR-0001 §1–§2, ADR-0004 §3–§4, ADR-0007 §2, ADR-0019 §5).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  templates: {
    kind: 'release',
    description:
      'Heads choosing tasks from the template catalogue, grouped by area, while setting up and from the task list; a template the household has a copy of isn’t offered again. Questions about the home tick the tasks that suit it, and tasks that follow an outside calendar, such as waste collection, get their days from a guided schedule (ADR-0007 §2 steps 3 to 5 with their clarifications, §6). Turn it on with tasks.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  comparisons: {
    kind: 'release',
    description:
      'The comparison game, for a member’s own burdens, and what their answers change (ADR-0003 §3a, §5).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  availability: {
    kind: 'release',
    description:
      "Planned absences: who is away when, on a household's availability page (ADR-0005 §2).",
    owner: 'Jens',
    expires: '2027-03-31',
  },
  unavailability: {
    kind: 'release',
    description:
      'Saying “I can’t today” for the rest of a day or of the plan week, and “I can after all”, which shrink the fair portion (ADR-0005 §2–§3, ADR-0002 §1).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  leaving: {
    kind: 'release',
    description:
      'Leaving a household at once, from its leave page, with the support line of its country; what the member had still to do goes to others (ADR-0005 §4, ADR-0018 §2, §8).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'removing-members': {
    kind: 'release',
    description:
      'Heads removing a member who isn’t a head, after confirming it is them, shown in the activity log; what the member had still to do goes to others (ADR-0005 §4, ADR-0018 §4–§5).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  plans: {
    kind: 'release',
    description:
      'Starting a household, which plans begin with (ADR-0007 §2 step 7, §3); drafting and publishing each week’s plan, by the scheduler and early by heads, and the plan’s page (ADR-0006 §1–§2, ADR-0001 §7).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  completions: {
    kind: 'release',
    description:
      'Marking the occurrences of this week’s published plan done, for oneself, on someone else’s behalf or together, and undoing it within the week (ADR-0006 §4).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  balances: {
    kind: 'release',
    description:
      'Settling each plan week into every member’s balance once it is over, which the next drafts catch up on, and the balances page every member sees (ADR-0002 §1, §3, §6–§7). Turn it on with completions, or every week settles as if nothing was done.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'plan-moves': {
    kind: 'release',
    description:
      'Heads moving an open task of a draft, or of a published plan whose week isn’t over, to another member, kept when the draft is drafted again, and logged once published (ADR-0006 §2–§3, ADR-0018 §5).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'security-txt': {
    kind: 'release',
    description:
      'Serving /.well-known/security.txt with the instance’s security contact and policy, from SECURITY_CONTACT and SECURITY_POLICY_URL (ADR-0017 §11).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  swaps: {
    kind: 'release',
    description:
      'Swaps on the plan page: offering an open task of this week’s published plan to another member, for one of theirs or nothing, which they accept or decline after seeing what it does to both balances (ADR-0002 §5).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'page-transitions': {
    kind: 'release',
    description:
      'Pages sliding in from the end side when going deeper, and off to it when going back up, where the browser has View Transitions and motion isn’t reduced (ADR-0008 §7, clarification).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  notifications: {
    kind: 'release',
    description:
      'A member’s own notifications from a household, in a list linked from the household’s page, newest first (ADR-0014 §1, §7, clarification).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'notification-preferences': {
    kind: 'release',
    description:
      'The account’s notification settings page: a channel for each category, quiet hours and the e-mail fallback (ADR-0014 §3, clarifications). Turn it on once push and e-mail delivery work, or its choices change nothing.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'push-notifications': {
    kind: 'release',
    description:
      'Sending each notification as a push to the devices its member turned push on for, as they chose, after quiet hours and within the daily ceiling (ADR-0014 §4, §7, clarifications). Doubles as its kill switch. Turn it on with notification-preferences, where push is turned on.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'morning-email': {
    kind: 'release',
    description:
      'Sending each member, once a day for each household as their quiet hours end, an e-mail with the notifications they get by e-mail, or by e-mail because push doesn’t reach them (ADR-0014 §5, clarification). Doubles as its kill switch. Turn it on with notification-preferences, where e-mail and the fallback are chosen.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'account-page': {
    kind: 'release',
    description:
      'The account’s own page, where its holder corrects their name (ADR-0012 §6, ADR-0010 §1, clarification).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'profile-corrections': {
    kind: 'release',
    description:
      'A page where a member corrects their own name in a household, and heads the name, role and birth date of a profile without an account (ADR-0012 §6).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'profile-deletion': {
    kind: 'release',
    description:
      'A page where a head deletes the profile of a member without an account, linked from the page that corrects it (ADR-0012 §6). Turn it on with profile-corrections.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'password-change': {
    kind: 'release',
    description:
      'Setting or changing the password on the security page, which a passkey-only account uses to add one (ADR-0010 §2, ADR-0018 §2).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'email-change': {
    kind: 'release',
    description:
      'Changing the account’s e-mail address on the security page, with one of its factors, confirmed by a link to the new one; the change is one-way (ADR-0010 §1, §2, ADR-0028 §1, §3). Held back until the operator can suspend an account (ADR-0018 §8, clarification): the notice to the previous address tells a head that their way back is a suspension (ADR-0028 §2).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'data-export': {
    kind: 'release',
    description:
      'Download my data, on the account’s own page: asking for a JSON file with everything about the account, which the worker builds and which is kept 24 hours (ADR-0012 §5–§6, clarification). Turn it on with account-page, and only once it is settled which names the file shows of a household the account has left.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'plan-change-notifications': {
    kind: 'release',
    description:
      'Notifications of changes to a member’s own plan: a task given to them by re-allocation, or moved to or from them by a head, after publishing, and a swap proposed to them, or theirs accepted, declined or no longer applying (ADR-0014 §2, §4, ADR-0006 §5, ADR-0019 §6, clarifications), in the list, by push and by e-mail, and their categories on the settings page. They are written all the same while it is off. With morning-email, it also sends the same-day e-mails: a swap that needs an answer, or a plan published or changed that gives a fixed task, before the next morning e-mail (ADR-0014 §5, clarification).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'membership-notifications': {
    kind: 'release',
    description:
      'Notifications of changes to the household’s membership (ADR-0014 §2, ADR-0018 §8, clarifications): heads see in their list that a member is no longer in the household, as they left or were removed; and the adult the last head names head as they leave is told, by push with the e-mail fallback, with its category on the settings page. They are written all the same while it is off.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  reminders: {
    kind: 'release',
    description:
      'Reminders of fixed tasks to whoever has them, as their window opens and 1 hour before it closes, around quiet hours (ADR-0014 §2, §4, §7, clarifications), in the list and by push, with their category on the settings page. While it is off, none is written, and a push held or queued isn’t sent, so it doubles as their kill switch. With morning-email, the morning e-mail lists the day’s for whoever gets them by e-mail (§5). Turn it on with push-notifications, notification-preferences and morning-email.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
} as const satisfies Record<string, Flag>;

export type FlagKey = keyof typeof flags;
