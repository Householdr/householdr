const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const space = /\s+/;
const shown = /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

/**
 * The initials of `name` for its avatar (ADR-0048 §2): of its first and last word, or of its only one,
 * in capitals. A letter, a digit or an emoji, not a bracket or quote before it, and whole, so an accent
 * or a family stays in one piece.
 */
export function initialsOf(name: string, locale: string) {
  const words = name.split(space).filter((word) => shown.test(word));
  const first = (word: string) =>
    [...letters.segment(word)].find(({ segment }) => shown.test(segment))?.segment;
  return [words[0], words.length > 1 ? words.at(-1) : undefined]
    .map((word) => (word ? (first(word) ?? '') : ''))
    .join('')
    .toLocaleUpperCase(locale);
}
