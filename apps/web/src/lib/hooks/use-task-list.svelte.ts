import type { Repeat } from '@householdr/application';
import type { Dueness, Interval } from '@householdr/domain';
import { resolve } from '$app/paths';
import listChecks from '#lib/icons/list-checks.js';
import notePencil from '#lib/icons/note-pencil.js';
import pushPin from '#lib/icons/push-pin.js';
import { minutesText } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import { groupByArea } from '#lib/task-areas.js';
import type { TaskGroup, TaskRow } from '#lib/task-rows.js';
import type { ScheduleData } from '#lib/task-schedule.js';
import { duenessWords, howOftenBriefly, oneOffWhen } from '#lib/task-words.js';

/** The household's tasks as page data, their days as `YYYY-MM-DD`, and what the reader may do. */
interface TaskListData {
  tasks: {
    id: string;
    name: string;
    duration: number;
    areaId?: string | undefined;
    frequency: Repeat;
    every?: Interval | undefined;
    schedule?: ScheduleData | undefined;
    start?: string | undefined;
    window?: object | undefined;
    dueness?: Dueness | undefined;
  }[];
  oneOffs: {
    id: string;
    name: string;
    duration: number;
    date: string;
    deadline?: string | undefined;
    notPlanned?: boolean;
    done: boolean;
    mayChange: boolean;
  }[];
  areas: { id: string; name: string }[];
  mayChangeTasks: boolean;
  mayAddOneOffs: boolean;
  locale: string;
}

/**
 * The household's tasks in words (CODE-9): each area's, then those without one, and its one-off
 * tasks, each leading to its page if the reader may change it; and what they may add (ADR-0049 §1,
 * §4).
 */
export function useTaskList(data: () => TaskListData, household: () => string) {
  const row = (task: TaskListData['tasks'][number]): TaskRow => ({
    id: task.id,
    name: task.name,
    when: howOftenBriefly(task, data().locale),
    howLong: minutesText(task.duration, data().locale),
    due: task.dueness && duenessWords(task.dueness),
    href: data().mayChangeTasks
      ? resolve('/households/[household]/tasks/[task]', { household: household(), task: task.id })
      : undefined,
  });
  const oneOffRow = (oneOff: TaskListData['oneOffs'][number]): TaskRow => {
    const when = oneOffWhen(oneOff, data().locale);
    return {
      id: oneOff.id,
      name: oneOff.name,
      // Done this plan week: it stays until the next one begins (ADR-0006 §3).
      when: oneOff.done ? `${m['tasks.one-off-done']()} · ${when}` : when,
      howLong: minutesText(oneOff.duration, data().locale),
      href: oneOff.mayChange
        ? resolve('/households/[household]/tasks/one-off/[task]', {
            household: household(),
            task: oneOff.id,
          })
        : undefined,
    };
  };
  const groups = $derived.by((): TaskGroup[] => {
    const { tasks, areas } = data();
    if (areas.length === 0) return [{ id: 'all', rows: tasks.map(row) }];
    return groupByArea(tasks, areas).map((group) => ({
      id: group.id ?? 'no-area',
      name: group.name ?? m['tasks.no-area'](),
      rows: group.tasks.map(row),
    }));
  });
  const oneOffs = $derived<TaskGroup[]>([{ id: 'one-offs', rows: data().oneOffs.map(oneOffRow) }]);

  const choices = $derived.by(() => {
    const { mayChangeTasks, mayAddOneOffs } = data();
    const params = { household: household() };
    const oneOff = {
      href: resolve('/households/[household]/tasks/one-off/new', params),
      // By itself it is the button, which has no "Add" above it.
      text: mayChangeTasks ? m['tasks.add-single']() : m['tasks.add-one-off'](),
      icon: pushPin,
    };
    return [
      ...(mayChangeTasks
        ? [
            {
              href: resolve('/households/[household]/tasks/catalogue', params),
              text: m['tasks.add-catalogue'](),
              icon: listChecks,
            },
            {
              href: resolve('/households/[household]/tasks/new', params),
              text: m['tasks.add-own'](),
              icon: notePencil,
            },
          ]
        : []),
      ...(mayAddOneOffs ? [oneOff] : []),
    ];
  });

  return {
    get groups() {
      return groups;
    },
    get oneOffs() {
      return oneOffs;
    },
    get choices() {
      return choices;
    },
  };
}
