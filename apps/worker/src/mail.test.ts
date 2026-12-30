import { describe, expect, it } from 'vitest';
import { mail, type Block } from './mail';
import { colours } from './mail-colours';
import { linksIn, tracks, unescaped } from './testing';

const link = 'https://householdr.example.org/sign-up/a-token?x=1&y=2';
const blocks: Block[] = [
  'Someone started an account.',
  { list: ['Dishes', 'Bins'] },
  { text: 'Confirm', link },
  { text: 'See more', link: 'https://householdr.example.org/more' },
  'It works for 24 hours.',
];
const footer: Block[] = [
  'You chose e-mail.',
  { text: 'Stop these e-mails', link: 'https://householdr.example.org/unsubscribe/a-token' },
];

/** The texts of the HTML part's body, in order, the first of them hidden: `<` only opens a tag there. */
const shown = (html: string) =>
  Array.from(html.slice(html.indexOf('<body')).matchAll(/>([^<>]+)</g), ([, text = '']) =>
    unescaped(text).trim(),
  ).filter(Boolean);

describe('every e-mail (ADR-0014 §6)', () => {
  const { text, html } = mail('robin@example.org', 'Confirm it', blocks, 'en', footer);

  it('has a plain-text part with all of it, links in full', () => {
    expect(text).toBe(
      [
        'Someone started an account.',
        '- Dishes\n- Bins',
        `Confirm:\n${link}`,
        'See more:\nhttps://householdr.example.org/more',
        'It works for 24 hours.',
        'You chose e-mail.',
        'Stop these e-mails:\nhttps://householdr.example.org/unsubscribe/a-token',
      ].join('\n\n'),
    );
  });

  it('ends a link’s text there as its language does', () => {
    const [confirm] = blocks.slice(2);
    if (confirm)
      expect(mail('robin@example.org', 'x', [confirm], 'fr').text).toBe(`Confirm\u202F:\n${link}`);
  });

  it('says the same in HTML, under the app’s name and the subject', () => {
    expect(shown(html)).toEqual([
      'Someone started an account.',
      'Householdr',
      'Confirm it',
      'Someone started an account.',
      'Dishes',
      'Bins',
      'Confirm',
      'See more',
      'It works for 24 hours.',
      'You chose e-mail.',
      'Stop these e-mails',
    ]);
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it('writes the button’s address below it when nobody can turn the e-mail off', () => {
    const needed = mail('robin@example.org', 'Confirm it', blocks, 'en').html;
    expect(shown(needed)).toEqual([
      'Someone started an account.',
      'Householdr',
      'Confirm it',
      'Someone started an account.',
      'Dishes',
      'Bins',
      'Confirm',
      'If the button doesn’t work, use this link:',
      link,
      'See more',
      'It works for 24 hours.',
    ]);
    expect(linksIn(needed)).toContainEqual({ text: link, link });
  });

  it('has each link once in one with a footer, and no button without a link', () => {
    expect(linksIn(html)).toEqual([
      { text: 'Confirm', link },
      { text: 'See more', link: 'https://householdr.example.org/more' },
      {
        text: 'Stop these e-mails',
        link: 'https://householdr.example.org/unsubscribe/a-token',
      },
    ]);
    const plain = mail('robin@example.org', 'Done', ['It was done.'], 'en').html;
    expect(shown(plain)).toEqual(['It was done.', 'Householdr', 'Done', 'It was done.']);
  });

  it('writes the address of someone to write to without what makes it a link', () => {
    const contact = 'mailto:help%2Bus@example.org?subject=Hi';
    const ask = mail('robin@example.org', 'Done', [{ text: 'Ask', link: contact }], 'en').html;
    expect(linksIn(ask)).toEqual([
      { text: 'Ask', link: contact },
      { text: 'help+us@example.org', link: contact },
    ]);
  });

  it('names its language on what webmail keeps too, and writes the layout’s words in it', () => {
    const dutch = mail('robin@example.org', 'Bevestig', blocks, 'nl').html;
    expect(dutch).toContain('<html lang="nl"');
    expect(dutch).toMatch(/<table role="presentation" lang="nl"/);
    expect(dutch).toContain('Werkt de knop niet?');
  });

  it('loads nothing, and has only tables that are layout', () => {
    expect(html).not.toMatch(tracks);
    expect(html).not.toMatch(/<table(?! role="presentation")/);
  });

  it('stays far below the 102 kB at which Gmail cuts an e-mail off', () => {
    expect(Buffer.byteLength(html)).toBeLessThan(10_000);
  });

  it.each([
    '</p></td></table><script>alert(1)</script>',
    '"><img src=x onerror=alert(1)>',
    "' style='position:fixed",
    '<!--[if mso]>',
    '--></style></title><h1>Hi',
    '&lt;b&gt; &amp;amp; &#60;i&#62;',
    '<a href="https://evil.example.org">Dishes</a>',
  ])('shows %s as it was typed, wherever it stands', (typed) => {
    const nasty = mail(
      'robin@example.org',
      typed,
      [typed, { list: [typed] }, { text: typed, link }, { text: typed, link: typed }],
      'en',
      [typed, { text: typed, link }],
    ).html;
    const plain = mail(
      'robin@example.org',
      'x',
      ['x', { list: ['x'] }, { text: 'x', link }, { text: 'x', link: 'x' }],
      'en',
      ['x', { text: 'x', link }],
    ).html;
    const tags = (html: string) => (html.match(/<[^>]*>/g) ?? []).map((tag) => tag.slice(0, 8));
    // Not one tag more, and the text comes back whole, the hidden one too.
    expect(tags(nasty)).toEqual(tags(plain));
    expect(shown(nasty).filter((line) => line === typed)).toHaveLength(8);
    expect(linksIn(nasty)).toContainEqual({ text: typed, link: typed });
  });

  it.each([
    ['Ash\r\nLane\tand\u0000more\u2028here', 'Ash Lane and more here'],
    ['\u202eAsh\u2066 Lane\u200f\u061c', 'Ash Lane'],
    ['שלום', 'שלום'],
    ['نظافة', 'نظافة'],
    // What joins letters and emoji stays.
    ['می\u200cخواهم 👨\u200d👩\u200d👧', 'می\u200cخواهم 👨\u200d👩\u200d👧'],
  ])('shows a name on one line and in its own direction, in both parts: %j', (typed, clean) => {
    const { subject, text, html } = mail(
      'robin@example.org',
      typed,
      [typed, { list: [typed] }, { text: typed, link }],
      'en',
      [typed],
    );
    expect(subject).toBe(clean);
    expect(text).toBe([clean, `- ${clean}`, `${clean}:\n${link}`, clean].join('\n\n'));
    expect(shown(html).filter((line) => line === clean)).toHaveLength(6);
    expect(html).toContain(`<title>${clean}</title>`);
  });
});

/** A colour's relative luminance (WCAG 2.2). */
function luminance(hex: string) {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe.each(Object.entries(colours))('the colours in %s (ADR-0011 §4)', (_, theme) => {
  it.each([
    ['text', 'card'],
    ['muted', 'card'],
    ['link', 'card'],
    ['name', 'page'],
    ['text', 'page'],
    ['muted', 'page'],
    ['link', 'page'],
    ['button-text', 'button'],
  ] as const)('%s on %s has a contrast of 4.5 or more', (text, background) => {
    const [dark = 0, light = 0] = [luminance(theme[text]), luminance(theme[background])].sort(
      (a, b) => a - b,
    );
    expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});
