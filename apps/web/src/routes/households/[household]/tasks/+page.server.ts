import { listTasks } from '@householdr/application';
import { error } from '@sveltejs/kit';
import { addedCount } from '#lib/added-count.js';
import { authContext } from '#lib/server/auth.js';
import { scheduleData } from '#lib/task-schedule.js';
import { windowData } from '#lib/task-window.js';
import { areaNameText, byName, nameOf, namesOf } from '#lib/template-names.js';
import type { PageServerLoad } from './$types';

/**
 * The household's context for the member opening its tasks; the guard has checked that they are one
 * of its members (ADR-0017 §2).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/**
 * The household's tasks and one-off tasks, and what the member opening them may do there; whether
 * a task was just removed, as its page says when it leads back here, or how many the catalogue
 * just added (ADR-0007 §2).
 */
export const load = (async ({ locals, url }) => {
  const result = await listTasks(await householdContext(locals));
  if (!result.ok) error(403);
  return {
    household: result.household,
    // Names in the reader's language, and in its order (ADR-0016 §6); a window's times as `HH:MM`;
    // an advanced schedule's days as `YYYY-MM-DD`.
    tasks: byName(
      result.tasks.map(({ window, schedule, start, sharedWith, linkedTo, ...task }) => ({
        ...task,
        name: nameOf(task),
        ...(sharedWith && { sharedWith: namesOf(sharedWith) }),
        ...(linkedTo && { linkedTo: nameOf(linkedTo) }),
        window: window && windowData(window),
        schedule: schedule && scheduleData(schedule),
        start: start?.toString(),
      })),
    ),
    // Days as `YYYY-MM-DD`.
    oneOffs: result.oneOffs.map(({ date, deadline, ...oneOff }) => ({
      ...oneOff,
      date: date.toString(),
      deadline: deadline?.toString(),
    })),
    mayAddOneOffs: result.mayAddOneOffs,
    mayChangeTasks: result.mayChangeTasks,
    // Bringing in a list (ADR-0051 §1).
    offersList: result.mayChangeTasks && locals.flags['task-list-import'],
    areas: byName(result.areas.map((area) => ({ id: area.id, name: areaNameText(area) }))),
    removed: url.searchParams.get('task') === 'removed',
    added: addedCount(url),
    // What to find, after a search was sent.
    search: url.searchParams.get('search') ?? undefined,
  };
}) satisfies PageServerLoad;
