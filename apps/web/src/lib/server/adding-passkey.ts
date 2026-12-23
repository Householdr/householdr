/**
 * The cookie that holds the token of the confirmation to add a passkey (ADR-0028 §3), so that only
 * the browser that gave the factor uses it: for this site only, never on a request another site
 * starts, for the 10 minutes the confirmation is kept.
 */
export const addingPasskeyCookie = {
  name: '__Host-householdr.adding-passkey',
  options: { path: '/', httpOnly: true, secure: true, sameSite: 'strict', maxAge: 10 * 60 },
} as const;
