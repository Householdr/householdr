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
  'two-factor': {
    kind: 'release',
    description:
      'Two-factor codes from an authenticator app, for accounts with a password: turning them on and off on the security page, and asking for a code after the password and with a new password from a reset link (ADR-0010 §2, §3, §8).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  swaps: {
    kind: 'release',
    description:
      'Swaps on the plan page: offering an open task of this week’s published plan to another member, for one of theirs or nothing, which they accept or decline after each sees what it does to their own balance (ADR-0002 §5).',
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
      'Sending each member, once a day for each household as their quiet hours end, an e-mail with the notifications they get by e-mail, or by e-mail because push doesn’t reach them (ADR-0014 §5, clarification). The same-day e-mails go off with it. While it is off, what a morning e-mail already queued was to tell is dropped for good. What isn’t queued yet waits, and is e-mailed once the switch is on again, if it is under a day old.',
    owner: 'Jens',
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
  'account-unlinking': {
    kind: 'release',
    description:
      'A page where a head unlinks a member’s account from their profile, or invites an adult again who lost their account (ADR-0010 §5, §8, ADR-0030 §3).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'head-proposals': {
    kind: 'release',
    description:
      'Heads proposing another adult with an account as head, who accepts or declines on the household’s page, and a head stepping down (ADR-0010 §3, ADR-0018 §4, clarifications), with the notification that asks the adult.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'account-suspension': {
    kind: 'release',
    description:
      'The operator’s command that suspends an account (ADR-0018 §8, clarifications). An account that is suspended stays so whatever the flag, and lifting that needs none.',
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
  'former-households': {
    kind: 'release',
    description:
      'The households an account has left or was removed from, on the account’s own page, where the person changes how the history of each shows them, as “Former member” or under their name (ADR-0018 §2, clarifications).',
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
  reminders: {
    kind: 'release',
    description:
      'Reminders of fixed tasks to whoever has them, as their window opens and 1 hour before it closes, around quiet hours (ADR-0014 §2, §4, §7, clarifications), in the list and by push, with their category on the settings page. While it is off, none is written, and a push held or queued isn’t sent, so it doubles as their kill switch. With morning-email, the morning e-mail lists the day’s for whoever gets them by e-mail (§5).',
    owner: 'Jens',
    expires: '2027-03-31',
  },
  'account-deletion': {
    kind: 'release',
    description:
      'A page where someone deletes their own account, linked from the account page: it ends their memberships in all their households as leaving does, says first what that does to each, and asks once how their histories show them (ADR-0010 §10, ADR-0012 §6, clarifications). Turn it on with former-households, which it links to.',
    owner: 'Jens',
    expires: '2027-03-31',
  },
} as const satisfies Record<string, Flag>;

export type FlagKey = keyof typeof flags;
