import { addTemplates, templateCatalogue } from '@householdr/application';
import type { TemplateKey } from '@householdr/domain';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import {
  areaNameText,
  catalogueAreaNames,
  templateDescription,
  templateName,
} from '#lib/template-names.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the head choosing from the catalogue; the guard has checked that
 * they are one of its members (ADR-0017 §2).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/**
 * What the home has, as step 3's form answers it in the address: `home` once for each, and once
 * empty, so that a home with none of them differs from no answer (ADR-0007 §2).
 */
const answered = ({ searchParams }: URL) =>
  searchParams.has('home') ? searchParams.getAll('home').filter((has) => has !== '') : undefined;

/** The status of each reason there is no catalogue: only an answer can be the address's fault. */
const statuses = { 'not-allowed': 403, 'unknown-answer': 400, invalid: 500 } as const;

/**
 * The templates a head can add, by area, as step 4 of setting up and later from the task list
 * (ADR-0007 §2): each with its name and description in the reader's language (ADR-0016 §6), and how
 * often and how long it is to begin with (§6). The answers about the home come with the address and
 * are kept nowhere else (§2 step 3).
 */
export const load = (async ({ locals, url }) => {
  const result = await templateCatalogue(await householdContext(locals), {
    areaNames: catalogueAreaNames(),
    home: answered(url),
  });
  if (!result.ok) error(statuses[result.error]);
  return {
    household: result.household,
    // No template was last done after today in the household's time zone, as `YYYY-MM-DD`.
    today: result.today.toString(),
    choosing: result.choosing,
    home: result.home,
    answered: url.searchParams.has('home'),
    areas: result.areas.map((group) => ({
      area: group.area,
      name: areaNameText(group.name),
      // One counted from when it was last done asks when that was (ADR-0004 §8).
      templates: group.templates.map((template) => ({
        ...template,
        name: templateName(template.key),
        description: templateDescription(template.key),
      })),
    })),
  };
}) satisfies PageServerLoad;

/** The fields of the days the templates were last done, by template: `lastDone-clean-oven`. */
const lastDoneField = 'lastDone-';

/** What the page's form holds: the ticked templates, and the days typed next to any. */
function filledIn(form: FormData) {
  const chosen = form.getAll('template').filter((value) => typeof value === 'string');
  // Every day typed, ticked or not, so that none is lost if the form shows again (UI-10).
  const lastDone: Record<string, string> = Object.fromEntries(
    [...form]
      .filter(([field, value]) => field.startsWith(lastDoneField) && value !== '')
      .flatMap(([field, value]) =>
        typeof value === 'string' ? [[field.slice(lastDoneField.length), value]] : [],
      ),
  );
  return { chosen, lastDone };
}

export const actions = {
  // Searches the list without scripts (CODE-13): the page shows what matches, with all that was
  // ticked and typed still in it. With scripts, the page does so itself while someone types.
  search: async ({ request }) => {
    const form = await request.formData();
    const search = form.get('search');
    return { search: typeof search === 'string' ? search : '', ...filledIn(form) };
  },
  // Adds copies of the ticked templates, each counted from the day typed next to it, if any
  // (ADR-0004 §8, ADR-0007 §2, §6), then leads to setup's step 5 if one of them needs it, or else
  // to the task list; either says how many it added.
  add: async ({ locals, request, params }) => {
    const context = await householdContext(locals);
    const { chosen, lastDone } = filledIn(await request.formData());
    const result = await addTemplates(context, {
      areaNames: catalogueAreaNames(),
      // An empty day: nobody knows when it was last done (ADR-0004 §8).
      templates: chosen.map((template) => ({
        template,
        lastDone: Object.hasOwn(lastDone, template) ? lastDone[template] : undefined,
      })),
    });
    if (result.ok) {
      const next = result.calendarNext ? 'tasks/calendar' : 'tasks';
      const added = String(result.taskIds.length);
      redirect(303, `/households/${params.household}/${next}?added=${added}`);
    }
    if (result.error === 'not-allowed') error(403);
    const refused: TemplateKey[] =
      result.error === 'added' || result.error === 'after-today' ? result.templates : [];
    // What was ticked and typed stays in the form (UI-10).
    return fail(400, { problem: result.error, templates: refused, chosen, lastDone });
  },
} satisfies Actions;
