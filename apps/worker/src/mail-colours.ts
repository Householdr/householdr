/**
 * The colours of every e-mail, in light and in dark (ADR-0011 §3, §4). They are the logo's, and meant
 * to be the same as the app's design tokens (`app.css`): change them together. In hex, as mail apps
 * don't read `oklch()` or custom properties.
 */
export const colours = {
  light: {
    page: '#f2f7f9',
    card: '#ffffff',
    name: '#123a5f',
    text: '#10212f',
    muted: '#4c5d6a',
    link: '#136d8a',
    button: '#123a5f',
    'button-text': '#ffffff',
  },
  dark: {
    page: '#0b141a',
    card: '#142027',
    name: '#51c4cb',
    text: '#ecf3f5',
    muted: '#a4b4bb',
    link: '#71cfd9',
    button: '#51c4cb',
    'button-text': '#05202c',
  },
} as const;
