import { tick } from 'svelte';
import { factorText } from '#lib/intl.js';
import { burdenInput, sentRules } from '#lib/task-rules.js';
import { whenBriefly, whoBriefly, type WhenValues, type WhoValues } from '#lib/task-settings.js';
import { onMissWords } from '#lib/task-words.js';
import { sentWindow } from '#lib/task-window.js';

/** The fields of a task's form that are folded, as text. */
export interface FoldedValues extends WhenValues, WhoValues {
  onMiss: string;
  burden: string;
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

  return {
    get when() {
      return whenBriefly(now, locale());
    },
    get onMiss() {
      return now.onMiss === 'lapse' ? onMissWords.lapse() : onMissWords['roll over']();
    },
    get who() {
      return whoBriefly(now, members(), linkable(), locale());
    },
    get burden() {
      const burden = burdenInput(now.burden);
      return burden > 0 ? factorText(burden, locale()) : now.burden;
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
