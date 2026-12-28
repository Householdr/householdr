/** How the app looks: as the device's own setting says, or always light or dark (ADR-0011 §3). */
export const themes = ['system', 'light', 'dark'] as const;
export type Theme = (typeof themes)[number];

/** `value` as a theme, if it is one. */
export const themeFrom = (value: unknown): Theme | undefined =>
  themes.find((theme) => theme === value);
