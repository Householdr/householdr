import type { SubmitFunction } from '$app/forms';
import { m } from '#lib/paraglide/messages.js';

/** Why stepping down didn't go through, from the form action's error code. */
type StepDownProblem = 'invalid' | 'successor' | 'changed';

const problems: Record<StepDownProblem, () => string> = {
  // The page always sends what it said, so what can be missing is whom they chose.
  invalid: m['step-down.successor-missing'],
  successor: m['step-down.successor-missing'],
  changed: m['step-down.changed'],
};

/** What the page for stepping down needs from its data. */
interface StepDownData {
  expected: 'at once' | 'successor';
  successors: { id: string; name: string }[];
  waitingFor: string | null;
  needsTwoFactors: boolean;
  confirm: boolean;
}

/**
 * What the page for stepping down needs besides its data (CODE-9; ADR-0018 §4, clarification): what
 * it asks next, and why stepping down didn't go through (CODE-13).
 */
export function useStepDown(data: () => StepDownData) {
  /** The one thing the page asks for now. */
  const step = $derived.by(() => {
    const { expected, successors, waitingFor, needsTwoFactors, confirm } = data();
    if (expected === 'successor') {
      if (waitingFor !== null) return 'waiting';
      if (successors.length === 0) return 'nobody';
      if (needsTwoFactors) return 'two factors';
    }
    return confirm ? 'confirm' : 'form';
  });
  return {
    get step() {
      return step;
    },
    /** Sends the form. A refusal shows with the page loaded again, as it does without JavaScript. */
    send: (() =>
      ({ update }) =>
        update({ refreshAll: true })) satisfies SubmitFunction,
    /** A refusal in words. */
    problem: (code: StepDownProblem) => problems[code](),
  };
}
