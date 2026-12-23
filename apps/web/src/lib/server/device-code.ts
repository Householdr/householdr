/**
 * The cookie that holds the code of the device to approve once it has left the address bar
 * (ADR-0017 §4): for this site only, for the 10 minutes a code works at most (ADR-0010 §4).
 */
export const deviceCodeCookie = {
  name: '__Host-householdr.device-code',
  options: { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 10 * 60 },
} as const;
