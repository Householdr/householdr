import type { Role } from '../permissions/household';

/**
 * What a notification says happened, from the rows of the catalogue the app sends so far (ADR-0014
 * §2): a week's draft is ready for the heads to review, a week's plan is published, a member's plan
 * changed, a swap is proposed, accepted, declined, or closed as it no longer applies, a member is
 * no longer in the household, as they left or were removed, the household's last head named an
 * adult head as they left, a head proposed an adult as head, a child's profile became an adult's,
 * which ends its guardianship (ADR-0029), a child turned 18 (ADR-0010 §7), a head started deleting
 * the household or restored it (ADR-0012 §6), what a child did waits for a head's approval (ADR-0006
 * §4), fixed tasks of a member's are due soon, or a member has tasks today.
 */
export type NotificationKind =
  | 'plan.drafted'
  | 'plan.published'
  | 'plan.changed'
  | 'swap.proposed'
  | 'swap.accepted'
  | 'swap.declined'
  | 'swap.closed'
  | 'membership.ended'
  | 'head.named'
  | 'guardianship.ended'
  | 'member.came-of-age'
  | 'head.proposed'
  | 'deletion.started'
  | 'deletion.restored'
  | 'completion.waiting'
  | 'reminder.due'
  | 'daily.overview';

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
      /** The members who are their guardians, for a child's profile (ADR-0047 §2). */
      guardians: ReadonlySet<string>;
    }
  | {
      kind: 'swap.accepted' | 'swap.declined' | 'swap.closed';
      /** The member who proposed it. */
      from: string;
    }
  | { kind: 'membership.ended' }
  | { kind: 'deletion.started' | 'deletion.restored' }
  | { kind: 'completion.waiting' }
  | {
      kind: 'head.named';
      /** The adult the household's last head named head as they left. */
      member: string;
    }
  | {
      kind: 'head.proposed';
      /** The adult a head asks to become head. */
      member: string;
    }
  | {
      kind: 'guardianship.ended' | 'member.came-of-age';
      /** The members who were the profile's guardians. */
      guardians: ReadonlySet<string>;
    };

/**
 * Who gets the reminders of a member without an account, and what is offered to them, in their place
 * (ADR-0014 §2, clarification; ADR-0047 §2): their
 * `guardians` in the household who have an account, or its heads who do if there are none. A
 * suspended account counts as one: nothing is sent to it, and nobody else notices.
 */
export function toldInstead(
  members: readonly { id: string; role: Role; hasAccount: boolean }[],
  guardians: ReadonlySet<string>,
): string[] {
  const reachable = members.filter(({ hasAccount }) => hasAccount);
  const theirs = reachable.filter(({ id }) => guardians.has(id));
  return (theirs.length > 0 ? theirs : reachable.filter(({ role }) => role === 'head')).map(
    ({ id }) => id,
  );
}

/**
 * The members told about `event` (ADR-0014 §2, ADR-0006 §5, clarifications): heads for a draft
 * ready for review, each member with an occurrence in a published plan, each member whose plan
 * changed, the member a swap is proposed to, or whoever is told in the place of one without an account
 * (`toldInstead`, ADR-0047 §2), the member who proposed it once it is answered or
 * closed, heads for a member no longer in the household, its deletion or what waits for approval, the
 * adult named or proposed as head, and the guardians of a child's profile that became an adult's,
 * with the heads if it did by turning 18. Only members with an account, who can read it, and never
 * `actor`, whose own action it was: a head who removed the member, or started the deletion.
 */
export function recipients(
  event: NotificationEvent,
  members: readonly Notifiable[],
  actor: string | undefined,
): string[] {
  /** Who can answer the swap of `offer`. */
  const askedOf = (offer: Extract<NotificationEvent, { kind: 'swap.proposed' }>) => {
    const to = members.find(({ id }) => id === offer.to);
    if (!to) return [];
    return to.hasAccount ? [to.id] : toldInstead(members, offer.guardians);
  };
  const isFor = (member: Notifiable) => {
    switch (event.kind) {
      case 'plan.drafted':
      case 'membership.ended':
      case 'deletion.started':
      case 'deletion.restored':
      case 'completion.waiting':
        return member.role === 'head';
      case 'plan.published':
        return event.assigned.has(member.id);
      case 'plan.changed':
        return event.changed.has(member.id);
      case 'swap.proposed':
        return askedOf(event).includes(member.id);
      case 'swap.accepted':
      case 'swap.declined':
      case 'swap.closed':
        return member.id === event.from;
      case 'head.named':
      case 'head.proposed':
        return member.id === event.member;
      case 'guardianship.ended':
        return event.guardians.has(member.id);
      case 'member.came-of-age':
        return member.role === 'head' || event.guardians.has(member.id);
    }
  };
  return members
    .filter((member) => member.hasAccount && member.id !== actor && isFor(member))
    .map((member) => member.id);
}
