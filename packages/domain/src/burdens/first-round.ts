import type { BurdenEstimate } from './estimate';
import { nextPair } from './next-pair';

/** How many answers the first round takes, if there are that many pairs (ADR-0007 §4). */
const firstRoundAnswers = 10;

/** What a member's first round of the comparison game asks next. */
export interface FirstRound {
  pair: readonly [string, string];
  /** Which question it is, from 1, and of how many. */
  question: number;
  questions: number;
}

/**
 * What a member's first round asks next (ADR-0007 §4, clarification), or null when it has nothing
 * left to ask. The round is their first ten answers: `answers` are all they gave, wherever they gave
 * them. It asks the pair that tells the most, as the game does ({@link nextPair}), but never one
 * they answered, so with few tasks it ends once every pair is answered.
 */
export function firstRound(
  estimates: ReadonlyMap<string, Pick<BurdenEstimate, 'theta' | 'uncertainty'>>,
  answers: readonly { harder: string; easier: string }[],
  skipped = 0,
): FirstRound | null {
  const answered = new Set(
    answers.flatMap((a) => [key(a.harder, a.easier), key(a.easier, a.harder)]),
  );
  const asked = (a: string, b: string) => answered.has(key(a, b));
  const pair = nextPair(estimates, skipped, asked);
  if (!pair || answers.length >= firstRoundAnswers) return null;
  const ids = [...estimates.keys()];
  const left = ids.flatMap((a, i) => ids.slice(i + 1).filter((b) => !asked(a, b))).length;
  return {
    pair,
    question: answers.length + 1,
    questions: Math.min(firstRoundAnswers, answers.length + left),
  };
}

const key = (a: string, b: string) => JSON.stringify([a, b]);
