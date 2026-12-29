import type { NotificationKind } from './recipients';

/**
 * How a member chooses to get a category of notification, on top of the list in the app, which
 * always has it (ADR-0014 §1, §3, clarification).
 */
export const channelChoices = ['push-and-email', 'push', 'email', 'app'] as const;
export type ChannelChoice = (typeof channelChoices)[number];

/**
 * The categories a member chooses a channel for, one for each row of the catalogue the app sends so
 * far, in its order (ADR-0014 §2, §3, clarifications).
 */
export const notificationCategories = [
  'plan.published',
  'reminders',
  'daily-overview',
  'plan.changed',
  'swaps',
  'plan.drafted',
  'approvals',
  'head',
  'came-of-age',
] as const;
export type NotificationCategory = (typeof notificationCategories)[number];

/**
 * The kinds whose channels the member doesn't choose, with the catalogue's (ADR-0014 §2, §3): that
 * a member is no longer in the household is in heads' lists only, never pushed or e-mailed, so
 * that leaving stays quiet (ADR-0018 §8), and so is the end of a guardianship in the guardians' (§2,
 * clarification); that a head started deleting the household or restored
 * it always reaches the other heads.
 */
const fixedChannels = {
  'membership.ended': 'app',
  'guardianship.ended': 'app',
  'deletion.started': 'push-and-email',
  'deletion.restored': 'push-and-email',
} as const satisfies Partial<Record<NotificationKind, ChannelChoice>>;

const isFixed = (kind: NotificationKind): kind is keyof typeof fixedChannels =>
  kind in fixedChannels;

/** A kind of notification whose channels the member chooses (ADR-0014 §2, §3). */
export type ChosenKind = Exclude<NotificationKind, keyof typeof fixedChannels>;

/** Whether the member chooses how they get notifications of `kind`. */
export const isChosen = (kind: NotificationKind): kind is ChosenKind => !isFixed(kind);

/** The category of each kind of notification the member chooses for: its row of the catalogue. */
const categories: Readonly<Record<ChosenKind, NotificationCategory>> = {
  'plan.published': 'plan.published',
  'reminder.due': 'reminders',
  'daily.overview': 'daily-overview',
  'plan.drafted': 'plan.drafted',
  'plan.changed': 'plan.changed',
  // One row: a swap proposed to you, or your swap answered.
  'swap.proposed': 'swaps',
  'swap.accepted': 'swaps',
  'swap.declined': 'swaps',
  'swap.closed': 'swaps',
  'completion.waiting': 'approvals',
  // The row of being asked to become head, or named head (ADR-0014 §2).
  'head.named': 'head',
  'head.proposed': 'head',
  'member.came-of-age': 'came-of-age',
};

/** The category a notification of `kind` is chosen by. */
export const categoryOf = (kind: ChosenKind): NotificationCategory => categories[kind];

/** The catalogue's channels, the defaults until a member chooses (ADR-0014 §2, §3): all pushed, but the overview. */
const defaultChannels: Readonly<Record<NotificationCategory, ChannelChoice>> = {
  'plan.published': 'push',
  reminders: 'push',
  'daily-overview': 'app',
  'plan.changed': 'push',
  swaps: 'push',
  'plan.drafted': 'push',
  approvals: 'push',
  head: 'push',
  'came-of-age': 'push',
};

/**
 * When pushes wait (ADR-0014 §4, clarification): from `start` up to `end`, in the time zone of the
 * household a push comes from. They may span midnight.
 */
export interface QuietHours {
  start: Temporal.PlainTime;
  end: Temporal.PlainTime;
}

/** An account's notification preferences (ADR-0014 §3, ADR-0012 §2, clarifications). */
export interface NotificationPreferences {
  channels: Record<NotificationCategory, ChannelChoice>;
  quietHours: QuietHours;
  /** When the daily overview comes, in the time zone of the household it is from (§2, §4). */
  overviewAt: Temporal.PlainTime;
  /** Whether what would have been pushed is e-mailed when push doesn't reach the member (§5). */
  emailFallback: boolean;
  /**
   * Since when a summary of their tasks for the coming week is e-mailed to them, or null for an
   * account that didn't choose it (§2, clarification).
   */
  weekSummarySince: Temporal.Instant | null;
}

/** What an account has until it chooses: the catalogue's channels, 21:30 to 07:30, the fallback on. */
export const defaultPreferences: Readonly<NotificationPreferences> = {
  channels: defaultChannels,
  quietHours: {
    start: Temporal.PlainTime.from('21:30'),
    end: Temporal.PlainTime.from('07:30'),
  },
  overviewAt: Temporal.PlainTime.from('07:30'),
  emailFallback: true,
  weekSummarySince: null,
};

/**
 * What a child's managed account has until a guardian chooses: everything only in the app, and no
 * e-mail, which it can't get (ADR-0014 §3).
 */
export const managedPreferences: Readonly<NotificationPreferences> = {
  channels: {
    'plan.published': 'app',
    reminders: 'app',
    'daily-overview': 'app',
    'plan.changed': 'app',
    swaps: 'app',
    'plan.drafted': 'app',
    approvals: 'app',
    head: 'app',
    'came-of-age': 'app',
  },
  quietHours: defaultPreferences.quietHours,
  overviewAt: defaultPreferences.overviewAt,
  emailFallback: false,
  weekSummarySince: null,
};

/** The categories only heads or guardians get, so a child never does (ADR-0014 §2). */
const neverChildren: readonly NotificationCategory[] = [
  'plan.drafted',
  'approvals',
  'head',
  'came-of-age',
];

/** The categories a child can get, which their guardian chooses for (ADR-0014 §2, §3). */
export const managedCategories = notificationCategories.filter((c) => !neverChildren.includes(c));

/**
 * The account's channel for each category: what it chose, and the one in `defaults` for any
 * category it hasn't chosen for, such as one added since it last saved (ADR-0014 §3,
 * clarification).
 */
export function channelsWith(
  chosen: Partial<Record<NotificationCategory, ChannelChoice>>,
  { channels }: Readonly<NotificationPreferences> = defaultPreferences,
): Record<NotificationCategory, ChannelChoice> {
  return { ...channels, ...chosen };
}

/** How a member with `channels` gets a notification of `kind`: as they chose, or the catalogue says. */
export const choiceFor = (
  kind: NotificationKind,
  channels: Readonly<Record<NotificationCategory, ChannelChoice>>,
): ChannelChoice => (isFixed(kind) ? fixedChannels[kind] : channels[categoryOf(kind)]);

/**
 * Whether quiet hours can be kept: a start and an end that differ, since equal times could mean
 * none or all day (ADR-0014 §3, clarification).
 */
export function areQuietHours({ start, end }: QuietHours): boolean {
  return !start.equals(end);
}

/** What each channel choice becomes without e-mail. */
const withoutEmailChoice: Record<ChannelChoice, ChannelChoice> = {
  'push-and-email': 'push',
  push: 'push',
  email: 'app',
  app: 'app',
};

/**
 * `preferences` with every e-mail choice turned off, as the one-click unsubscribe does (ADR-0014
 * §6, clarification): *e-mail* becomes *only in the app*, *push and e-mail* becomes *push*, and the
 * e-mail fallback and the weekly summary go off. Quiet hours stay as they are.
 */
export function withoutEmail(preferences: NotificationPreferences): NotificationPreferences {
  return {
    ...preferences,
    channels: Object.fromEntries(
      Object.entries(preferences.channels).map(([kind, choice]) => [
        kind,
        withoutEmailChoice[choice],
      ]),
    ) as Record<NotificationCategory, ChannelChoice>,
    emailFallback: false,
    weekSummarySince: null,
  };
}
