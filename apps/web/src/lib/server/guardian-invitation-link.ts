import { invitationCookie } from './invitation-link.js';

/** The cookie with the token of a co-guardian's link, kept as a household's is (ADR-0017 §4). */
export const guardianInvitationCookie = {
  name: '__Host-householdr.guardian-invitation',
  options: invitationCookie.options,
} as const;
