import type { BurdenEstimate } from './estimate';

/** The most questions about how a task was a member gets in a plan week (ADR-0003 §3b). */
const perWeek = 3;

/** From which uncertainty a task is still worth asking about; without evidence it is near 1. */
const uncertain = 0.7;

/**
 * Whether to ask a member how a task was, right after they did it (ADR-0003 §3b, clarification).
 * `own` names what they did themselves this plan week, oldest first, and `done` is the one of them
 * they just did. About half are drawn, by the last digit of their ids, which have to be random and
 * known to nobody. Of those drawn, only the first three count, so nobody is asked more often, and
 * of these only one whose task's estimate is still uncertain. Nothing needs to be kept about what
 * was asked or skipped.
 */
export function asksFeedback(
  own: readonly string[],
  done: string,
  { uncertainty }: Pick<BurdenEstimate, 'uncertainty'>,
): boolean {
  const drawn = own.filter((id) => Number.parseInt(id.slice(-1), 16) % 2 === 0);
  return drawn.slice(0, perWeek).includes(done) && uncertainty >= uncertain;
}
