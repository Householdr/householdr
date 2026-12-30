import { householdInsights } from '@householdr/application';
import { error } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { areaNameText, nameOf } from '#lib/template-names.js';
import type { PageServerLoad } from './$types';

/**
 * How much time the household's work takes and how much of it is done, for every member
 * (ADR-0052 §1); the guard has checked that the person is one (ADR-0017 §2). The page exists only
 * while its release flag is on (CODE-20).
 */
export const load = (async ({ locals }) => {
  if (!locals.flags.insights || !locals.membership) error(404);
  const { db, clock } = await authContext();
  const result = await householdInsights({ db, clock, ...locals.membership });
  if (!result.ok) error(403);
  return {
    weeks: result.weeks.map(({ start, end, minutes, done }) => ({
      start: start.toString(),
      last: end.subtract({ days: 1 }).toString(),
      minutes,
      done,
    })),
    sinceJoined: result.sinceJoined,
    waits: result.waits,
    areas: result.areas.map(({ area, minutes }) => ({
      id: area?.id ?? 'none',
      name: area && areaNameText(area),
      minutes,
    })),
    tasks: result.tasks.map(({ task, minutes }) => ({ id: task.id, name: nameOf(task), minutes })),
  };
}) satisfies PageServerLoad;
