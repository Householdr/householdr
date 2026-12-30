const french = /^fr\b/;
const digit = /\d/;

/**
 * The day `first`, or the days from it to `last` (epoch milliseconds), as `format` writes them, but with
 * the first of a month as “1er” in French, which Intl writes as “1” (ADR-0008 §6). Every date with the
 * name of its month goes through here.
 */
export function dateText(format: Intl.DateTimeFormat, first: number, last = first): string {
  const range = last !== first;
  if (!french.test(format.resolvedOptions().locale)) {
    return range ? format.formatRange(first, last) : format.format(first);
  }
  const parts = range ? format.formatRangeToParts(first, last) : format.formatToParts(first);
  const named = parts.some(({ type, value }) => type === 'month' && !digit.test(value));
  return parts
    .map(({ type, value }) => (named && type === 'day' && value === '1' ? '1er' : value))
    .join('');
}
