import { factorText, listOf, nearDays } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import { burdenInput } from '#lib/task-rules.js';
import { windowWords } from '#lib/task-words.js';

/** The fields of when a task is done, as its form shows them. */
export interface WhenValues {
  frequency: string;
  start: string;
  when: string;
  fromDay: string;
  fromTime: string;
  toDay: string;
  toTime: string;
}

/** The fields of who does a task, as its form shows them. */
export interface WhoValues {
  minimumAge: string;
  constraints: Record<string, string>;
  linkedTo: string;
}

interface Named {
  id: string;
  name: string;
}

/**
 * When a task without set times can be done: a daily one any time of its day, as one that comes several
 * times a week has days of its own (ADR-0038 §1), which one on a schedule can do as well.
 */
export function anyTimeWords(frequency: string): string {
  if (frequency === 'daily') return m['tasks.when-day']();
  return frequency === 'advanced' || frequency === 'shared'
    ? m['tasks.when-free']()
    : m['tasks.when-week']();
}

/** When a task is done, in a line: “Any time that week, first on 28 November”. */
export function whenBriefly(values: WhenValues, locale: string): string {
  const { frequency, start, when, fromTime, toTime } = values;
  // An advanced schedule's rules have first times of their own, and a shared one another task's.
  const day =
    start && frequency !== 'advanced' && frequency !== 'shared'
      ? nearDays({ first: start }, locale)
      : undefined;
  // One counted from when it was last done has no set times (ADR-0004 §8).
  if (frequency === 'since-last-done') return day ? m['task.first-on']({ day }) : '';
  const said =
    when !== 'set'
      ? anyTimeWords(frequency)
      : fromTime && toTime
        ? windowWords({
            from: { dayOffset: Number(values.fromDay), time: fromTime },
            to: { dayOffset: Number(values.toDay), time: toTime },
          })
        : m['tasks.when-set']();
  return day ? m['task.when-first']({ when: said, day }) : said;
}

/** Who does a task, in a line: “Always Jonas, never Lou”. */
export function whoBriefly(
  values: WhoValues,
  members: readonly Named[],
  linkable: readonly Named[],
  locale: string,
): string {
  const said = (constraint: string, words: (input: { members: string }) => string) => {
    const names = members.flatMap(({ id, name }) =>
      values.constraints[id] === constraint ? [name] : [],
    );
    return names.length > 0 ? [words({ members: listOf(names, locale) })] : [];
  };
  const always = said('bound', m['task.who-always']);
  const age = Number(values.minimumAge);
  const linked = linkable.find(({ id }) => id === values.linkedTo);
  return [
    ...(always.length > 0 ? always : [m['task.who-everyone']()]),
    ...(age > 0 ? [m['task.who-age']({ age })] : []),
    ...said('allowed', m['task.who-younger']),
    ...said('excluded', m['task.who-never']),
    ...(linked ? [m['task.who-next']({ task: linked.name })] : []),
  ].join(', ');
}

/** How hard a task is, as typed, in words: “Average (1)”. What can't be read stays as it is. */
export function burdenBriefly(typed: string, locale: string): string {
  const burden = burdenInput(typed);
  if (!(burden > 0)) return typed;
  const factor = factorText(burden, locale);
  if (burden === 1) return m['task.burden-average']({ factor });
  return burden > 1 ? m['task.burden-harder']({ factor }) : m['task.burden-easier']({ factor });
}
