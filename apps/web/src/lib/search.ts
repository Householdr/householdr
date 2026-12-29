/** The id of the search field. */
export const searchId = 'search';

/** The id of how many tasks the search finds, where searching leads. */
export const foundId = 'found';

/** The most characters of a search, in its field and in what is searched for. */
export const searchLength = 100;

const marks = /\p{M}/gu;
const spaces = /\s+/;

/** `text` without capitals and accents, and with straight apostrophes, as most people type it. */
const plain = (text: string) =>
  text.normalize('NFD').replace(marks, '').replaceAll('’', "'").toLowerCase();

/**
 * Whether every word of `search` is somewhere in the texts of one thing, for each thing it is asked
 * about, whatever the capitals and accents of either; always while nothing is typed.
 */
export function searchFor(search: string) {
  const words = plain(search.slice(0, searchLength)).split(spaces);
  return (texts: readonly string[]) => {
    const all = plain(texts.join('\n'));
    return words.every((word) => all.includes(word));
  };
}
