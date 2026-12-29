import { addOneOff, listTasks } from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member adding a one-off task; the guard has checked that they are
 * one of its members (ADR-0017 §2).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** The days a new one-off task can be on, for who may add one (ADR-0006 §3). */
export const load = (async ({ locals }) => {
  const context = await householdContext(locals);
  const result = await listTasks(context);
  if (!result.ok || !result.mayAddOneOffs) error(403);
  const { earliest, latest } = result.starts;
  return {
    household: result.household,
    starts: { earliest: earliest.toString(), latest: latest.toString() },
    you: context.member.id,
  };
}) satisfies PageServerLoad;

/** The text of a form's field, or nothing. */
const text = (form: FormData, field: string) => {
  const value = form.get(field);
  return typeof value === 'string' ? value : '';
};

export const actions = {
  // Adds a one-off task, by any member with an account (ADR-0004 §4, ADR-0006 §3).
  add: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const values = {
      name: text(form, 'name'),
      duration: text(form, 'duration'),
      date: text(form, 'date'),
      deadline: text(form, 'deadline'),
      onMiss: text(form, 'onMiss'),
    };
    const result = await addOneOff(context, {
      ...values,
      duration: Number(values.duration),
      // Without a day, it can't wait beyond its week.
      deadline: values.deadline || undefined,
    });
    if (result.ok) {
      const { name, days, place } = result;
      return { added: { name, from: days.from.toString(), to: days.to.toString(), place } };
    }
    if (result.error === 'not-allowed') error(403);
    // What was typed stays in the form (UI-10).
    return fail(400, { invalid: result.fields, values });
  },
} satisfies Actions;
