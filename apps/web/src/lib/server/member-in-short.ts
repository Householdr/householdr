import type { HouseholdMember } from '@householdr/application';
import { daysUntil } from './recovery-wait.js';

/**
 * What a line about a member shows (`memberDetail`), in a row and on their page, and nothing else of
 * what the use case knows (SEC-11).
 */
export const memberInShort = (
  { name, role, account, headProposal, invitable, invitationExpiresAt }: HouseholdMember,
  now: Temporal.Instant,
) => ({
  name,
  role,
  email: account?.email ?? null,
  askedAsHead: headProposal !== null,
  invitable,
  invitationDaysLeft: invitationExpiresAt && daysUntil(now, invitationExpiresAt),
});
