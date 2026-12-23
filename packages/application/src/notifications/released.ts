import {
  categoryOf,
  isChosen,
  type NotificationCategory,
  type NotificationKind,
} from '@householdr/domain';
import type { FlagKey } from '../flags/registry';
import type { Flags } from '../ports';

/** The release flag each kind of notification waits for, if any (CODE-20). */
const releasedBy: Readonly<Record<NotificationKind, FlagKey | null>> = {
  'plan.drafted': null,
  'plan.published': null,
  'plan.changed': 'plan-change-notifications',
  'swap.proposed': 'plan-change-notifications',
  'swap.accepted': 'plan-change-notifications',
  'swap.declined': 'plan-change-notifications',
  'swap.closed': 'plan-change-notifications',
  'membership.ended': null,
  'head.named': null,
  'guardianship.ended': null,
  'head.proposed': 'head-proposals',
  'reminder.due': 'reminders',
};

/**
 * Whether notifications of `kind` are released: shown in the list, pushed and e-mailed. They are
 * written with their change all the same, and those written before stay unseen until it is.
 */
export const isReleased = (kind: NotificationKind, flags: Flags) => {
  const flag = releasedBy[kind];
  return flag === null || flags.isOn(flag);
};

/** Whether the settings page offers `category`: whether any of its kinds is released. */
export const isCategoryReleased = (category: NotificationCategory, flags: Flags) =>
  (Object.keys(releasedBy) as NotificationKind[]).some(
    (kind) => isChosen(kind) && categoryOf(kind) === category && isReleased(kind, flags),
  );
