import { repeatValue, taskList, type Listed, type ListedTask } from '@householdr/domain';

/** What a row starts on where the list says nothing (ADR-0051 §3). */
const startsOn = { repeat: 'weekly', minutes: '15' } as const;

/** A task of a list as the page shows it to check (ADR-0051 §1). */
export interface ListedRow {
  /** Its place in the list. */
  line: number;
  name: string;
  area?: string | undefined;
  problem?: ListedTask['problem'] | undefined;
  known?: 'household' | 'list' | undefined;
  picked: boolean;
  /** The value of its choice of how often, empty while nothing is chosen; and the minutes as typed. */
  repeat: string;
  minutes: string;
  /** What the list says instead, where that can't be read. */
  said: { repeat?: string | undefined; minutes?: string | undefined };
  /** Whether the list says nothing about how often or how long, so that it is filled in. */
  filledIn: boolean;
  /** How often the list says, when that isn't one of the simple frequencies: a choice of its own. */
  own?: string | undefined;
}

/** What was ticked and filled in, by the line of a task. */
export type SentRows = Map<number, { picked: boolean; repeat: string; minutes: string }>;

const saidIn = (listed: Listed<unknown>) => (listed && 'said' in listed ? listed.said : undefined);

/**
 * The rows of a list, as read or, once `sent`, as they were ticked and filled in. A task the household
 * has already starts unticked, as does a name's second line, and one the household got `since`.
 */
export function listedRows(
  tasks: readonly (ListedTask & { known?: 'household' | 'list' })[],
  sent?: SentRows,
  since: readonly number[] = [],
): ListedRow[] {
  return tasks.map((task, line): ListedRow => {
    const { name, area, problem, known, repeat, minutes } = task;
    const row = sent?.get(line);
    const read = {
      repeat: repeat && 'read' in repeat ? repeatValue(repeat.read) : undefined,
      minutes: minutes && 'read' in minutes ? String(minutes.read) : undefined,
    };
    const own =
      repeat && 'read' in repeat && typeof repeat.read !== 'string' ? read.repeat : undefined;
    return {
      line,
      name,
      area,
      problem,
      known,
      picked: !problem && (row ? row.picked && !since.includes(line) : !known),
      repeat: row?.repeat ?? read.repeat ?? (repeat ? '' : startsOn.repeat),
      minutes: row?.minutes ?? read.minutes ?? (minutes ? '' : startsOn.minutes),
      said: { repeat: saidIn(repeat), minutes: saidIn(minutes) },
      filledIn: !problem && (repeat === undefined || minutes === undefined),
      own,
    };
  });
}

/** The names of a row's fields, which are also their ids. */
export const listedField = {
  pick: (line: number) => `pick-${String(line)}`,
  repeat: (line: number) => `repeat-${String(line)}`,
  minutes: (line: number) => `minutes-${String(line)}`,
};

const lineNumber = /^\d{1,3}$/;
/** The line `value` says, if it is one. */
const lineIn = (value: string) => (lineNumber.test(value) ? [Number(value)] : []);

/**
 * What the form with the rows sent: for the use case, the lines that are ticked, with how often and the
 * minutes, and those it said the household has; and for the page, should it show again, every row.
 */
export function sentRows(form: {
  picked: readonly string[];
  seen: readonly string[];
  field: (name: string) => string;
}) {
  const picked = new Set(form.picked.flatMap(lineIn));
  const typed = (line: number) => ({
    repeat: form.field(listedField.repeat(line)),
    minutes: form.field(listedField.minutes(line)).trim(),
  });
  const rows: SentRows = new Map(
    // As many as a list can have: those it doesn't have are looked at no more.
    Array.from({ length: taskList.tasks }, (_, line) => [
      line,
      { picked: picked.has(line), ...typed(line) },
    ]),
  );
  return {
    rows,
    input: {
      lines: Array.from(picked, (line) => {
        const { repeat, minutes } = typed(line);
        return { line, repeat, minutes: minutes === '' ? 0 : Number(minutes) };
      }),
      seen: form.seen.flatMap(lineIn),
    },
  };
}
