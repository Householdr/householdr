import type { SubmitFunction } from '$app/forms';
import type { TemplateKey } from '@householdr/domain';
import { listOf } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import { templateName } from '#lib/template-names.js';

/** Why adding from the catalogue didn't go through, from the form action's error code. */
type CatalogueProblem = 'invalid' | 'none' | 'added' | 'after-today';

/** What the form action sends back when it refuses: what was ticked and typed, and why. */
interface Refusal {
  problem: CatalogueProblem;
  /** The templates the household has a copy of, or last done after today. */
  templates: TemplateKey[];
  chosen: string[];
  /** The days typed, `YYYY-MM-DD`, by template. */
  lastDone: Record<string, string>;
}

/** The id of a template's field of when it was last done, which the summary links to. */
export const lastDoneId = (key: TemplateKey) => `lastDone-${key}`;

/** The id of a template's checkbox. */
export const choiceId = (key: TemplateKey) => `template-${key}`;

/**
 * What the catalogue page needs besides its data (CODE-9): what was ticked and typed when the form
 * was refused, so none of it is lost (UI-10); why, in the summary that takes the focus and next to
 * each day after today; and the button off from sending until the answer is applied, so that it
 * isn't sent twice (ADR-0007 §2, clarification). `first` is the first template listed, which a
 * form with nothing ticked links to; `locale` writes a list of names (ADR-0008 §6).
 */
export function useTemplateChoices(
  refusal: () => Refusal | undefined,
  first: () => TemplateKey | undefined,
  locale: () => string,
) {
  let busy = $state(false);

  const summary = $derived.by(() => {
    const refused = refusal();
    if (!refused) return null;
    const heading = m['catalogue.failed']();
    const { problem, templates } = refused;
    if (problem === 'none') {
      const key = first();
      const fields = key ? [{ id: choiceId(key), problem: m['catalogue.none']() }] : [];
      return { heading, message: m['tasks.check'](), fields };
    }
    if (problem === 'after-today') {
      const fields = templates.map((key) => ({
        id: lastDoneId(key),
        problem: m['catalogue.after-today-of']({ task: templateName(key) }),
      }));
      return { heading, message: m['tasks.check'](), fields };
    }
    if (problem === 'added') {
      const tasks = listOf(
        templates.map((key) => templateName(key)),
        locale(),
      );
      return { heading, message: m['catalogue.added']({ count: templates.length, tasks }) };
    }
    return { heading, message: m['catalogue.invalid']() };
  });

  return {
    get summary() {
      return summary;
    },
    /** Whether the form is on its way: its button is off until the answer is applied. */
    get busy() {
      return busy;
    },
    /** Whether `key` was ticked when the form was refused; nothing is to begin with. */
    chosen: (key: TemplateKey) => refusal()?.chosen.includes(key) ?? false,
    /** The day typed next to `key` when the form was refused. */
    lastDone: (key: TemplateKey) => {
      const days = refusal()?.lastDone;
      return (days && Object.hasOwn(days, key) && days[key]) || '';
    },
    /** Why the day next to `key` won't do, if it doesn't. */
    problem: (key: TemplateKey) => {
      const refused = refusal();
      const late = refused?.problem === 'after-today' && refused.templates.includes(key);
      return late ? m['catalogue.after-today']() : undefined;
    },
    /**
     * Sends the form once: then, refused, loads the list again, as a page without scripts does, so
     * what the household has meanwhile added is gone from it.
     */
    submit: (() => {
      busy = true;
      return async ({ update }) => {
        try {
          await update({ refreshAll: true });
        } finally {
          busy = false;
        }
      };
    }) satisfies SubmitFunction,
  };
}
