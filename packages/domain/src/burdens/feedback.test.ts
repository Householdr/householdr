import { describe, expect, it } from 'vitest';
import { estimateBurdens, type Evidence } from './estimate';
import { asksFeedback, type OwnCompletion } from './feedback';

/** Something done, of a task still uncertain and not answered unless said. */
const did = (id: string, other: Partial<OwnCompletion> = {}): OwnCompletion => ({
  id,
  uncertainty: 1,
  answered: false,
  ...other,
});
/** The ids asked about, as each of `week` is done in turn. */
const asked = (week: readonly OwnCompletion[]) =>
  week.filter(({ id }, i) => asksFeedback(week.slice(0, i + 1), id)).map(({ id }) => id);

describe('asksFeedback (ADR-0003 §3b, clarification)', () => {
  it('asks about those drawn only, by the last digit of their ids', () => {
    expect(asked([did('a0')])).toEqual(['a0']);
    expect(asked([did('ae')])).toEqual(['ae']);
    expect(asked([did('a1')])).toEqual([]);
    expect(asked([did('af')])).toEqual([]);
  });

  it('asks at most three times a week, however many are drawn', () => {
    const week = ['00', '11', '22', '44', '66', '88'].map((id) => did(id));
    expect(asked(week)).toEqual(['00', '22', '44']);
  });

  it('keeps the week’s questions for uncertain tasks: a settled daily one uses none', () => {
    const daily = ['00', '02', '04', '06', '08', '0a'].map((id) => did(id, { uncertainty: 0.5 }));
    expect(asked([...daily, did('20')])).toEqual(['20']);
  });

  it('counts what was answered, also once that settled the task, and never asks it again', () => {
    const answered = ['00', '02', '04'].map((id) => did(id, { uncertainty: 0.5, answered: true }));
    expect(asked([...answered, did('20')])).toEqual([]);
    expect(asked([did('00', { answered: true })])).toEqual([]);
  });

  it('asks nothing about what they didn’t do themselves', () => {
    expect(asksFeedback([did('00')], '22')).toBe(false);
  });

  it('stops asking about a task once a handful of answers settled it', () => {
    const tasks = ['dishes', 'windows'].map((id) => ({ id, prior: 1, weight: 52 }));
    const evidence: Evidence[] = [];
    let times = 0;
    for (; times < 100; times++) {
      const estimate = estimateBurdens(tasks, evidence).get('dishes');
      if (!estimate || !asksFeedback([did('00', { uncertainty: estimate.uncertainty })], '00')) {
        break;
      }
      evidence.push({
        kind: 'feedback',
        task: 'dishes',
        answer: 'about right',
        estimate: estimate.theta,
      });
    }
    expect(times).toBe(5);
  });
});
