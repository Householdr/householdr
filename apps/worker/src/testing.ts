/** What loads or tells anything as an e-mail is opened: nothing may, in any of them (ADR-0014 §6). */
export const tracks = /<img|<script|<link|<iframe|url\(|@import|\ssrc=/i;

/** The links of an e-mail's HTML part, as a mail app reads them. */
export const linksIn = (html: string) =>
  Array.from(html.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g), ([, link = '', text = '']) => ({
    text: unescaped(text),
    link: unescaped(link),
  }));

const characters: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

/** Text of HTML as a mail app shows it. */
export const unescaped = (html: string) =>
  html.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => characters[entity] ?? entity);
