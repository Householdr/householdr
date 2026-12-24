import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { estimateBurdens } from './estimate';
import { firstRound } from './first-round';

const tasksOf = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: `task-${String(i)}`, prior: 1, weight: 52 }));
type Answer = { harder: string; easier: string };

/** Plays a whole round over `count` tasks, skipping as `skips` says and answering as `picks` says. */
const play = (count: number, picks: readonly boolean[] = [], skipped = 0) => {
  const tasks = tasksOf(count);
  const answers: Answer[] = [];
  const asked: { question: number; questions: number }[] = [];
  for (;;) {
    const estimates = estimateBurdens(
      tasks,
      answers.map((answer) => ({ kind: 'comparison' as const, ...answer })),
    );
    const next = firstRound(estimates, answers, skipped);
    if (!next) return { answers, asked };
    const { pair, ...progress } = next;
    const [harder, easier] = picks[answers.length] ? pair : [pair[1], pair[0]];
    answers.push({ harder, easier });
    asked.push(progress);
    if (answers.length > 20) throw new Error('The round never ends');
  }
};

describe('firstRound (ADR-0007 §4, clarification)', () => {
  it('has nothing to ask with fewer than two tasks', () => {
    for (const count of [0, 1]) expect(play(count).answers).toEqual([]);
  });

  it('asks ten questions, or as many as there are pairs', () => {
    for (const [tasks, questions] of [
      [2, 1],
      [3, 3],
      [4, 6],
      [5, 10],
      [30, 10],
    ] as const) {
      expect(play(tasks).asked).toEqual(
        Array.from({ length: questions }, (_, i) => ({ question: i + 1, questions })),
      );
    }
  });

  it('counts the answers the member gave before, also about tasks that are gone', () => {
    const estimates = estimateBurdens(tasksOf(30), []);
    const gone = { harder: 'gone', easier: 'task-0' };
    expect(firstRound(estimates, Array<Answer>(4).fill(gone))).toMatchObject({
      question: 5,
      questions: 10,
    });
    expect(firstRound(estimates, Array<Answer>(10).fill(gone))).toBeNull();
  });

  it('never asks a pair twice, whatever the answers and skips', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 8 }),
        fc.array(fc.boolean(), { minLength: 10, maxLength: 10 }),
        fc.nat({ max: 40 }),
        (count, picks, skipped) => {
          const { answers } = play(count, picks, skipped);
          const pairs = answers.map(({ harder, easier }) => [harder, easier].sort().join());
          expect(new Set(pairs).size).toBe(pairs.length);
          expect(pairs).toHaveLength(Math.min(10, (count * (count - 1)) / 2));
        },
      ),
      { numRuns: 50 },
    );
  });
});
