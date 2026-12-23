/** How many steps setting up a household has (ADR-0007 §2). */
export const setupStepCount = 7;

/**
 * A step of setting up after the first, which creates the household: its members, the questions
 * about the home, its tasks, the fixed schedules, who does what, and the start (ADR-0007 §2).
 */
export type SetupStep = 2 | 3 | 4 | 5 | 6 | 7;

/**
 * The steps that a head finishes. The answers about the home aren't kept, so step 3 ends with
 * choosing the tasks; the last step ends setting up instead (ADR-0007 §2).
 */
export const finishableSteps = [2, 4, 5, 6] as const;
export type FinishableStep = (typeof finishableSteps)[number];

/** What decides which steps a household has. */
export interface SetupTasks {
  /** Whether any of its tasks usually follows an outside calendar, which step 5 is for. */
  calendar: boolean;
}

const steps: readonly SetupStep[] = [2, 3, 4, 5, 6, 7];

/** Step 5 is passed over without a task it is for. */
const has = (step: SetupStep, { calendar }: SetupTasks) => step !== 5 || calendar;

/** The step that comes after `step`. */
export const stepAfter = (step: FinishableStep, tasks: SetupTasks): SetupStep =>
  steps.find((next) => next > step && has(next, tasks)) ?? 7;

/** The step that comes before `step`, if a head can go back to one: step 1 is done only once. */
export const stepBefore = (step: SetupStep, tasks: SetupTasks): SetupStep | undefined =>
  steps.findLast((previous) => previous < step && has(previous, tasks));

/** The step a head resumes at when `reached` is the first one not finished yet. */
export const resumeAt = (reached: SetupStep, tasks: SetupTasks): SetupStep =>
  steps.find((step) => step >= reached && has(step, tasks)) ?? 7;
