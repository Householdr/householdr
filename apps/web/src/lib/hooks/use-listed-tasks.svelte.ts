import { frequencies, repeatFrom } from '@householdr/domain';
import { onMount } from 'svelte';
import { SvelteSet } from 'svelte/reactivity';
import { m } from '#lib/paraglide/messages.js';
import { listedField, type ListedRow } from '#lib/task-list-rows.js';
import { howOftenBriefly, repeatWords } from '#lib/task-words.js';

/** The id of why nothing was added when nothing was ticked, shown above the rows. */
export const pickProblemId = 'pick-problem';

/**
 * The tasks of a list as rows to check (CODE-9): how many are ticked, once the page runs scripts, and
 * what each row says (ADR-0051 §1, §3).
 */
export function useListedTasks(rows: () => readonly ListedRow[], locale: () => string) {
  // The page makes the rows anew for every answer, so this starts from what that has.
  const ticked = new SvelteSet(rows().flatMap(({ line, picked }) => (picked ? [line] : [])));
  let running = $state(false);
  onMount(() => {
    running = true;
  });
  return {
    /** How many are ticked. Without scripts it couldn't follow what someone ticks, so none is said. */
    get count() {
      return running ? m['catalogue.ticked']({ count: ticked.size }) : undefined;
    },
    ticked: (line: number) => ticked.has(line),
    tick: (line: number, on: boolean) => {
      if (on) ticked.add(line);
      else ticked.delete(line);
    },
    /** The choices of how often: the frequencies, and what the list says if it is none of those. */
    repeats: ({ own }: ListedRow) => {
      const simple = frequencies.map((value): { value: string; text: string } => ({
        value,
        text: repeatWords[value](),
      }));
      const every = own === undefined ? undefined : repeatFrom(own);
      if (own === undefined || typeof every !== 'object') return simple;
      const text = howOftenBriefly({ frequency: 'since-last-done', every }, locale());
      return [...simple, { value: own, text }];
    },
  };
}

/** Why a row can't be added, or starts unticked, in words. */
export function rowNote({ problem, known }: ListedRow): string | undefined {
  if (problem === 'no-name') return m['task-list.no-name-hint']();
  if (problem === 'long-name') return m['task-list.long-name']();
  if (problem === 'long-area') return m['task-list.long-area']();
  if (problem === 'more-cells') return m['task-list.more-cells']();
  if (known === 'household') return m['task-list.known-household']();
  return known === 'list' ? m['task-list.known-list']() : undefined;
}

/** The fields the server found not filled in, each with what to do, in the order of the rows. */
export function missingFields(
  rows: readonly ListedRow[],
  refused: readonly { line: number; fields: readonly ('repeat' | 'minutes')[] }[],
) {
  return refused.flatMap(({ line, fields }) =>
    fields.map((field) => {
      const task = rows[line]?.name ?? '';
      return {
        id: listedField[field](line),
        problem:
          field === 'repeat'
            ? m['task-list.repeat-missing']({ task })
            : m['task-list.minutes-missing']({ task }),
      };
    }),
  );
}
