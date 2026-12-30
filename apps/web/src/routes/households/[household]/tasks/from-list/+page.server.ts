import { addList, listTasks, readList, taskListText, undoList } from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { listedRows, sentRows } from '#lib/task-list-rows.js';
import { catalogueAreaNames, templateNames } from '#lib/template-names.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the head bringing in a list; the guard has checked that they are one of
 * its members (ADR-0017 §2). The page exists only while its release flag is on (CODE-20).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.flags['task-list-import'] || !locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** The page to bring in a list, for a head (ADR-0051 §1). */
export const load = (async ({ locals }) => {
  const result = await listTasks(await householdContext(locals));
  if (!result.ok || !result.mayChangeTasks) error(403);
  return { household: result.household };
}) satisfies PageServerLoad;

/** The form a request sent, or nothing if it is larger than the server takes. */
const sentForm = (request: Request) => request.formData().catch(() => undefined);

const text = (form: FormData, field: string) => {
  const value = form.get(field);
  return typeof value === 'string' ? value : '';
};
/**
 * The list of a form, with the line breaks it had: a form sends each as two characters, which could make
 * a list that was read too large to add.
 */
const listIn = (form: FormData) => text(form, 'list').replaceAll('\r\n', '\n');
const texts = (form: FormData, field: string) =>
  form.getAll(field).filter((value) => typeof value === 'string');

/** The texts of a form by the name of their field, read once. As with `get`, the first of a name counts. */
function fieldsOf(form: FormData) {
  const fields = new Map<string, string>();
  for (const [name, value] of form) {
    if (typeof value === 'string' && !fields.has(name)) fields.set(name, value);
  }
  return fields;
}

export const actions = {
  // Shows what is in a list that was pasted, or in a file, whose text the page then has too: nothing
  // of it is kept here (ADR-0051 §1, §6).
  read: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await sentForm(request);
    // Its text is gone too, but the page can still have it.
    if (!form) return fail(400, { refused: 'too-large' as const, list: undefined });
    const file = form.get('file');
    const chosen = file instanceof File && file.size > 0;
    const pasted = listIn(form);
    const list = chosen ? taskListText(await file.bytes()) : pasted;
    // A file that is refused leaves what was pasted as it was (UI-10).
    if (list === undefined) return fail(400, { refused: 'too-large' as const, list: pasted });
    const result = await readList(context, { list, templateNames: templateNames() });
    if (result.ok) {
      return { shown: { list, rows: listedRows(result.tasks), leftOut: result.leftOut } };
    }
    if (result.error === 'not-allowed') error(403);
    return fail(400, { refused: result.error, list: pasted });
  },
  // Adds the ticked tasks, all or none, as the list and the fields beside them have it (ADR-0051 §4).
  add: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await sentForm(request);
    if (!form) error(400);
    const list = listIn(form);
    const fields = fieldsOf(form);
    const sent = sentRows({
      picked: texts(form, 'pick'),
      seen: texts(form, 'seen'),
      field: (name) => fields.get(name) ?? '',
    });
    const result = await addList(context, {
      list,
      ...sent.input,
      areaNames: catalogueAreaNames(),
      templateNames: templateNames(),
    });
    if (result.ok) return { added: { taskIds: result.taskIds, areaIds: result.areaIds, list } };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') error(400);
    const again = await readList(context, { list, templateNames: templateNames() });
    if (!again.ok) error(400);
    // What was ticked and filled in stays (UI-10), but for what the household got in the meantime.
    const since = result.error === 'known' ? result.lines : [];
    const rows = listedRows(again.tasks, sent.rows, since);
    const shown = { list, rows, leftOut: again.leftOut };
    if (result.error === 'known') return fail(409, { shown, problem: 'known' as const });
    if (result.error === 'none') return fail(400, { shown, problem: 'none' as const });
    return fail(400, { shown, problem: 'fields' as const, lines: result.lines });
  },
  // Takes back what was just added, as the page has it (ADR-0051 §5).
  undo: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await sentForm(request);
    if (!form) error(400);
    const result = await undoList(context, {
      taskIds: texts(form, 'task'),
      areaIds: texts(form, 'area'),
    });
    // The list is there to go on with, such as when a column was wrong.
    if (result.ok) {
      return { undone: { removed: result.removed, kept: result.kept }, list: listIn(form) };
    }
    error(result.error === 'not-allowed' ? 403 : 400);
  },
} satisfies Actions;
