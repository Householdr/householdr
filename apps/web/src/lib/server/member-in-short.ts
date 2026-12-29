import type { HouseholdMember } from '@householdr/application';
import { daysUntil } from './recovery-wait.js';

/**
 * What a line about a member shows (`memberRow`, `memberIntro`), and nothing else of
 * what the use case knows (SEC-11).
 */
export const memberInShort = (
  { name, role, account, headProposal, invitable, invitationExpiresAt }: HouseholdMember,
  now: Temporal.Instant,
) => ({
  name,
  role,
  account: account && { name: account.name, email: account.email },
  askedAsHead: headProposal !== null,
  invitable,
  invitationDaysLeft: invitationExpiresAt && daysUntil(now, invitationExpiresAt),
});
