import { m } from '#lib/paraglide/messages.js';
import type { Theme } from '#lib/theme.js';

/** What each theme is called where it is chosen (ADR-0011 §3). */
export const themeNames = {
  system: m['theme.system'],
  light: m['theme.light'],
  dark: m['theme.dark'],
} satisfies Record<Theme, () => string>;
