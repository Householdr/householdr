import { editOneOff, oneOffToEdit, type EditableOneOff } from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member opening one of its one-off tasks; the guard has checked
 * that they are one of its members (ADR-0017 §2).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** A one-off task as the page shows it, its days as `YYYY-MM-DD`, as its form's fields have them. */
const shown = (oneOff: EditableOneOff) => ({
  ...oneOff,
  date: oneOff.date.toString(),
  deadline: oneOff.deadline?.toString() ?? '',
});

/**
 * The one-off task, for the member who added it or a head to change (ADR-0006 §3, clarification),
 * from the version it is at now (ADR-0019 §5).
 */
export const load = (async ({ locals, params }) => {
  const context = await householdContext(locals);
  const result = await oneOffToEdit(context, { taskId: params.task });
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  const { earliest, latest } = result.dates;
  return {
    household: result.household,
    /** The reader, to say when the task is theirs. */
    you: context.member.id,
    oneOff: shown(result.oneOff),
    dates: { earliest: earliest.toString(), latest: latest.toString() },
    /** It closed as missed, so there is nothing left to change. */
    closed: result.closed,
  };
}) satisfies PageServerLoad;

/** The text of a form's field, or nothing. */
const text = (form: FormData, field: string) => {
  const value = form.get(field);
  return typeof value === 'string' ? value : '';
};

export const actions = {
  // Saves the one-off task from the version the form was loaded with (ADR-0019 §5).
  save: async ({ locals, params, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const values = {
      name: text(form, 'name'),
      duration: text(form, 'duration'),
      date: text(form, 'date'),
      deadline: text(form, 'deadline'),
      onMiss: text(form, 'onMiss'),
      version: Number(form.get('version')),
    };
    const result = await editOneOff(context, {
      ...values,
      taskId: params.task,
      duration: Number(values.duration),
      // Without a day, it can't wait beyond its week.
      deadline: values.deadline || undefined,
    });
    if (result.ok) {
      const { placed, closed } = result;
      if (closed) return { saved: true, closed };
      if (!placed) return { saved: true };
      const { days, place } = placed;
      return { saved: true, moved: { from: days.from.toString(), to: days.to.toString(), place } };
    }
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'not-found') error(404);
    // The page has no form any more, and says why.
    if (result.error === 'closed') return fail(409, { closed: true });
    // What was typed stays in the form (UI-10).
    if (result.error === 'invalid') return fail(400, { values, invalid: result.fields });
    // Their input stays, at the current version, so saving again keeps it (ADR-0019 §5).
    return fail(409, {
      values: { ...values, version: result.current.version },
      conflict: { current: shown(result.current) },
    });
  },
} satisfies Actions;
