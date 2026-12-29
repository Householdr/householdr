import { m } from '#lib/paraglide/messages.js';
import type { Role } from '@householdr/application';

/** What a line about a member needs. Only a head is sent more than the role. */
interface MemberInShort {
  role: Role;
  account: { name: string; email: string } | null;
  askedAsHead: boolean;
  invitable: boolean;
  invitationDaysLeft: number | null;
}

/** A role in words. */
const roles: Record<Role, () => string> = {
  head: m['household.head'],
  adult: m['household.adult'],
  child: m['household.child'],
};

/** What waits for the member's answer, who joined as them, or that nobody did yet, if anything. */
function more({ account, askedAsHead, invitable, invitationDaysLeft }: MemberInShort) {
  if (askedAsHead) return m['member.asked-as-head']();
  if (invitationDaysLeft !== null) return m['member.link-out']({ count: invitationDaysLeft });
  return account?.email ?? (invitable ? m['member.no-account']() : null);
}

const line = ({ role }: MemberInShort, detail: string | null) =>
  detail === null ? roles[role]() : m['member.detail']({ role: roles[role](), detail });

/**
 * The line on a member's page: their role, and who joined as them, by name and address, so that a head
 * notices the wrong person (ADR-0010 §5). Without an account, the same as in their row.
 */
export const memberIntro = (member: MemberInShort): string =>
  line(member, member.account ? m['household.joined-as'](member.account) : more(member));

/**
 * The line in a member's row (ADR-0049 §1), which leaves the name of their account to their page. A
 * member without a page for the reader, such as another head, has it in the row.
 */
export const memberRow = (member: MemberInShort & { openable: boolean }): string =>
  member.openable ? line(member, more(member)) : memberIntro(member);
