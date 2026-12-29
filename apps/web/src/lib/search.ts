/** The id of the search field. */
export const searchId = 'search';

/** The id of how many tasks the search finds, where searching leads. */
export const foundId = 'found';

const marks = /\p{M}/gu;
const spaces = /\s+/;

/** `text` without capitals and accents, and with straight apostrophes, as most people type it. */
const plain = (text: string) =>
  text.normalize('NFD').replace(marks, '').replaceAll('’', "'").toLowerCase();

/**
 * Whether every word of `search` is somewhere in `texts`, whatever the capitals and accents of
 * either; always while nothing is typed.
 */
export function matches(search: string, texts: readonly string[]) {
  const all = plain(texts.join('\n'));
  return plain(search)
    .split(spaces)
    .every((word) => all.includes(word));
}
