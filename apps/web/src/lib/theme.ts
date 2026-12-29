/** How the app looks: as the device's own setting says, or always light or dark (ADR-0011 §3). */
export const themes = ['system', 'light', 'dark'] as const;
export type Theme = (typeof themes)[number];

/** `value` as a theme, if it is one. */
export const themeFrom = (value: unknown): Theme | undefined =>
  themes.find((theme) => theme === value);

/**
 * When the browser's own bar has the light colour and when the dark one, as media queries for the two
 * `theme-color`s of `app.html`: a chosen theme goes before the device's.
 */
export const barMedia = {
  system: { light: '(prefers-color-scheme: light)', dark: '(prefers-color-scheme: dark)' },
  light: { light: 'all', dark: 'not all' },
  dark: { light: 'not all', dark: 'all' },
} as const satisfies Record<Theme, { light: string; dark: string }>;
