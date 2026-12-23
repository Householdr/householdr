import { calendarTasks } from '@householdr/application';
import { error } from '@sveltejs/kit';
import { addedCount } from '#lib/added-count.js';
import { authContext } from '#lib/server/auth.js';
import { shownTask } from '#lib/task-shown.js';
import { byName } from '#lib/template-names.js';
import type { PageServerLoad } from './$types';

/**
 * The household's tasks that usually follow an outside calendar, as setup's step 5 (ADR-0007 §2),
 * for a head; the guard has checked that they are one of its members (ADR-0017 §2). Also how many
 * tasks the catalogue just added, when it leads here, and the task whose days were just saved. The
 * page exists only while the templates' release flag is on, with the tasks' (CODE-20).
 */
export const load = (async ({ locals, url }) => {
  if (!locals.flags.templates || !locals.flags.tasks || !locals.membership) error(404);
  const { db, clock } = await authContext();
  const result = await calendarTasks({ db, clock, ...locals.membership });
  if (!result.ok) error(403);
  const tasks = byName(
    result.tasks.map((task) => {
      const { id, name, duration, frequency, every, schedule, sharedWith, onMiss, window } =
        shownTask(task);
      return { id, name, duration, frequency, every, schedule, sharedWith, onMiss, window };
    }),
  );
  return {
    household: result.household,
    tasks,
    added: addedCount(url),
    saved: tasks.find(({ id }) => id === url.searchParams.get('saved'))?.name,
  };
}) satisfies PageServerLoad;
