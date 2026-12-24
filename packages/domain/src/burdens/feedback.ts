/** The most questions about how a task was a member gets in a plan week (ADR-0003 §3b). */
const perWeek = 3;

/** From which uncertainty a task is still worth asking about; without evidence it is near 1. */
const uncertain = 0.7;

/** Something a member did themselves, as the question about it sees it. */
export interface OwnCompletion {
  /** Random, and known to nobody: its last digit draws it or not. */
  id: string;
  /** Of their estimate of its task, now. */
  uncertainty: number;
  /** Whether they said how it was. */
  answered: boolean;
}

/**
 * Whether to ask a member how a task was, right after they did it (ADR-0003 §3b, clarification).
 * `own` is what they did themselves this plan week, oldest first, and `done` the id of the one they
 * just did. Those of a task whose estimate is settled are left out, unless it was answered this
 * week, so that the week's questions go to what is still uncertain. About half of the rest are
 * drawn, and only the first three of those count, so nobody is asked more than about
 * three times. Nothing needs to be kept about what was asked or skipped.
 */
export function asksFeedback(own: readonly OwnCompletion[], done: string): boolean {
  const drawn = own.filter(
    ({ id, uncertainty, answered }) =>
      (answered || uncertainty >= uncertain) && Number.parseInt(id.slice(-1), 16) % 2 === 0,
  );
  return drawn.slice(0, perWeek).some(({ id, answered }) => id === done && !answered);
}
