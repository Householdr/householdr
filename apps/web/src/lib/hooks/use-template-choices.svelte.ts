import type { SubmitFunction } from '$app/forms';
import type { ResolvedPathname } from '$app/types';
import type { HomeFeature, TemplateKey } from '@householdr/domain';
import { flushSync, onMount } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { listOf } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import { matches } from '#lib/search.js';
import { templateName } from '#lib/template-names.js';

/** Why adding from the catalogue didn't go through, from the form action's error code. */
type CatalogueProblem = 'invalid' | 'none' | 'added' | 'after-today';

/** What a form action sends back: what was ticked and typed, and why it refused or what to find. */
interface Sent {
  /** Why nothing was added; none after a search. */
  problem?: CatalogueProblem | undefined;
  /** The templates the household has a copy of, or last done after today. */
  templates?: TemplateKey[] | undefined;
  /** What to find, after a search without scripts. */
  search?: string | undefined;
  chosen: string[];
  /** The days typed, `YYYY-MM-DD`, by template. */
  lastDone: Record<string, string>;
}

/** The id of a template's field of when it was last done, which the summary links to. */
export const lastDoneId = (key: TemplateKey) => `lastDone-${key}`;

/** The id of a template's checkbox. */
export const choiceId = (key: TemplateKey) => `template-${key}`;

/** The id of why nothing was added when nothing was ticked, shown above the choices. */
export const choicesProblemId = 'choices-problem';

/** The id of the search field. */
export const searchId = 'search';

/** The id of how many tasks the search finds, where searching leads. */
export const foundId = 'found';

/** What the hook reads of the catalogue's areas, each with its templates. */
interface Group {
  name: string;
  templates: {
    key: TemplateKey;
    name: string;
    description: string;
    listed: boolean;
    preselected: boolean;
  }[];
}

/**
 * What the catalogue page needs besides its data (CODE-9): what was ticked and typed when the form
 * was refused, so none of it is lost (UI-10); why, in the summary that takes the focus and next to
 * each day after today; which templates are listed, as one ticked or typed next to stays listed
 * whatever the answers about the home; and the button off from sending until the answer is applied,
 * so that it isn't sent twice (ADR-0007 §2, clarification). It also searches the list, by a task's
 * name, description or area: what doesn't match is hidden but stays in the form, so what is ticked
 * there is added too, and the page says how many those are. `areas` are the catalogue's; `answers`
 * are what the home has, once the head answered, which the form's address keeps (ADR-0007 §2 step
 * 3); `locale` writes a list of names (ADR-0008 §6); `tasks` is the task list, where templates
 * already added are.
 */
export function useTemplateChoices<G extends Group>(
  sent: () => Sent | undefined,
  areas: () => G[],
  answers: () => readonly HomeFeature[] | undefined,
  locale: () => string,
  tasks: () => ResolvedPathname,
) {
  let busy = $state(false);
  let search = $state(sent()?.search ?? '');
  const ticked = new SvelteSet<string>(
    sent()?.chosen ??
      areas().flatMap(({ templates }) => templates.filter((t) => t.preselected).map((t) => t.key)),
  );
  const days = new SvelteMap(Object.entries(sent()?.lastDone ?? {}));
  let scripted = $state(false);
  onMount(() => (scripted = true));

  const refusal = () => {
    const answer = sent();
    return answer?.problem ? { ...answer, problem: answer.problem } : undefined;
  };

  /** The areas with their templates listed: those for the home, and those ticked or typed next to. */
  const listed = $derived.by(() => {
    const kept = [...(sent()?.chosen ?? []), ...Object.keys(sent()?.lastDone ?? {})];
    return areas().flatMap((group): G[] => {
      const templates = group.templates.filter((t) => t.listed || kept.includes(t.key));
      return templates.length > 0 ? [{ ...group, templates }] : [];
    });
  });
  const first = $derived(listed[0]?.templates[0]?.key);
  const all = $derived(listed.flatMap(({ templates }) => templates.map(({ key }) => key)));
  const shown = $derived(
    listed.flatMap((group) =>
      group.templates
        .filter((t) => matches(search, [t.name, t.description, group.name]))
        .map(({ key }) => key),
    ),
  );
  const chosen = $derived(all.filter((key) => ticked.has(key)));

  const summary = $derived.by(() => {
    const refused = refusal();
    if (!refused) return null;
    const heading = m['catalogue.failed']();
    const { problem, templates = [] } = refused;
    if (problem === 'none') {
      const fields = first ? [{ id: choiceId(first), problem: m['catalogue.none']() }] : [];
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
      const names = listOf(
        templates.map((key) => templateName(key)),
        locale(),
      );
      const added = m['catalogue.added']({ count: templates.length, tasks: names });
      // No longer listed, unlike the rest of what was ticked, which still is (CODE-13).
      const rest = refused.chosen.filter((key) => !templates.some((gone) => gone === key)).length;
      const message = rest > 0 ? `${added} ${m['catalogue.added-rest']({ count: rest })}` : added;
      return { heading, message, link: { href: tasks(), text: m['catalogue.back']() } };
    }
    return { heading, message: m['catalogue.invalid']() };
  });

  const homeAnswers = $derived.by(() => {
    const home = answers();
    return home ? ['', ...home].map((has) => `&home=${has}`).join('') : '';
  });

  return {
    get areas() {
      return listed;
    },
    /** The first template listed, which a form with nothing ticked links to. */
    get first() {
      return first;
    },
    /** Where the form is sent: with the answers about the home, if any, so a refusal keeps them. */
    get action() {
      return `?/add${homeAnswers}`;
    },
    /** Where a search is sent without scripts, which leads to what it finds. */
    get searchAction() {
      return `?/search${homeAnswers}#${foundId}`;
    },
    get search() {
      return search;
    },
    set search(typed: string) {
      search = typed;
    },
    /** Whether `key` matches the search, and so shows. */
    shown: (key: TemplateKey) => shown.includes(key),
    /** How many tasks the search finds, of how many. */
    get found() {
      const total = all.length;
      if (search.trim() === '') return m['catalogue.all']({ count: total });
      const typed = { search: search.trim() };
      if (shown.length === 0) return m['catalogue.no-match'](typed);
      return m['catalogue.matches']({ count: shown.length, total, ...typed });
    },
    get nothingFound() {
      return shown.length === 0;
    },
    /**
     * Whether the browser may check the day next to `key`. Without scripts, not while the search
     * hides it: it would refuse to send the form and not say why, so the page says it instead. With
     * them, `showAll` shows it first, and it is always checked: a change of what a day may be clears
     * one typed halfway.
     */
    checksDay: (key: TemplateKey) => scripted || shown.includes(key),
    /**
     * How many tasks are ticked in all. Without scripts, it couldn't follow what someone ticks, so
     * it isn't said.
     */
    get ticked() {
      return scripted ? m['catalogue.ticked']({ count: chosen.length }) : undefined;
    },
    /** That tasks the search hides are ticked too, if any. */
    get tickedHidden() {
      const count = chosen.filter((key) => !shown.includes(key)).length;
      return count > 0 ? m['catalogue.ticked-hidden']({ count }) : undefined;
    },
    /** Whether any task is ticked, which leaving the page would lose. */
    get anyTicked() {
      return chosen.length > 0;
    },
    get summary() {
      return summary;
    },
    /** Whether the form is on its way: its button is off until the answer is applied. */
    get busy() {
      return busy;
    },
    /** Why nothing was added when nothing was ticked, next to the choices too (UI-10). */
    get none() {
      return refusal()?.problem === 'none' ? m['catalogue.none']() : undefined;
    },
    /** Whether `key` is ticked: as it was sent, or preselected, to begin with. */
    chosen: (key: TemplateKey) => ticked.has(key),
    choose: (key: TemplateKey, on: boolean) => {
      if (on) ticked.add(key);
      else ticked.delete(key);
    },
    /** The day typed next to `key`. */
    lastDone: (key: TemplateKey) => days.get(key) ?? '',
    setLastDone: (key: TemplateKey, day: string) => {
      days.set(key, day);
    },
    /** Why the day next to `key` won't do, if it doesn't. */
    problem: (key: TemplateKey) => {
      const refused = refusal();
      const late = refused?.problem === 'after-today' && refused.templates?.includes(key);
      return late ? m['catalogue.after-today']() : undefined;
    },
    /**
     * Ends the search, as the form is about to be sent: the browser checks only the days it shows,
     * and what it or the summary leads to has to be there.
     */
    showAll: () => {
      flushSync(() => (search = ''));
    },
    /**
     * Sends the form once: then, refused, loads the list again, as a page without scripts does, so
     * what the household has meanwhile added is gone from it. A search has been done already, and
     * only leads to what it found: not from another field, where Enter presses its button too, as
     * the form's first.
     */
    submit: (({ action, cancel }) => {
      if (action.search.startsWith('?/search')) {
        cancel();
        const from = document.activeElement;
        const elsewhere = from instanceof HTMLInputElement && from.id !== searchId;
        if (!elsewhere) document.getElementById(foundId)?.focus();
        return;
      }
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
