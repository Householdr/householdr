import { describe, expect, it } from 'vitest';
import { filledBar, fullBar } from './balance-scale';

describe('the bars of the balances (ADR-0049 §5)', () => {
  it('are full at the largest balance, ahead or behind', () => {
    expect(fullBar([-64, 146, -17, -65])).toBe(146);
    expect(fullBar([90, -150, 60])).toBe(150);
  });

  it('are full at 60 points at least, so a small difference looks small', () => {
    expect(fullBar([12, -12])).toBe(60);
    expect(fullBar([60, -60])).toBe(60);
    expect(fullBar([61, -61])).toBe(61);
    expect(fullBar([0, 0])).toBe(60);
    expect(fullBar([])).toBe(60);
  });

  it('go on from the middle for ahead, and back from it for behind', () => {
    expect(filledBar(30, 60)).toEqual({ x: 100, width: 50 });
    expect(filledBar(-30, 60)).toEqual({ x: 50, width: 50 });
    expect(filledBar(120, 120)).toEqual({ x: 100, width: 100 });
    expect(filledBar(-120, 120)).toEqual({ x: 0, width: 100 });
  });

  it('are empty at 0', () => {
    expect(filledBar(0, 60)).toEqual({ x: 100, width: 0 });
  });
});
