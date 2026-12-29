/**
 * The colours of every e-mail, in light and in dark (ADR-0011 §3, §4). They follow the app's design
 * tokens, in hex, as mail apps don't read `oklch()` or custom properties.
 */
export const colours = {
  light: {
    page: '#f3f6f8',
    card: '#ffffff',
    name: '#133a61',
    text: '#14212b',
    muted: '#4a5a66',
    link: '#1a6c88',
    button: '#133a61',
    'button-text': '#ffffff',
  },
  dark: {
    page: '#0d161c',
    card: '#17232b',
    name: '#4cc3ca',
    text: '#edf2f5',
    muted: '#a9b8c2',
    link: '#4cc3ca',
    button: '#4cc3ca',
    'button-text': '#06202b',
  },
} as const;
