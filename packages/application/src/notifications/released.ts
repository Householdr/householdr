import {
  categoryOf,
  isChosen,
  type NotificationCategory,
  type NotificationKind,
} from '@householdr/domain';
import type { FlagKey } from '../flags/registry';
import type { Flags } from '../ports';

/** The flag each kind of notification is behind, if any: a release flag or a kill switch (CODE-20). */
const releasedBy: Readonly<Record<NotificationKind, FlagKey | null>> = {
  'plan.drafted': null,
  'plan.published': null,
  'plan.changed': null,
  'swap.proposed': null,
  'swap.accepted': null,
  'swap.declined': null,
  'swap.closed': null,
  'membership.ended': null,
  'head.named': null,
  'guardianship.ended': null,
  'member.came-of-age': null,
  'head.proposed': null,
  'completion.waiting': 'child-approval',
  'deletion.started': null,
  'deletion.restored': null,
  'reminder.due': 'reminders',
  'daily.overview': 'daily-overview',
};

/**
 * Whether notifications of `kind` are released, or not switched off: shown in the list, pushed and
 * e-mailed. Those written meanwhile stay unseen until then.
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
