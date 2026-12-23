import { describe, expect, it } from 'vitest';
import { estimateBurdens, type Evidence } from './estimate';
import { asksFeedback } from './feedback';

const unsure = { uncertainty: 1 };

describe('asksFeedback (ADR-0003 §3b, clarification)', () => {
  it('asks about those drawn only, by the last digit of their ids', () => {
    expect(asksFeedback(['a0'], 'a0', unsure)).toBe(true);
    expect(asksFeedback(['ae'], 'ae', unsure)).toBe(true);
    expect(asksFeedback(['a1'], 'a1', unsure)).toBe(false);
    expect(asksFeedback(['af'], 'af', unsure)).toBe(false);
  });

  it('asks at most three times a week, however many are drawn', () => {
    const week = ['00', '11', '22', '44', '66', '88'];
    const asked = week.filter((done, i) => asksFeedback(week.slice(0, i + 1), done, unsure));
    expect(asked).toEqual(['00', '22', '44']);
  });

  it('asks nothing about what they didn’t do themselves', () => {
    expect(asksFeedback(['00'], '22', unsure)).toBe(false);
  });

  it('stops asking about a task once a handful of answers settled it', () => {
    const tasks = ['dishes', 'windows'].map((id) => ({ id, prior: 1, weight: 52 }));
    const evidence: Evidence[] = [];
    let asked = 0;
    for (; asked < 100; asked++) {
      const estimate = estimateBurdens(tasks, evidence).get('dishes');
      if (!estimate || !asksFeedback(['00'], '00', estimate)) break;
      evidence.push({
        kind: 'feedback',
        task: 'dishes',
        answer: 'about right',
        estimate: estimate.theta,
      });
    }
    expect(asked).toBe(5);
  });
});
