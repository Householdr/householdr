const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const space = /\s+/;

/**
 * The initials of `name` for its avatar (ADR-0048 §2): of its first and last word, or of its only one,
 * in capitals. Whole characters, so an accent or an emoji stays in one piece.
 */
export function initialsOf(name: string, locale: string) {
  const words = name.split(space).filter((word) => word !== '');
  const first = (word: string) => letters.segment(word)[Symbol.iterator]().next().value?.segment;
  return [words[0], words.length > 1 ? words.at(-1) : undefined]
    .map((word) => (word ? (first(word) ?? '') : ''))
    .join('')
    .toLocaleUpperCase(locale);
}
