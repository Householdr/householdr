import { calendarTasks, setCalendarDays } from '@householdr/application';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import {
  calendarValues,
  changedSchedule,
  scheduleFields,
  sentSchedule,
} from '#lib/task-schedule.js';
import { shownTask } from '#lib/task-shown.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the head setting a task's days; the guard has checked that they are
 * one of its members (ADR-0017 §2). The page exists only while the templates' release flag is on,
 * with the tasks' (CODE-20).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.flags.templates || !locals.flags.tasks || !locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/**
 * One of the tasks that usually follow an outside calendar, for a head to set its days (ADR-0007
 * §2 step 5) from the version it is at now (ADR-0019 §5): the task as it is, its fields in the
 * advanced editor, and the days its pickers offer, as `YYYY-MM-DD`.
 */
export const load = (async ({ locals, params }) => {
  const result = await calendarTasks(await householdContext(locals));
  if (!result.ok) error(403);
  const found = result.tasks.find(({ id }) => id === params.task);
  if (!found) error(404);
  const { starts, dates } = found;
  const task = shownTask(found);
  const { name, duration, frequency, every, schedule, sharedWith, start, onMiss, window } = task;
  return {
    household: result.household,
    task: { name, duration, frequency, every, schedule, sharedWith, start, onMiss, window },
    values: { ...calendarValues(task), ownDates: '', version: task.version },
    starts: { earliest: starts.earliest.toString(), latest: starts.latest.toString() },
    dates: { earliest: dates.earliest.toString(), latest: dates.latest.toString() },
  };
}) satisfies PageServerLoad;

export const actions = {
  // Saves the task's days from the version the form was loaded with (ADR-0019 §5), then leads back
  // to the tasks of step 5. A button of the editor adds or removes one of its rows instead, and the
  // form shows again with it (CODE-10).
  save: async ({ locals, params, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const values = {
      ...sentSchedule(form),
      ownDates: form.get('ownDates') === 'on' ? 'on' : '',
      version: Number(form.get('version')),
    };
    const change = form.get('change');
    const changed = changedSchedule(values, typeof change === 'string' ? change : '');
    if (changed) return { values: { ...values, ...changed } };
    const result = await setCalendarDays(context, {
      taskId: params.task,
      version: values.version,
      ...scheduleFields({ ...values, frequency: 'advanced' }),
      ownDates: values.ownDates === 'on',
    });
    if (result.ok) {
      redirect(303, `/households/${params.household}/tasks/calendar?saved=${params.task}`);
    }
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'not-found') error(404);
    // What was typed stays in the form (UI-10).
    if (result.error === 'invalid') return fail(400, { values, invalid: result.fields });
    // Their input stays, at the current version, so saving again keeps it (ADR-0019 §5).
    return fail(409, {
      values: { ...values, version: result.current.version },
      conflict: { current: shownTask(result.current) },
    });
  },
} satisfies Actions;
