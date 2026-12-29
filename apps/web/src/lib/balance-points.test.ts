import { describe, expect, it } from 'vitest';
import { balancePoints, balanceWords } from './balance-points';

describe('a balance in words', () => {
  it('is a number of points with its sign (ADR-0002 §6)', () => {
    expect([12, 1, 0, -30].map((points) => balancePoints(points, 'en'))).toEqual([
      '+12 points',
      '+1 point',
      '0 points',
      '-30 points',
    ]);
  });

  it('says which way it goes, if either (ADR-0049 §5)', () => {
    expect([146, 0, -64].map((points) => balanceWords(points, 'en'))).toEqual([
      '+146 ahead',
      '0 points',
      '-64 behind',
    ]);
  });
});
