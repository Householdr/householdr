import type { RequestEvent } from '@sveltejs/kit';
import { themeFrom, type Theme } from '#lib/theme.js';

/**
 * The cookie that holds the light or dark theme someone chose for this browser, for a year
 * (ADR-0011 §3, ADR-0012 §1). Without it, the app follows the device.
 */
const themeCookie = {
  name: '__Host-householdr.theme',
  options: { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 365 * 24 * 60 * 60 },
} as const;

/** The theme this browser's pages are in; the device's own unless someone chose one. */
export function themeOf(cookies: RequestEvent['cookies']): Theme {
  return themeFrom(cookies.get(themeCookie.name)) ?? 'system';
}

/** Keeps `theme` for this browser; following the device keeps nothing. */
export function keepTheme(cookies: RequestEvent['cookies'], theme: Theme) {
  if (theme === 'system') cookies.delete(themeCookie.name, themeCookie.options);
  else cookies.set(themeCookie.name, theme, themeCookie.options);
}
