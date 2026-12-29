import type { NotificationKind } from './recipients';

/** A page a notification leads to, where it can be acted on. */
export type NotificationPage = 'plan' | 'household' | 'approvals';

/** Each kind's page: every kind names one, so a new kind can't be left to lead nowhere. */
const pages: Record<NotificationKind, NotificationPage> = {
  'plan.drafted': 'plan',
  'plan.published': 'plan',
  'plan.changed': 'plan',
  'swap.proposed': 'plan',
  'swap.accepted': 'plan',
  'swap.declined': 'plan',
  'swap.closed': 'plan',
  'membership.ended': 'household',
  'head.named': 'household',
  'guardianship.ended': 'household',
  'member.came-of-age': 'household',
  'head.proposed': 'household',
  'deletion.started': 'household',
  'deletion.restored': 'household',
  'completion.waiting': 'approvals',
  'reminder.due': 'plan',
  'daily.overview': 'plan',
};

/**
 * The page a notification of `kind` leads to, from its list and its push alike (ADR-0014 §6,
 * clarification): the household's page for one about its members or its heads, where its members
 * are, a named or proposed head is asked whether they take it on (ADR-0010 §3) and a head whether
 * the household is deleted (ADR-0012 §6); the page where heads approve what children did (ADR-0006
 * §4) for that; the plan for the others.
 */
export function leadsTo(kind: NotificationKind): NotificationPage {
  return pages[kind];
}
