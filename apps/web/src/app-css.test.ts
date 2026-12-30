import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The design tokens meet the contrast of ADR-0011 §4 in every theme, checked on the tokens
// themselves (§8): 4.5:1 for text, 3:1 for the borders of controls and the focus ring.

const css = readFileSync(new URL('app.css', import.meta.url), 'utf8');

/** The custom properties set in the first rule that opens with `opening` in the stylesheet. */
function tokensIn(opening: string): Record<string, string> {
  const start = css.indexOf(opening);
  if (start < 0) throw new Error(`No ${opening} in app.css.`);
  const [body = ''] = css.slice(start + opening.length).split('}');
  return Object.fromEntries(
    Array.from(body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g), ([, name = '', value = '']) => [
      name,
      value.trim(),
    ]),
  );
}

const light = tokensIn(':root {');
const dark = { ...light, ...tokensIn(':root {\n  @variant dark {') };
const more = tokensIn('@media (prefers-contrast: more) {\n  :root {');
const themes = {
  light,
  dark,
  'light, more contrast': { ...light, ...more },
  'dark, more contrast': { ...dark, ...more },
};

/** A token's colour as an OKLCH triple, following `var()` references within the theme. */
function oklch(theme: Record<string, string>, token: string): [number, number, number] {
  const value = theme[token];
  if (!value) throw new Error(`No ${token}.`);
  const reference = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  if (reference) return oklch(theme, reference);
  const parts = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value);
  if (!parts) throw new Error(`${token} is not an opaque oklch() colour: ${value}`);
  return [Number(parts[1]), Number(parts[2]), Number(parts[3])];
}

/** An OKLCH colour in linear sRGB, clipped to its gamut. */
function linear([l, c, h]: [number, number, number]): [number, number, number] {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const lms = [
    l + 0.3963377774 * a + 0.2158037573 * b,
    l - 0.1055613458 * a - 0.0638541728 * b,
    l - 0.0894841775 * a - 1.291485548 * b,
  ].map((x) => x ** 3) as [number, number, number];
  const [x, y, z] = lms;
  const rgb = [
    4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
    -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
    -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
  ].map((channel) => Math.min(Math.max(channel, 0), 1));
  return rgb as [number, number, number];
}

/** WCAG relative luminance of a colour in linear sRGB. */
const luminance = ([r, g, b]: [number, number, number]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

const encoded = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const decoded = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** `front` at `alpha` over `back`, mixed as browsers do, in encoded sRGB. */
const over = (front: [number, number, number], back: [number, number, number], alpha: number) =>
  front.map((v, i) => decoded(alpha * encoded(v) + (1 - alpha) * encoded(back[i] ?? 0))) as [
    number,
    number,
    number,
  ];

/** The contrast of `front` on `back`, or on a colour at an opacity over `back` when given. */
function contrast(
  theme: Record<string, string>,
  front: string,
  back: string,
  tint?: [colour: string, alpha: number],
) {
  const fore = linear(oklch(theme, front));
  const behind = linear(oklch(theme, back));
  const [lighter, darker] = [
    luminance(fore),
    luminance(tint ? over(linear(oklch(theme, tint[0])), behind, tint[1]) : behind),
  ].sort((p, q) => q - p) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
}

const text: [string, string][] = [
  ['--foreground', '--background'],
  ['--card-foreground', '--card'],
  ['--popover-foreground', '--popover'],
  ['--primary-foreground', '--primary'],
  ['--secondary-foreground', '--secondary'],
  ['--muted-foreground', '--background'],
  ['--muted-foreground', '--card'],
  ['--muted-foreground', '--muted'],
  ['--accent-foreground', '--accent'],
  ['--link', '--background'],
  ['--link', '--card'],
  ['--link', '--muted'],
  ['--destructive', '--background'],
  ['--destructive', '--card'],
  ['--destructive-foreground', '--destructive'],
];
/** How much of its colour a destructive button keeps while hovered: a class in components/ui/button. */
const hovered = 0.85;
const controls: [string, string][] = [
  ['--input', '--background'],
  ['--input', '--card'],
  ['--ring', '--background'],
  ['--ring', '--card'],
  // What is filled of a balance's bar, on the rest of it (ADR-0049 §5).
  ['--ring', '--muted'],
  // The bars of planned time (ADR-0052 §1).
  ['--planned', '--card'],
];

describe('the design tokens (ADR-0011 §4)', () => {
  for (const [name, theme] of Object.entries(themes)) {
    it(`give text 4.5:1 in ${name}`, () => {
      for (const [front, back] of text) {
        expect(contrast(theme, front, back), `${front} on ${back}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const back of ['--card', '--background']) {
        expect(
          contrast(theme, '--destructive-foreground', back, ['--destructive', hovered]),
          `a hovered destructive button on ${back}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    });

    it(`give the borders of controls and the focus ring 3:1 in ${name}`, () => {
      for (const [front, back] of controls) {
        expect(contrast(theme, front, back), `${front} on ${back}`).toBeGreaterThanOrEqual(3);
      }
    });
  }

  it('tell what is done from the rest of a bar with 3:1 (ADR-0052 §1)', () => {
    // With more contrast, the rest is an outline instead (`DoneBar`).
    for (const theme of [light, dark]) {
      expect(contrast(theme, '--ring', '--border')).toBeGreaterThanOrEqual(3);
    }
  });

  it('have the browser draw its own controls, such as a date’s picker button, in the same theme', () => {
    // The dark tokens follow the system's setting, or someone's own choice (§3), so the browser's own
    // drawing has to as well.
    // In the first `:root` rule, which holds in every theme, not one of a media query.
    const everywhere = /:root\s*{([^}]*)}/.exec(css)?.[1];
    expect(everywhere).toMatch(/color-scheme\s*:\s*light dark\s*;/);
    expect(css).toContain(":root[data-theme='light'] {\n  color-scheme: light;\n}");
    // Paper stays light.
    expect(css).toContain(
      "@media not print {\n  :root[data-theme='dark'] {\n    color-scheme: dark;\n  }\n}",
    );
  });

  it('give the browser’s own bar, and the plain error page, the page’s colours (ADR-0048 §1)', () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const hex = (theme: Record<string, string>) =>
      `#${linear(oklch(theme, '--background'))
        .map((v) =>
          Math.round(encoded(v) * 255)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')}`;
    const bars = [...read('app.html').matchAll(/name="theme-color" content="(#\w+)"/g)];
    expect(bars.map(([, colour]) => colour)).toEqual([hex(light), hex(dark)]);
    expect(JSON.parse(read('../static/manifest.webmanifest'))).toMatchObject({
      background_color: hex(light),
      theme_color: hex(light),
    });
    const [ofLight = '', ofDark = ''] = read('../static/error.css').split('@media');
    for (const [theme, rules] of [
      [light, ofLight],
      [dark, ofDark],
    ] as const) {
      for (const token of [
        ...['--background', '--foreground', '--card', '--border'],
        ...['--primary', '--primary-foreground', '--ring'],
      ]) {
        expect(rules).toContain(`${token}: ${theme[token] ?? ''};`);
      }
    }
  });

  it('reads each theme’s own tokens', () => {
    expect(dark['--background']).not.toBe(light['--background']);
    expect(more['--input']).toBe('var(--foreground)');
  });

  it('measures contrast the way WCAG does', () => {
    const blackOnWhite = { '--a': 'oklch(0 0 0)', '--b': 'oklch(1 0 0)' };
    expect(contrast(blackOnWhite, '--a', '--b')).toBeCloseTo(21, 1);
    expect(contrast(blackOnWhite, '--b', '--b')).toBeCloseTo(1, 5);
  });
});
