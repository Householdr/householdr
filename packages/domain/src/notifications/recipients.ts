import type { Role } from '../permissions/household';

/**
 * What a notification says happened, from the rows of the catalogue the app sends so far (ADR-0014
 * §2): a week's draft is ready for the heads to review, a week's plan is published, a member's plan
 * changed, or a swap is proposed, accepted, declined, or closed as it no longer applies.
 */
export type NotificationKind =
  | 'plan.drafted'
  | 'plan.published'
  | 'plan.changed'
  | 'swap.proposed'
  | 'swap.accepted'
  | 'swap.declined'
  | 'swap.closed';

/** A member of the household, as notifications see them. */
export interface Notifiable {
  id: string;
  role: Role;
  hasAccount: boolean;
}

/** What happened, with what decides whom it is for. */
export type NotificationEvent =
  | { kind: 'plan.drafted' }
  | {
      kind: 'plan.published';
      /** The members with an occurrence in the plan. */
      assigned: ReadonlySet<string>;
    }
  | {
      kind: 'plan.changed';
      /** The members given an occurrence, or whose occurrence a head moved to someone else. */
      changed: ReadonlySet<string>;
    }
  | {
      kind: 'swap.proposed';
      /** The member it is proposed to. */
      to: string;
    }
  | {
      kind: 'swap.accepted' | 'swap.declined' | 'swap.closed';
      /** The member who proposed it. */
      from: string;
    };

/**
 * The members told about `event` (ADR-0014 §2, ADR-0006 §5, clarifications): heads for a draft
 * ready for review, each member with an occurrence in a published plan, each member whose plan
 * changed, the member a swap is proposed to, and the member who proposed it once it is answered or
 * closed.
 * Only members with an account,
 * who can read it, and never `actor`, whose own action it was.
 */
export function recipients(
  event: NotificationEvent,
  members: readonly Notifiable[],
  actor: string | undefined,
): string[] {
  const isFor = (member: Notifiable) => {
    switch (event.kind) {
      case 'plan.drafted':
        return member.role === 'head';
      case 'plan.published':
        return event.assigned.has(member.id);
      case 'plan.changed':
        return event.changed.has(member.id);
      case 'swap.proposed':
        return member.id === event.to;
      case 'swap.accepted':
      case 'swap.declined':
      case 'swap.closed':
        return member.id === event.from;
    }
  };
  return members
    .filter((member) => member.hasAccount && member.id !== actor && isFor(member))
    .map((member) => member.id);
}
