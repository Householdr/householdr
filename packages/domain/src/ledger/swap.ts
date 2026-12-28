/**
 * What accepting a swap changes a member's own balance by, once they do what they then have
 * (ADR-0002 §5): they hand over what costs them `gives` points and take on what costs them `gets`,
 * 0 for nothing in return. What they owe follows the allocation, not the swap, and they are credited
 * for what they do at their own cost (ADR-0001 §5), so handing something off puts them behind and
 * taking it on ahead. Where everyone owes their part of what was done (ADR-0040 §2), a swap also changes
 * what all owe by their part of the difference between how hard the two find the work. That is left
 * out: it would tell how hard the other finds it (ADR-0003 §5).
 */
export function swapEffect({ gives, gets }: { gives: number; gets: number }): number {
  return gets - gives;
}
