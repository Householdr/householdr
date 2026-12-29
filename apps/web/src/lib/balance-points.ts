import { signed } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';

/**
 * A balance or its change of `whole` points in words, with its sign as `locale` writes it, such as
 * "-80 points" (ADR-0002 §6, clarification; UI-22).
 */
export function balancePoints(whole: number, locale: string) {
  return m['balances.points']({ count: whole, points: signed(whole, locale) });
}

/**
 * A balance of `whole` points with the word for which way it goes, such as "-80 behind" (ADR-0049
 * §5), and "0 points" for one that goes neither way.
 */
export function balanceWords(whole: number, locale: string) {
  if (whole === 0) return balancePoints(whole, locale);
  const points = signed(whole, locale);
  return whole > 0 ? m['balances.ahead']({ points }) : m['balances.behind']({ points });
}
