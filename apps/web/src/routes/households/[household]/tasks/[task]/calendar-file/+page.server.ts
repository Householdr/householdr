import {
  datesInFile,
  sentTitles,
  setDatesFromFile,
  taskToEdit,
  type TitledDay,
} from '@householdr/application';
import { calendarFile } from '@householdr/domain';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { shownTask } from '#lib/task-shown.js';
import { byName } from '#lib/template-names.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the head giving a task its dates, while the release flag is on
 * (CODE-20); the guard has checked that they are one of its members (ADR-0017 §2).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.flags['dates-from-file'] || !locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** Whether the head came from setup's step 5, and goes back there (ADR-0007 §2). */
const inSetup = (url: URL) => url.searchParams.get('from') === 'setup';

/** A task, for a head to take its dates from a calendar file (ADR-0042 §1). */
export const load = (async ({ locals, params, url }) => {
  const result = await taskToEdit(await householdContext(locals), { taskId: params.task });
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  const { name, sharedWith, version } = shownTask(result.task);
  return {
    household: result.household,
    task: { name, sharedWith, version },
    setup: inSetup(url),
  };
}) satisfies PageServerLoad;

/** What the page shows of a file: its titles, those ticked, and what of it was left out. */
interface Found {
  titles: TitledDay[];
  /** The places of the ticked ones in `titles`. */
  picked: number[];
  ownDates: boolean;
  version: number;
  repeating: number;
  unreadable: number;
}

/** The form a request sent, or nothing if it is larger than the server takes. */
const sentForm = (request: Request) => request.formData().catch(() => undefined);

const count = (value: FormDataEntryValue | null) => Math.max(0, Math.trunc(Number(value))) || 0;

export const actions = {
  // Shows the titles in a calendar file. Nothing of the file is kept: the page sends the titles and
  // their dates along when the head has picked (ADR-0042 §1).
  read: async ({ locals, params, request }) => {
    const context = await householdContext(locals);
    const task = await taskToEdit(context, { taskId: params.task });
    if (!task.ok) error(task.error === 'not-found' ? 404 : 403);
    const form = await sentForm(request);
    if (!form) return fail(400, { refused: 'too-large' as const });
    const file = form.get('file');
    if (!(file instanceof File) || file.size === 0) {
      return fail(400, { refused: 'missing' as const });
    }
    if (file.size > calendarFile.bytes) return fail(400, { refused: 'too-large' as const });
    const result = await datesInFile(context, await file.bytes());
    if (!result.ok) {
      if (result.error === 'not-allowed') error(403);
      return fail(400, { refused: result.error });
    }
    const { titles, repeating, unreadable } = result;
    if (titles.length === 0) {
      return fail(400, { refused: 'no-dates' as const, leftOut: { repeating, unreadable } });
    }
    const found: Found = {
      titles: byName(titles.map(({ title, dates }) => ({ name: title, dates: dates.map(String) }))),
      picked: [],
      ownDates: false,
      version: task.task.version,
      repeating,
      unreadable,
    };
    return { found };
  },
  // Puts the task on the dates of the titles the head picked, from the version of the task they saw
  // (ADR-0019 §5), then leads back to the task, or to setup.
  save: async ({ locals, params, request, url }) => {
    const context = await householdContext(locals);
    const form = await sentForm(request);
    const titles = sentTitles(form?.get('titles'));
    if (!form || !titles) error(400);
    const sent = new Set(form.getAll('pick'));
    const found: Found = {
      titles,
      picked: titles.flatMap((_, i) => (sent.has(String(i)) ? [i] : [])),
      ownDates: form.get('ownDates') === 'on',
      version: Number(form.get('version')),
      repeating: count(form.get('repeating')),
      unreadable: count(form.get('unreadable')),
    };
    const dates = new Set(titles.flatMap((title, i) => (sent.has(String(i)) ? title.dates : [])));
    const result = await setDatesFromFile(context, {
      taskId: params.task,
      version: found.version,
      dates: [...dates],
      ownDates: found.ownDates,
    });
    if (result.ok) {
      const tasks = `/households/${params.household}/tasks`;
      redirect(
        303,
        inSetup(url)
          ? `${tasks}/calendar?saved=${params.task}`
          : `${tasks}/${params.task}?saved=dates`,
      );
    }
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'not-found') error(404);
    // What was ticked stays so (UI-10).
    if (result.error === 'invalid') {
      return fail(400, { found, tooMany: dates.size > calendarFile.dates ? dates.size : 0 });
    }
    // Their choice stays, at the current version, so saving again keeps it (ADR-0019 §5).
    return fail(409, {
      found: { ...found, version: result.current.version },
      conflict: { current: shownTask(result.current) },
    });
  },
} satisfies Actions;
