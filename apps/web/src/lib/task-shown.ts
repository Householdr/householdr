import type { EditableTask } from '@householdr/application';
import { scheduleData } from '#lib/task-schedule.js';
import { windowData, windowValues } from '#lib/task-window.js';
import { nameOf, namesOf } from '#lib/template-names.js';

/**
 * A task as the pages that change it show it, its first time as `YYYY-MM-DD`, and its interval, if
 * it is counted from when it was last done, its set times, if any, as its form's fields have them,
 * and an advanced schedule's days as `YYYY-MM-DD`.
 */
export const shownTask = (task: EditableTask) => ({
  ...task,
  // In the reader's language until a head names it (ADR-0016 §6).
  name: nameOf(task),
  start: task.start.toString(),
  everyCount: task.every ? String(task.every.count) : '',
  everyUnit: task.every?.unit ?? 'weeks',
  window: task.window && windowData(task.window),
  schedule: task.schedule && scheduleData(task.schedule),
  sharedWith: namesOf(task.sharedWith),
  // How hard it is for the household is its own page's to show (ADR-0003 §3c).
  burden: undefined,
  // Its link is the form's to show, by the task's id.
  linkedTo: undefined,
  ...windowValues(task.window),
});
