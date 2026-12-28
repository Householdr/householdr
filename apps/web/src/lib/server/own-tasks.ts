import { languageFor, ownTasks, type OwnTask } from '@householdr/application';
import type { KeyHolder } from '@householdr/auth';
import type { Locale } from '#lib/paraglide/runtime.js';
import { nameOf } from '#lib/template-names.js';
import { authContext } from './auth';
import { flagsOf } from './flags-of';

/** A task as the API and the MCP server write it, in `locale` (ADR-0025 §1, ADR-0026 §1). */
function written({ id, task, household, done, ...when }: OwnTask, locale: Locale) {
  return {
    id,
    name: nameOf(task, { locale }),
    household,
    ...(when.kind === 'times'
      ? { start: instant(when.start), end: instant(when.end) }
      : {
          firstDay: when.start.toString(),
          lastDay: when.end.subtract({ days: 1 }).toString(),
        }),
    ...(done !== undefined && { done }),
  };
}

/** A time with its offset, as RFC 3339 has it. */
const instant = (at: Temporal.ZonedDateTime) =>
  at.toString({ timeZoneName: 'never', smallestUnit: 'second' });

/** The holder's own tasks, in their own language, which a tool doesn't say. */
export async function ownTasksFor(locals: App.Locals, holder: KeyHolder) {
  const { db, clock } = await authContext();
  const flags = flagsOf(locals);
  const { culture, tasks } = await ownTasks({ db, clock, flags }, holder);
  const locale = languageFor(culture, flags);
  return tasks.map((task) => written(task, locale));
}
