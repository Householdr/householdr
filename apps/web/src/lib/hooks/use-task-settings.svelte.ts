import { tick } from 'svelte';
import { factorText, listOf, nearDays } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import { burdenInput, sentRules } from '#lib/task-rules.js';
import { onMissWords, windowWords } from '#lib/task-words.js';
import { sentWindow } from '#lib/task-window.js';

/** The fields of a task's form that are folded, as text. */
export interface FoldedValues {
  frequency: string;
  start: string;
  onMiss: string;
  when: string;
  fromDay: string;
  fromTime: string;
  toDay: string;
  toTime: string;
  burden: string;
  minimumAge: string;
  constraints: Record<string, string>;
  linkedTo: string;
}

interface Named {
  id: string;
  name: string;
}

/** What each folded setting of a task is set to now, in words. */
export interface TaskSettings {
  readonly when: string;
  readonly onMiss: string;
  readonly who: string;
  readonly burden: string;
}

/**
 * What a task's folded settings are set to, in words (CODE-9; ADR-0049 §4): as the form shows
 * `values`, and with scripts as someone changes them. `members` and `linkable` give the names, in
 * `locale`.
 */
export function useTaskSettings(
  values: () => FoldedValues,
  members: () => readonly Named[],
  linkable: () => readonly Named[],
  locale: () => string,
) {
  // Until the form shows other values, as after it is saved.
  let typed = $derived.by<FoldedValues | undefined>(() => {
    void values();
    return undefined;
  });
  const now = $derived(typed ?? values());

  const when = $derived.by(() => {
    const { frequency, start, fromTime, toTime } = now;
    const counted = frequency === 'since-last-done';
    // An advanced schedule's rules have first times of their own, and a shared one another task's.
    const first =
      start && frequency !== 'advanced' && frequency !== 'shared'
        ? nearDays({ first: start }, locale())
        : undefined;
    if (counted) return first ? m['task.first-on']({ day: first }) : '';
    const set = now.when === 'set';
    if (set && !(fromTime && toTime)) return m['tasks.when-set']();
    const said = set
      ? windowWords({
          from: { dayOffset: Number(now.fromDay), time: fromTime },
          to: { dayOffset: Number(now.toDay), time: toTime },
        })
      : m['tasks.when-week']();
    return first ? m['task.when-first']({ when: said, day: first }) : said;
  });

  const who = $derived.by(() => {
    const having = (constraint: string) =>
      members().flatMap(({ id, name }) => (now.constraints[id] === constraint ? [name] : []));
    const said = (constraint: string, words: (input: { members: string }) => string) => {
      const names = having(constraint);
      return names.length > 0 ? [words({ members: listOf(names, locale()) })] : [];
    };
    const always = said('bound', m['task.who-always']);
    const age = Number(now.minimumAge);
    const linked = linkable().find(({ id }) => id === now.linkedTo);
    return [
      ...(always.length > 0 ? always : [m['task.who-everyone']()]),
      ...(age > 0 ? [m['task.who-age']({ age })] : []),
      ...said('allowed', m['task.who-younger']),
      ...said('excluded', m['task.who-never']),
      ...(linked ? [m['task.who-next']({ task: linked.name })] : []),
    ].join(', ');
  });

  return {
    get when() {
      return when;
    },
    get onMiss() {
      return now.onMiss === 'lapse' ? onMissWords.lapse() : onMissWords['roll over']();
    },
    get who() {
      return who;
    },
    get burden() {
      const burden = burdenInput(now.burden);
      return Number.isNaN(burden) ? now.burden : factorText(burden, locale());
    },
    /** Reads them again from the form, whose fields just changed, once those that apply are there. */
    follow: async (event: Event) => {
      if (!(event.currentTarget instanceof HTMLFormElement)) return;
      const from = event.currentTarget;
      await tick();
      const form = new FormData(from);
      const text = (field: string, otherwise: string) => {
        const value = form.get(field);
        return typeof value === 'string' ? value : otherwise;
      };
      const shown = values();
      typed = {
        frequency: text('frequency', shown.frequency),
        // What doesn't apply now isn't sent, and stays as it was.
        start: text('start', shown.start),
        onMiss: text('onMiss', shown.onMiss),
        burden: text('burden', shown.burden),
        ...sentWindow(form),
        ...sentRules(form),
      };
    },
  };
}
