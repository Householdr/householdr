/**
 * The cookie that holds the token of a link to confirm a new address, once it has left the address
 * bar (ADR-0017 §4): for this site only, for the 30 minutes the link works.
 */
export const emailChangeCookie = {
  name: '__Host-householdr.email-change',
  options: { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 30 * 60 },
} as const;
