import { describe, expect, it } from 'vitest';
import { completionCredits, rebalanceRates, settleWeek, type Points } from './settlement';

const even = new Map([
  ['ann', 0.5],
  ['bob', 0.5],
]);
const points = (member: string, value: number): Points => ({ member, points: value });
const changes = (fairFractions: ReadonlyMap<string, number>, done: Points[]) =>
  Object.fromEntries(settleWeek(fairFractions, done).map((s) => [s.member, s.change]));

describe('completionCredits (ADR-0002 §1)', () => {
  const vacuum = {
    duration: 30,
    burden: new Map([
      ['ann', 0.8],
      ['bob', 1.2],
    ]),
  };

  it('credits the member who did it at their own cost', () => {
    expect(completionCredits(vacuum, ['bob'])).toEqual([points('bob', 36)]);
  });

  it('credits each member who did it together at their own cost', () => {
    expect(completionCredits(vacuum, ['ann', 'bob'])).toEqual([
      points('ann', 24),
      points('bob', 36),
    ]);
  });

  it('credits the assignee the cost stored with their assignment, and others their own', () => {
    // Bob's burden was 1.0 when the plan was made.
    expect(completionCredits(vacuum, ['ann', 'bob'], points('bob', 30))).toEqual([
      points('ann', 24),
      points('bob', 30),
    ]);
  });

  it('credits a pick-up at the cost of whoever did it, not the assignee’s', () => {
    expect(completionCredits(vacuum, ['ann'], points('bob', 30))).toEqual([points('ann', 24)]);
  });

  it('credits a member named twice once', () => {
    expect(completionCredits(vacuum, ['ann', 'ann'])).toEqual([points('ann', 24)]);
  });

  it('rejects a member without a burden', () => {
    expect(() => completionCredits(vacuum, ['cas'])).toThrow(RangeError);
  });
});

describe('settleWeek (ADR-0002 §1, ADR-0040 §2)', () => {
  it('changes nobody’s balance when everyone does exactly their fair portion', () => {
    expect(settleWeek(even, [points('ann', 60), points('bob', 60)])).toEqual([
      { member: 'ann', owed: 60, done: 60, change: 0 },
      { member: 'bob', owed: 60, done: 60, change: 0 },
    ]);
  });

  it('puts a member who skips a task behind by their part of its cost, and the others ahead by it', () => {
    // Bob skips a task of 40 points.
    expect(changes(even, [points('ann', 80), points('bob', 40)])).toEqual({ ann: 20, bob: -20 });
  });

  it('credits a pick-up to the member who did it, at their own cost', () => {
    // Ann picks up Bob's task, which costs her 20 points and would have cost him 30.
    const done = [points('ann', 60), points('ann', 20), points('bob', 30)];
    expect(changes(even, done)).toEqual({ ann: 25, bob: -25 });
  });

  it('credits extra work at its cost, of which everyone owes their part', () => {
    const done = [points('ann', 60), points('bob', 60), points('bob', 16)];
    expect(changes(even, done)).toEqual({ ann: -8, bob: 8 });
  });

  it('owes less after falling ill, from the fair fraction as it ended up', () => {
    const illness = new Map([
      ['ann', 0.75],
      ['bob', 0.25],
    ]);
    expect(settleWeek(illness, [points('ann', 90), points('bob', 30)])).toEqual([
      { member: 'ann', owed: 90, done: 90, change: 0 },
      { member: 'bob', owed: 30, done: 30, change: 0 },
    ]);
  });

  it('changes nothing when nobody did anything', () => {
    expect(changes(even, [])).toEqual({ ann: 0, bob: 0 });
  });

  it('rejects points for a member who is not settled this week', () => {
    expect(() => settleWeek(even, [points('cas', 10)])).toThrow(RangeError);
  });
});

describe('rebalanceRates (ADR-0002 §3)', () => {
  it('has the three presets', () => {
    expect(rebalanceRates).toEqual({ fast: 0.5, normal: 0.25, slow: 0.1 });
  });
});
