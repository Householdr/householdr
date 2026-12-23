/**
 * The cookie that holds the token of the confirmation to add a passkey (ADR-0028 §3), so that only
 * the browser that gave the factor uses it (ADR-0017 §4): for this site only, for the 10 minutes the
 * confirmation is kept.
 */
export const addingPasskeyCookie = {
  name: '__Host-householdr.adding-passkey',
  options: { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 10 * 60 },
} as const;
