/**
 * What accepting a swap changes a member's own balance by, once they do what they then have
 * (ADR-0002 §5): they hand over what costs them `gives` points and take on what costs them `gets`,
 * 0 for nothing in return. What they owe follows the allocation, not the swap, and they are credited
 * for what they do at their own cost (ADR-0001 §5), so handing something off puts them behind and
 * taking it on ahead.
 */
export function swapEffect({ gives, gets }: { gives: number; gets: number }): number {
  return gets - gives;
}
