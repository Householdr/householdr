import { m } from '#lib/paraglide/messages.js';
import type { Role } from '@householdr/application';

/** What a line about a member needs. Only a head is sent more than the role. */
interface MemberInShort {
  role: Role;
  email: string | null;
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
function more({ email, askedAsHead, invitable, invitationDaysLeft }: MemberInShort) {
  if (askedAsHead) return m['member.asked-as-head']();
  if (invitationDaysLeft !== null) return m['member.link-out']({ count: invitationDaysLeft });
  return email ?? (invitable ? m['member.no-account']() : null);
}

/** The one line about a member in a row and on their page (ADR-0049 §1): their role, and `more`. */
export function memberDetail(member: MemberInShort): string {
  const role = roles[member.role]();
  const detail = more(member);
  return detail === null ? role : m['member.detail']({ role, detail });
}
