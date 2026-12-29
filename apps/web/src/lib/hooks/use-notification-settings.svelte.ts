import { clockTime } from '#lib/intl.js';
import { managedChannelChoices } from '@householdr/domain';
import { m } from '#lib/paraglide/messages.js';
import type {
  ChannelChoice,
  NotificationCategory,
  PreferencesField,
} from '@householdr/application';

/** A category the account chooses a channel for: what it is, and who gets it (ADR-0014 §3). */
interface Category {
  field: NotificationCategory;
  name: string;
  who: string;
}

/**
 * What the notification settings page needs besides its data (CODE-9): every category the app sends
 * so far, each with what it is and who gets it, in the catalogue's order (ADR-0014 §2, §3,
 * clarifications); the four channels to choose from; why the server refused a field; and times of
 * day as `locale`, the one the root layout gives the page, writes them (ADR-0008 §6).
 */
export function useNotificationSettings(locale: string) {
  const categories: Category[] = [
    {
      field: 'plan.published',
      name: m['notification-settings.plan-published'](),
      who: m['notification-settings.plan-published-who'](),
    },
    {
      field: 'reminders',
      name: m['notification-settings.reminders'](),
      who: m['notification-settings.reminders-who'](),
    },
    {
      field: 'daily-overview',
      name: m['notification-settings.daily-overview'](),
      who: m['notification-settings.daily-overview-who'](),
    },
    {
      field: 'plan.changed',
      name: m['notification-settings.plan-changed'](),
      who: m['notification-settings.plan-changed-who'](),
    },
    {
      field: 'swaps',
      name: m['notification-settings.swaps'](),
      who: m['notification-settings.swaps-who'](),
    },
    {
      field: 'plan.drafted',
      name: m['notification-settings.plan-drafted'](),
      who: m['notification-settings.plan-drafted-who'](),
    },
    {
      field: 'approvals',
      name: m['notification-settings.approvals'](),
      who: m['notification-settings.approvals-who'](),
    },
    {
      field: 'head',
      name: m['notification-settings.head'](),
      who: m['notification-settings.head-who'](),
    },
    {
      field: 'came-of-age',
      name: m['notification-settings.came-of-age'](),
      who: m['notification-settings.came-of-age-who'](),
    },
  ];

  const channelNames: Record<ChannelChoice, () => string> = {
    'push-and-email': m['notification-settings.push-and-email'],
    push: m['notification-settings.push'],
    email: m['notification-settings.email'],
    app: m['notification-settings.app'],
  };
  const channels = (Object.keys(channelNames) as ChannelChoice[]).map((value) => ({
    value,
    name: channelNames[value](),
  }));

  const problems: Record<PreferencesField, () => string> = {
    'plan.published': m['notification-settings.invalid-channel'],
    reminders: m['notification-settings.invalid-channel'],
    'daily-overview': m['notification-settings.invalid-channel'],
    'plan.changed': m['notification-settings.invalid-channel'],
    swaps: m['notification-settings.invalid-channel'],
    'plan.drafted': m['notification-settings.invalid-channel'],
    approvals: m['notification-settings.invalid-channel'],
    head: m['notification-settings.invalid-channel'],
    'came-of-age': m['notification-settings.invalid-channel'],
    quietStart: m['notification-settings.invalid-time'],
    quietEnd: m['notification-settings.invalid-quiet-end'],
    overviewAt: m['notification-settings.invalid-time'],
    emailFallback: m['notification-settings.invalid-fallback'],
    weekSummary: m['notification-settings.invalid-fallback'],
  };

  /** The same, for a child's managed account, which gets no e-mail (ADR-0014 §3). */
  const childsChannels = channels.filter(({ value }) =>
    managedChannelChoices.some((choice) => choice === value),
  );

  return {
    categories,
    channels,
    childsChannels,
    /** A channel in words, such as “Only in the app”. */
    channelName: (choice: ChannelChoice) => channelNames[choice](),
    /** A time of day, `HH:MM`, such as “21:30” or “9:30 PM”. */
    clockTime: (time: string) => clockTime(time, locale),
    /** Why the server refused `field`, in words (CODE-13). */
    problem: (field: PreferencesField) => problems[field](),
  };
}
