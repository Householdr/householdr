import { describe, expect, it } from 'vitest';
import { swapEffect } from './swap';

// What a swap does to a member's own balance (ADR-0002 §5).

describe('swapEffect', () => {
  it('puts whoever hands something off behind, and whoever takes it on ahead', () => {
    expect(swapEffect({ gives: 30, gets: 0 })).toBe(-30);
    expect(swapEffect({ gives: 0, gets: 45 })).toBe(45);
  });

  it('moves a balance by the difference in a trade', () => {
    expect(swapEffect({ gives: 30, gets: 20 })).toBe(-10);
    expect(swapEffect({ gives: 25, gets: 25 })).toBe(0);
  });
});
