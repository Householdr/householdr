import { signed } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';

/**
 * A balance or its change of `whole` points in words, with its sign as `locale` writes it, such as
 * "-80 points" (ADR-0002 §6, clarification; UI-22).
 */
export function balancePoints(whole: number, locale: string) {
  return m['balances.points']({ count: whole, points: signed(whole, locale) });
}
