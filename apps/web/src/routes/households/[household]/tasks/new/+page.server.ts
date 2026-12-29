import { addTask, listTasks } from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { changedSchedule, scheduleFields, sentSchedule } from '#lib/task-schedule.js';
import { windowInput } from '#lib/task-window.js';
import { areaNameText, byName, nameOf } from '#lib/template-names.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member adding a task; the guard has checked that they are one of
 * its members (ADR-0017 §2).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** What a new task can be part of, and the days it can start on, for a head (ADR-0001 §2). */
export const load = (async ({ locals }) => {
  const result = await listTasks(await householdContext(locals));
  if (!result.ok || !result.mayChangeTasks) error(403);
  const { starts, dates } = result;
  return {
    household: result.household,
    starts: { earliest: starts.earliest.toString(), latest: starts.latest.toString() },
    dates: { earliest: dates.earliest.toString(), latest: dates.latest.toString() },
    shareable: byName(result.shareable.map((task) => ({ id: task.id, name: nameOf(task) }))),
    areas: byName(result.areas.map((area) => ({ id: area.id, name: areaNameText(area) }))),
  };
}) satisfies PageServerLoad;

/** The text of a form's field, or nothing. */
const text = (form: FormData, field: string) => {
  const value = form.get(field);
  return typeof value === 'string' ? value : '';
};

export const actions = {
  // Adds a custom task, on a simple frequency, an advanced schedule or counted from when it was
  // last done (ADR-0004 §3, §8, ADR-0007 §2). A button of the advanced editor adds or removes one
  // of its rows instead, and the form shows again with it (CODE-10).
  add: async ({ locals, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const values = {
      name: text(form, 'name'),
      duration: text(form, 'duration'),
      frequency: text(form, 'frequency'),
      everyCount: text(form, 'everyCount'),
      everyUnit: text(form, 'everyUnit'),
      start: text(form, 'start'),
      onMiss: text(form, 'onMiss'),
      when: text(form, 'when'),
      fromDay: text(form, 'fromDay'),
      fromTime: text(form, 'fromTime'),
      toDay: text(form, 'toDay'),
      toTime: text(form, 'toTime'),
      areaId: text(form, 'areaId'),
      sharedWith: text(form, 'sharedWith'),
      ownDates: text(form, 'ownDates'),
      ...sentSchedule(form),
    };
    const changed = changedSchedule(values, text(form, 'change'));
    if (changed) return { values: { ...values, ...changed } };
    const result = await addTask(context, {
      ...values,
      duration: Number(values.duration),
      // Only the fields that were sent: a form without scripts sends both kinds (ADR-0004 §8).
      everyCount: values.everyCount ? Number(values.everyCount) : undefined,
      everyUnit: values.everyUnit || undefined,
      onMiss: values.onMiss || undefined,
      // Without a day, it starts today.
      start: values.start || undefined,
      ...windowInput(values),
      ...scheduleFields(values),
      areaId: values.areaId || undefined,
      // Only when sharing: a form without scripts sends its first choice with any other.
      sharedWith: values.frequency === 'shared' ? values.sharedWith || undefined : undefined,
      ownDates: values.ownDates === 'on',
    });
    if (result.ok) return { added: result.name };
    if (result.error === 'not-allowed') error(403);
    // What was typed stays in the form (UI-10).
    return fail(400, { invalid: result.fields, values });
  },
} satisfies Actions;
