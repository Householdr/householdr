import type { Mail } from '@householdr/application';
import { m } from './lib/paraglide/messages.js';
import type { Locale } from './lib/paraglide/runtime.js';
import { colours } from './mail-colours';

/** A part of an e-mail: a paragraph, a paragraph that is a link, or a list. */
export type Block = string | { text: string; link: string } | { list: string[] };

/**
 * An e-mail as plain text and as accessible HTML (ADR-0014 §6), both from the same `blocks` and
 * `footer`: why it came and how to stop it, where that can be chosen. Every e-mail is made here, so
 * all look the same, and every inserted value is tidied and escaped the same way (ADR-0017 §3). No images,
 * scripts, web fonts or tracking: the name on top is text, which shows in every mail app.
 */
export function mail(
  to: string,
  subject: string,
  blocks: Block[],
  locale: Locale,
  footer: Block[] = [],
): Mail {
  const [title, body, foot] = [tidy(subject), blocks.map(tidied), footer.map(tidied)];
  return {
    to,
    subject: title,
    text: [...body, ...foot].map((block) => asText(block, locale)).join('\n\n'),
    html: page(title, body, locale, foot),
  };
}

/**
 * Text on one line, without the marks that set a direction: a name's own letters say which way it
 * reads, and the sentence around it keeps its own.
 */
const tidy = (text: string) =>
  text.replace(/\p{Bidi_Control}/gu, '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ');

function tidied(block: Block): Block {
  if (typeof block === 'string') return tidy(block);
  if ('list' in block) return { list: block.list.map(tidy) };
  return { ...block, text: tidy(block.text) };
}

function asText(block: Block, locale: Locale) {
  if (typeof block === 'string') return block;
  if ('list' in block) return block.list.map((item) => `- ${item}`).join('\n');
  return `${m['email.link-in-text']({ text: block.text }, { locale })}\n${block.link}`;
}

type Colour = keyof (typeof colours)['light'];

/**
 * The attributes that give an element its `colour`, and maybe a `background`: light in its own style,
 * as some mail apps read no other, and dark by the class that `darkRules` has a rule for.
 */
function painted(style: string, { colour, background }: { colour?: Colour; background?: Colour }) {
  const names = [colour && `${colour}-colour`, background && `${background}-background`];
  const styles = [
    style,
    colour && `color:${colours.light[colour]}`,
    background && `background-color:${colours.light[background]}`,
  ];
  // Outlook on Windows wants a background as an attribute too.
  const old = background ? ` bgcolor="${colours.light[background]}"` : '';
  return `class="${names.filter(Boolean).join(' ')}"${old} style="${styles.filter(Boolean).join(';')}"`;
}

const darkRules = (Object.entries(colours.dark) as [Colour, string][])
  .flatMap(([name, value]) => [
    `.${name}-colour{color:${value}!important}`,
    `.${name}-background{background-color:${value}!important}`,
  ])
  .join('');

const font = "font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif";
/** A long name or address breaks anywhere, rather than making the e-mail wider than a phone. */
const breaks = 'overflow-wrap:anywhere;word-break:break-word';
const bodyText = `margin:0 0 16px;font-size:16px;line-height:24px;${breaks}`;
const smallText = `margin:0 0 8px;font-size:14px;line-height:20px;${breaks}`;

/**
 * The one layout: the app's name, a card with the subject as its heading and the `blocks`, and the
 * `footer` below the card. Tables, since Outlook on Windows reads no other width or padding. The
 * language and direction are repeated inside, as webmail drops the `html` element.
 */
function page(subject: string, blocks: Block[], locale: Locale, footer: Block[]) {
  const lang = escape(locale);
  const [first] = blocks;
  const action = blocks.find((block) => typeof block === 'object' && 'link' in block);
  // An e-mail someone can turn off has a footer, and its button only opens a page of the app. The
  // others' links can hold a token, or lead out of the app: their address stands below in words.
  const inWords = footer.length > 0 ? null : m['email.link-in-words']({}, { locale });
  return [
    '<!doctype html>',
    `<html lang="${lang}" dir="ltr">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width">',
    '<meta name="color-scheme" content="light dark">',
    `<title>${escape(subject)}</title>`,
    `<style>:root{color-scheme:light dark}@media (prefers-color-scheme:dark){${darkRules}}</style>`,
    '</head>',
    `<body ${painted('margin:0;padding:0', { background: 'page' })}>`,
    // What a mailbox shows beside the subject, which would be the name and the subject again.
    ...(typeof first === 'string'
      ? [`<div aria-hidden="true" style="display:none;mso-hide:all">${escape(first)}</div>`]
      : []),
    `<table role="presentation" lang="${lang}" dir="ltr" width="100%" cellpadding="0" cellspacing="0" border="0" ${painted(font, { colour: 'text', background: 'page' })}>`,
    '<tr><td align="center" style="padding:24px 12px">',
    '<!--[if mso]><table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">',
    '<tr><td align="left" style="padding:0 12px 16px">',
    `<p ${painted(`margin:0;font-size:22px;line-height:28px;font-weight:700;${font};${breaks}`, { colour: 'name' })}>Householdr</p>`,
    '</td></tr>',
    `<tr><td align="left" ${painted(`padding:24px 24px 8px;border-radius:12px;${font}`, { colour: 'text', background: 'card' })}>`,
    `<h1 ${painted(`margin:0 0 16px;font-size:20px;line-height:28px;font-weight:700;${breaks}`, { colour: 'text' })}>${escape(subject)}</h1>`,
    ...blocks.map((block) => (block === action ? button(block, inWords) : asHtml(block, bodyText))),
    '</td></tr>',
    ...(footer.length > 0
      ? [
          `<tr><td align="left" ${painted(`padding:16px 24px 0;${font}`, { colour: 'muted' })}>`,
          ...footer.map((block) => asHtml(block, smallText)),
          '</td></tr>',
        ]
      : []),
    '</table>',
    '<!--[if mso]></td></tr></table><![endif]-->',
    '</td></tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('\n');
}

function asHtml(block: Block, style: string) {
  if (typeof block === 'string') return `<p style="${style}">${escape(block)}</p>`;
  if ('list' in block) {
    const items = block.list.map(
      (item) => `<li style="margin:0 0 8px;${breaks}">${escape(item)}</li>`,
    );
    return `<ul style="${style};padding:0 0 0 24px">${items.join('')}</ul>`;
  }
  return `<p style="${style}">${anchor(block)}</p>`;
}

const anchor = ({ text, link }: { text: string; link: string }) =>
  `<a href="${escape(link)}" ${painted('text-decoration:underline', { colour: 'link' })}>${escape(text)}</a>`;

/**
 * What the e-mail asks to do: a button. With `inWords`, its address is below, after those words, for
 * whoever can't use it.
 */
function button({ text, link }: { text: string; link: string }, inWords: string | null) {
  return [
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px"><tr>',
    `<td align="center" ${painted('border-radius:8px;mso-padding-alt:12px 24px', { background: 'button' })}>`,
    `<a href="${escape(link)}" ${painted(`display:inline-block;padding:12px 24px;font-size:16px;line-height:24px;font-weight:700;text-decoration:none;${font};${breaks}`, { colour: 'button-text' })}>${escape(text)}</a>`,
    '</td></tr></table>',
    ...(inWords === null
      ? []
      : [
          `<p ${painted(`${smallText};margin-bottom:16px`, { colour: 'muted' })}>${escape(inWords)}<br>${anchor({ text: addressOf(link) ?? link, link })}</p>`,
        ]),
  ].join('\n');
}

/** The address or addresses of a `mailto:` link, or null if it is another. */
export function addressOf(link: string): string | null {
  const url = new URL(link);
  return url.protocol === 'mailto:' ? decodeURIComponent(url.pathname) : null;
}

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Text as it may stand in HTML, in an element or an attribute. */
function escape(text: string) {
  return text.replace(/[&<>"']/g, (character) => entities[character] ?? character);
}
