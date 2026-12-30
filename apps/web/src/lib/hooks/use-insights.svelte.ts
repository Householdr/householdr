import { nearDays, timeText } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';

/** The time planned for something, as page data. */
interface TimeData {
  id: string;
  name: string;
  minutes: number;
}

/** What the insights page shows, as page data: a week by its first and last day, `YYYY-MM-DD`. */
export interface InsightsData {
  locale: string;
  alone: boolean;
  weeks: { start: string; last: string; minutes: number; done: number }[];
  /** A null name is for the tasks without an area. */
  areas: (Omit<TimeData, 'name'> & { name: string | null })[];
  tasks: TimeData[];
}

/**
 * The time a week planned and what is done of it, in words, with the minutes for their lines, of
 * which `full` fill one.
 */
export interface ShownWeek {
  planned: { minutes: number; time: string };
  done: { minutes: number; time: string };
  full: number;
}

/** A list of times in words, with the minutes for their bars, of which `full` fill one. */
export interface ShownTimes {
  rows: { id: string; text: string; minutes: number; time: string }[];
  full: number;
}

/**
 * What the insights page needs besides its data (CODE-9): how much time an average week, each week,
 * area and task takes in words, with what fills a bar: the most of its list, whatever it is, or what
 * the average week planned (ADR-0052 §1).
 */
export function useInsights(data: () => InsightsData) {
  const shown = (list: TimeData[]): ShownTimes => ({
    rows: list.map(({ id, name, minutes }) => ({
      id,
      text: name,
      minutes,
      time: timeText(minutes, data().locale),
    })),
    // A bar needs a length, also when nothing was planned.
    full: Math.max(1, ...list.map(({ minutes }) => minutes)),
  });
  const shownWeek = (minutes: number, done: number, full: number): ShownWeek => ({
    planned: { minutes, time: timeText(minutes, data().locale) },
    done: { minutes: done, time: timeText(done, data().locale) },
    // A bar needs a length, also when nothing was planned.
    full: Math.max(1, full),
  });
  const weeks = $derived.by(() => {
    const most = Math.max(...data().weeks.map(({ minutes }) => minutes));
    return data().weeks.map(({ start, last, minutes, done }) => ({
      id: start,
      text: nearDays({ first: start, last }, data().locale),
      ...shownWeek(minutes, done, most),
    }));
  });
  const average = $derived.by(() => {
    const { length } = data().weeks;
    if (length === 0) return undefined;
    const mean = (of: 'minutes' | 'done') =>
      Math.round(data().weeks.reduce((sum, week) => sum + week[of], 0) / length);
    const planned = mean('minutes');
    return shownWeek(planned, mean('done'), planned);
  });
  const areas = $derived(
    shown(data().areas.map((area) => ({ ...area, name: area.name ?? m['tasks.no-area']() }))),
  );
  const tasks = $derived(shown(data().tasks));
  const over = $derived.by(() => {
    const { length: count } = data().weeks;
    return {
      average: `${m['insights.average-over']({ count })} ${m['insights.what-is-done']()}`,
      planned: m['insights.planned-over']({ count }),
    };
  });
  const words = $derived(
    data().alone
      ? { intro: m['insights.intro-alone'](), how: m['insights.how-alone']() }
      : { intro: m['insights.intro'](), how: m['insights.how']() },
  );

  return {
    get average() {
      return average;
    },
    get weeks() {
      return weeks;
    },
    get areas() {
      return areas;
    },
    get tasks() {
      return tasks;
    },
    get over() {
      return over;
    },
    get words() {
      return words;
    },
  };
}
