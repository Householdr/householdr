/**
 * The cookie that holds the token of a link to stop taking an account over, once it has left the
 * address bar (ADR-0017 §4): for this site only, for the hour it takes to press the button.
 */
export const stopTakeOverCookie = {
  name: '__Host-householdr.stop-take-over',
  options: { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 60 * 60 },
} as const;
