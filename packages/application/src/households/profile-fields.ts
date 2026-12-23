import { isAdultOn } from '@householdr/domain';
import * as v from 'valibot';

// What the forms about a profile send, whether they add it or correct it (CODE-12).

/** Why a profile isn't accepted as sent (CODE-12). */
export type ProfileProblem =
  /** No name, or one over 100 characters. */
  | 'name'
  /** Not a role a profile can be given: only an adult or a child (ADR-0010 §3, §7). */
  | 'role'
  /** An adult's role for a child whose birth date says they are under 18 (ADR-0012 §6). */
  | 'underAge'
  /** Not a day as `YYYY-MM-DD`, or one still to come in the household. */
  | 'birthDate'
  /** The birth date of someone 18 or older: an adult, who has none (ADR-0010 §7, ADR-0012 §2). */
  | 'adult'
  /** The head didn't confirm parental responsibility and consent (ADR-0010 §9). */
  | 'consent';

/** Whether `text` names a day that exists, which the ISO format alone allows 30 February for. */
function isDay(text: string) {
  try {
    Temporal.PlainDate.from(text, { overflow: 'reject' });
    return true;
  } catch {
    return false;
  }
}

/** A birth date, on the household's date `today`: no later. */
export const birthDay = (today: Temporal.PlainDate) =>
  v.pipe(
    v.string(),
    v.isoDate(),
    v.check(isDay),
    v.transform((text) => Temporal.PlainDate.from(text)),
    v.check((date) => Temporal.PlainDate.compare(date, today) <= 0),
  );

/** A child's birth date, on the household's date `today`: no later, and under 18 (ADR-0010 §7). */
export const childBirthDate = (today: Temporal.PlainDate) =>
  v.pipe(
    birthDay(today),
    // The message tells this problem apart from the others.
    v.check((date) => !isAdultOn(date, today), 'adult'),
  );

/** The problems of a refused profile, each once, in the `order` of its form's fields. */
export function problemsOf<Problem extends ProfileProblem>(
  issues: readonly v.BaseIssue<unknown>[],
  order: readonly Problem[],
): Problem[] {
  const found = new Set(
    issues.map(({ path, message }) => {
      const key = path?.[0]?.key;
      if (key === 'birthDate' && message === 'adult') return 'adult';
      return key === 'role' && message === 'underAge' ? 'underAge' : key;
    }),
  );
  return order.filter((problem) => found.has(problem));
}
